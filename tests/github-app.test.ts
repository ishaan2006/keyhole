import { beforeEach, describe, expect, it } from "vitest";
import { appJwt, clearAppTokens, importAppKey, installationToken, pkcs1ToPkcs8 } from "../worker/src/github-app";
import { clearCache, handle, type Env, type KVNamespace } from "../worker/src/index";

const SITE = "https://me.github.io";
const ADMIN = "a-very-long-admin-key-for-tests-123456";

const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
const pem = (label: string, der: Uint8Array) => `-----BEGIN ${label}-----\n${btoa(String.fromCharCode(...der)).replace(/.{64}/g, "$&\n")}\n-----END ${label}-----\n`;

/** Pull the PKCS#1 key out of a PKCS#8 wrapper: the OCTET STRING after the algorithm identifier. */
function innerPkcs1(der: Uint8Array): Uint8Array {
  const at = der.indexOf(0x04, 4 + 3 + 15 - 1);
  const lenByte = der[at + 1];
  const n = lenByte & 0x80 ? lenByte & 0x7f : 0;
  let len = n ? 0 : lenByte;
  for (let i = 0; i < n; i++) len = (len << 8) | der[at + 2 + i];
  return der.slice(at + 2 + n, at + 2 + n + len);
}
const PKCS8_PEM = pem("PRIVATE KEY", pkcs8);
const PKCS1_PEM = pem("RSA PRIVATE KEY", innerPkcs1(pkcs8));

const decode = (part: string) => JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));

function memoryKV(): KVNamespace {
  const data = new Map<string, string>();
  return {
    async get(k) { return data.has(k) ? JSON.parse(data.get(k)!) : null; },
    async put(k, v) { data.set(k, v); },
    async delete(k) { data.delete(k); },
    async list({ prefix }) { return { keys: [...data.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
  };
}

/** A fake GitHub that knows the App is installed on me/secret only. */
function fakeGitHub() {
  const calls: { url: string; method: string; auth: string; body?: string }[] = [];
  let minted = 0;
  const fetchImpl = async (url: string, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get("Authorization") ?? "";
    calls.push({ url, method: init?.method ?? "GET", auth, body: init?.body as string | undefined });
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const u = new URL(url);
    if (u.pathname.endsWith("/installation")) return u.pathname === "/repos/me/secret/installation" ? reply({ id: 7 }) : reply({ message: "Not Found" }, 404);
    if (u.pathname === "/app/installations/7/access_tokens") return reply({ token: `ghs_token_${++minted}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() }, 201);
    if (!auth.startsWith("Bearer ghs_token_")) return reply({ message: "Bad credentials" }, 401);
    if (u.pathname === "/repos/me/secret") return reply({ full_name: "me/secret", default_branch: "main" });
    return reply({ ok: true });
  };
  return { calls, fetchImpl, minted: () => minted };
}

beforeEach(() => {
  clearAppTokens();
  clearCache();
});

describe("GitHub App keys and JWTs", () => {
  it("wraps GitHub's PKCS#1 key into the PKCS#8 WebCrypto needs", () => {
    expect([...pkcs1ToPkcs8(innerPkcs1(pkcs8))]).toEqual([...pkcs8]);
  });

  it("imports both key formats, including one pasted with literal \\n", async () => {
    await expect(importAppKey(PKCS8_PEM)).resolves.toBeTruthy();
    clearAppTokens();
    await expect(importAppKey(PKCS1_PEM)).resolves.toBeTruthy();
    clearAppTokens();
    await expect(importAppKey(PKCS1_PEM.replace(/\n/g, "\\n"))).resolves.toBeTruthy();
    expect(() => importAppKey("not a key")).toThrow(/PEM/);
  });

  it("signs a short-lived JWT that verifies with the App's public key", async () => {
    const jwt = await appJwt("12345", await importAppKey(PKCS1_PEM), 1_000_000);
    const [head, body, sig] = jwt.split(".");
    expect(decode(head)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(decode(body)).toEqual({ iat: 999_940, exp: 1_000_540, iss: "12345" });
    const bytes = Uint8Array.from(atob(sig.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    expect(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", pair.publicKey, bytes, new TextEncoder().encode(`${head}.${body}`))).toBe(true);
  });
});

describe("installation tokens", () => {
  it("mints a read-only token for just the one repository and reuses it", async () => {
    const gh = fakeGitHub();
    expect(await installationToken("1", PKCS1_PEM, "me", "secret", gh.fetchImpl)).toBe("ghs_token_1");
    expect(await installationToken("1", PKCS1_PEM, "Me", "Secret", gh.fetchImpl)).toBe("ghs_token_1");
    expect(gh.minted()).toBe(1);
    const mint = gh.calls.find((c) => c.method === "POST")!;
    expect(JSON.parse(mint.body!)).toEqual({ repositories: ["secret"], permissions: { contents: "read", metadata: "read" } });
    expect(mint.auth.split(".")).toHaveLength(3); // a JWT, not a token
  });

  it("mints a new token shortly before the old one expires", async () => {
    const gh = fakeGitHub();
    await installationToken("1", PKCS1_PEM, "me", "secret", gh.fetchImpl);
    expect(await installationToken("1", PKCS1_PEM, "me", "secret", gh.fetchImpl, Date.now() + 56 * 60_000)).toBe("ghs_token_2");
  });

  it("explains a repository the App isn't installed on", async () => {
    const gh = fakeGitHub();
    await expect(installationToken("1", PKCS1_PEM, "me", "other", gh.fetchImpl)).rejects.toThrow(/isn't installed on me\/other/);
  });
});

describe("keyhole server with a GitHub App", () => {
  function setup() {
    const gh = fakeGitHub();
    const env: Env = { LINKS: memoryKV(), GITHUB_APP_ID: "12345", GITHUB_APP_PRIVATE_KEY: PKCS1_PEM, ADMIN_KEY: ADMIN, ALLOWED_ORIGINS: SITE };
    const call = (path: string, init: RequestInit = {}) =>
      handle(new Request("https://server.example" + path, { ...init, headers: { Origin: SITE, Authorization: `Bearer ${ADMIN}`, "Content-Type": "application/json", ...(init.headers as object) } }), env, gh.fetchImpl);
    return { gh, env, call };
  }

  it("creates and serves links with installation tokens, never returning them", async () => {
    const { gh, call } = setup();
    expect(await (await call("/admin/status")).json()).toEqual({ auth: "app" });
    const link = (await (await call("/admin/links", { method: "POST", body: JSON.stringify({ owner: "me", repo: "secret" }) })).json()) as { id: string };
    for (const p of ["info", "repos/me/secret", "repos/me/secret/git/trees/main?recursive=1"]) {
      const res = await call(`/l/${link.id}/${p}`);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain("ghs_token");
      expect(text).not.toContain("PRIVATE KEY");
    }
    expect(gh.minted()).toBe(1);
    const repoCalls = gh.calls.filter((c) => c.url.startsWith("https://api.github.com/repos/me/secret") && !c.url.endsWith("/installation"));
    expect(repoCalls.every((c) => c.auth === "Bearer ghs_token_1")).toBe(true);
    expect(gh.calls.every((c) => c.url.startsWith("https://api.github.com/"))).toBe(true);
  });

  it("tells the owner to install the App on a new repository", async () => {
    const { call } = setup();
    const res = await call("/admin/links", { method: "POST", body: JSON.stringify({ owner: "me", repo: "other" }) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string }).message).toMatch(/isn't installed on me\/other/);
  });

  it("reports which credential the server uses", async () => {
    const { env, call } = setup();
    delete env.GITHUB_APP_ID;
    env.GITHUB_TOKEN = "github_pat_x";
    expect(await (await call("/admin/status")).json()).toEqual({ auth: "token" });
    delete env.GITHUB_TOKEN;
    expect(await (await call("/admin/status")).json()).toEqual({ auth: "none" });
  });
});
