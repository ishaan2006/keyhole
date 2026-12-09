import { describe, expect, it } from "vitest";
import { handle, upstreamPath, type Env, type KVNamespace, type LinkRecord } from "../worker/src/index";

const ADMIN = "a-very-long-admin-key-for-tests-123456";
const SITE = "https://me.github.io";
const TOKEN = "github_pat_SECRET_SHOULD_NEVER_LEAK";

function memoryKV(): KVNamespace & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async get(key) { const v = data.get(key); return v === undefined ? null : JSON.parse(v); },
    async put(key, value) { data.set(key, value); },
    async delete(key) { data.delete(key); },
    async list({ prefix }) { return { keys: [...data.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
  };
}

function setup() {
  const kv = memoryKV();
  const env: Env = { LINKS: kv, GITHUB_TOKEN: TOKEN, ADMIN_KEY: ADMIN, ALLOWED_ORIGINS: SITE };
  const calls: { url: string; auth: string | null }[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls.push({ url, auth: new Headers(init?.headers).get("Authorization") });
    if (url.includes("/missing")) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify({ ok: true, url }), { status: 200, headers: { "Content-Type": "application/json", "x-ratelimit-remaining": "4999" } });
  };
  const call = (path: string, init: RequestInit & { origin?: string | null } = {}) => {
    const headers = new Headers(init.headers);
    if (init.origin !== null) headers.set("Origin", init.origin ?? SITE);
    return handle(new Request("https://server.example" + path, { ...init, headers }), env, fetchImpl);
  };
  const admin = (path: string, init: RequestInit = {}) =>
    call(path, { ...init, headers: { Authorization: `Bearer ${ADMIN}`, "Content-Type": "application/json", ...(init.headers as Record<string, string>) } });
  const create = async (body: object) => (await (await admin("/admin/links", { method: "POST", body: JSON.stringify(body) })).json()) as LinkRecord & { id: string };
  return { kv, env, calls, call, admin, create };
}

describe("keyhole server: admin", () => {
  it("rejects a wrong or missing admin key", async () => {
    const { call } = setup();
    expect((await call("/admin/links")).status).toBe(401);
    expect((await call("/admin/links", { headers: { Authorization: "Bearer nope" } })).status).toBe(401);
  });

  it("refuses to run admin routes with a short admin key", async () => {
    const { env, admin } = setup();
    env.ADMIN_KEY = "short";
    expect((await admin("/admin/links")).status).toBe(503);
  });

  it("creates, lists and revokes a link", async () => {
    const { admin, create, call } = setup();
    const link = await create({ owner: "me", repo: "secret", ref: "main", label: "For reviewers", expiresInDays: 7 });
    expect(link.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(link.expiresAt! - link.createdAt).toBe(7 * 86400);
    const list = (await (await admin("/admin/links")).json()) as { links: { id: string }[] };
    expect(list.links.map((l) => l.id)).toEqual([link.id]);
    expect((await call(`/l/${link.id}/info`)).status).toBe(200);
    expect((await admin(`/admin/links/${link.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await call(`/l/${link.id}/info`)).status).toBe(401);
  });

  it("refuses a repo the server's token can't read", async () => {
    const { admin } = setup();
    const res = await admin("/admin/links", { method: "POST", body: JSON.stringify({ owner: "me", repo: "missing" }) });
    expect(res.status).toBe(400);
  });

  it("validates input", async () => {
    const { admin } = setup();
    for (const body of [{ owner: "../x", repo: "r" }, { owner: "me", repo: ".." }, { owner: "me", repo: "r", expiresInDays: 0 }, { owner: "me", repo: "r", ref: "a b" }]) {
      expect((await admin("/admin/links", { method: "POST", body: JSON.stringify(body) })).status).toBe(400);
    }
  });
});

describe("keyhole server: viewer proxy", () => {
  it("never returns the token and sends it only to api.github.com", async () => {
    const { create, call, calls } = setup();
    const { id } = await create({ owner: "me", repo: "secret" });
    for (const p of ["info", "repos/me/secret", "repos/me/secret/branches?per_page=100&page=1", "repos/me/secret/git/trees/main?recursive=1",
      "repos/me/secret/commits/feature%2Fx", `repos/me/secret/git/blobs/${"a".repeat(40)}`]) {
      const res = await call(`/l/${id}/${p}`);
      expect(res.status).toBe(200);
      const text = await res.text() + JSON.stringify([...res.headers]);
      expect(text).not.toContain(TOKEN);
    }
    expect(calls.every((c) => c.url.startsWith("https://api.github.com/repos/me/secret"))).toBe(true);
    expect(calls.some((c) => c.url.endsWith("/commits/feature%2Fx"))).toBe(true);
  });

  it("only reaches the linked repository and allowlisted endpoints", async () => {
    const { create, call, calls } = setup();
    const { id } = await create({ owner: "me", repo: "secret" });
    calls.length = 0;
    for (const p of ["repos/me/other", "repos/other/secret/git/trees/main", "repos/me/secret/contents/README.md", "repos/me/secret/git/blobs/xyz",
      "repos/me/secret/git/trees/a/b", "repos/me/secret/collaborators", "user/repos"]) {
      expect((await call(`/l/${id}/${p}`)).status).toBe(404);
    }
    expect(calls).toEqual([]);
  });

  it("treats unknown and expired links as revoked", async () => {
    const { kv, call } = setup();
    expect((await call(`/l/${"x".repeat(22)}/info`)).status).toBe(401);
    kv.data.set("link:" + "y".repeat(22), JSON.stringify({ owner: "me", repo: "r", createdAt: 1, expiresAt: 2 }));
    expect((await call(`/l/${"y".repeat(22)}/info`)).status).toBe(401);
  });

  it("blocks other websites and allows the Keyhole site", async () => {
    const { create, call } = setup();
    const { id } = await create({ owner: "me", repo: "secret" });
    expect((await call(`/l/${id}/info`, { origin: "https://evil.example" })).status).toBe(403);
    const ok = await call(`/l/${id}/info`);
    expect(ok.headers.get("Access-Control-Allow-Origin")).toBe(SITE);
  });
});

describe("upstreamPath", () => {
  const record: LinkRecord = { owner: "Me", repo: "Secret", createdAt: 0 };
  it("rebuilds the path from the stored record", () => {
    expect(upstreamPath(record, ["repos", "me", "secret"], new URLSearchParams())).toBe("/repos/Me/Secret");
    expect(upstreamPath(record, ["repos", "me", "secret", "branches"], new URLSearchParams("per_page=500"))).toBeUndefined();
  });
});
