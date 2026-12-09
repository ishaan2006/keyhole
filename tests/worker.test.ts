import { describe, expect, it } from "vitest";
import { clearCache, handle, inScope, linkThrottle, parseViewerRequest, resetThrottle, scopeCommit, validScopePath, type Env, type KVNamespace, type LinkRecord } from "../worker/src/index";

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

describe("parseViewerRequest", () => {
  const record: LinkRecord = { owner: "Me", repo: "Secret", createdAt: 0 };
  const parse = (path: string) => {
    const [p, q] = path.split("?");
    return parseViewerRequest(record, p.split("/"), new URLSearchParams(q));
  };
  it("accepts the viewer's reads and nothing else", () => {
    expect(parse("repos/me/secret")).toEqual({ kind: "repo" });
    expect(parse("repos/me/secret/branches?per_page=500")).toBeUndefined();
    expect(parse("repos/me/secret/commits?sha=main&path=src/a.ts&per_page=30&page=2")).toEqual({ kind: "commits", sha: "main", path: "src/a.ts", perPage: 30, page: 2 });
    expect(parse("repos/me/secret/commits?path=../x")).toBeUndefined();
    expect(parse(`repos/me/secret/git/blobs/${"a".repeat(40)}?ref=main`)).toEqual({ kind: "blob", sha: "a".repeat(40), ref: "main" });
    expect(parse("repos/me/secret/compare/a...b")).toBeUndefined();
  });
  it("checks scope paths", () => {
    expect(validScopePath("docs/guide")).toBe(true);
    for (const bad of ["", "/abs", "a//b", "a/../b", "./a", "a/"]) expect(validScopePath(bad)).toBe(false);
    const scoped: LinkRecord = { ...record, path: "docs" };
    expect(inScope(scoped, "docs")).toBe(true);
    expect(inScope(scoped, "docs/a.md")).toBe(true);
    expect(inScope(scoped, "docs-old/a.md")).toBe(false);
    expect(inScope(scoped, "src/a.ts")).toBe(false);
  });
});

// A small fake GitHub for scoped links: two commits on main, a feature branch, and a few files.
const OLD = "1".repeat(40), HEAD = "2".repeat(40), FEATURE = "3".repeat(40);
const BLOB = { readme: "a".repeat(40), guide: "b".repeat(40), secret: "c".repeat(40) };
const TREE = [
  { path: "README.md", type: "blob", sha: BLOB.readme },
  { path: "docs", type: "tree", sha: "d".repeat(40) },
  { path: "docs/guide.md", type: "blob", sha: BLOB.guide },
  { path: "src", type: "tree", sha: "e".repeat(40) },
  { path: "src/secret.ts", type: "blob", sha: BLOB.secret },
];

function scopedSetup() {
  const base = setup();
  clearCache();
  const fetchImpl = async (url: string) => {
    base.calls.push({ url, auth: null });
    const u = new URL(url);
    const p = u.pathname.replace("/repos/me/secret", "");
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (p === "") return reply({ full_name: "me/secret", default_branch: "main" });
    if (p.startsWith("/compare/")) {
      const [from] = p.slice(9).split("...");
      return reply({ status: from === OLD || from === HEAD ? "ahead" : "diverged" });
    }
    if (p.startsWith("/git/trees/")) return reply({ sha: "t", truncated: false, tree: TREE });
    if (p.startsWith("/commits/")) return reply({ sha: HEAD, commit: { message: "m", author: { name: "a", date: "2026-01-01T00:00:00Z" } },
      files: [{ filename: "docs/guide.md", additions: 2, deletions: 1, patch: "@@" }, { filename: "src/secret.ts", additions: 5, deletions: 0, patch: "+key" }] });
    if (p === "/commits") return reply(u.searchParams.get("path") ? [{ sha: OLD }] : []);
    if (p.startsWith("/git/blobs/")) return reply({ content: "", encoding: "base64" });
    return reply({}, 404);
  };
  const call = (path: string) => handle(new Request("https://server.example" + path, { headers: { Origin: SITE } }), base.env, fetchImpl);
  const link = async (record: Partial<LinkRecord>) => {
    const id = "s".repeat(21) + Object.keys(record).length;
    base.kv.data.set("link:" + id, JSON.stringify({ owner: "me", repo: "secret", createdAt: 1, ...record }));
    return (p: string) => call(`/l/${id}/repos/me/secret/${p}`);
  };
  return { ...base, call, link };
}

describe("keyhole server: scoped links", () => {
  it("a folder link sees only that folder", async () => {
    const { link } = scopedSetup();
    const get = await link({ path: "docs" });
    const tree = (await (await get("git/trees/main?recursive=1")).json()) as { tree: { path: string }[] };
    expect(tree.tree.map((e) => e.path)).toEqual(["docs", "docs/guide.md"]);
    expect((await get(`git/blobs/${BLOB.guide}?ref=main`)).status).toBe(200);
    expect((await get(`git/blobs/${BLOB.secret}?ref=main`)).status).toBe(404);
    expect((await get(`git/blobs/${BLOB.readme}`)).status).toBe(404);
    const commit = (await (await get(`commits/${HEAD}`)).json()) as { files: { filename: string }[]; stats: { additions: number } };
    expect(commit.files.map((f) => f.filename)).toEqual(["docs/guide.md"]);
    expect(commit.stats.additions).toBe(2);
    expect((await get("commits?sha=main&path=src")).status).toBe(404);
  });

  it("a folder link shows the latest commit that touched the folder", async () => {
    const { link, calls } = scopedSetup();
    const get = await link({ path: "docs" });
    expect((await get("commits/main")).status).toBe(200);
    expect(calls.some((c) => c.url.includes("/commits?") && c.url.includes("path=docs"))).toBe(true);
    expect(calls.at(-1)!.url).toContain(`/commits/${OLD}`);
  });

  it("a folder link's history is limited to the folder", async () => {
    const { link, calls } = scopedSetup();
    const get = await link({ path: "docs" });
    expect((await get("commits?sha=main")).status).toBe(200);
    expect(calls.at(-1)!.url).toContain("path=docs");
  });

  it("a branch-locked link sees the branch and its history only", async () => {
    const { link } = scopedSetup();
    const get = await link({ ref: "main", lockRef: true });
    expect(await (await get("branches")).json()).toEqual([{ name: "main" }]);
    expect((await get("git/trees/main?recursive=1")).status).toBe(200);
    expect((await get(`git/trees/${OLD}?recursive=1`)).status).toBe(200);
    expect((await get("git/trees/feature?recursive=1")).status).toBe(404);
    expect((await get(`git/trees/${FEATURE}?recursive=1`)).status).toBe(404);
    expect((await get(`commits/${FEATURE}`)).status).toBe(404);
    expect((await get("commits?sha=feature")).status).toBe(404);
    expect((await get(`git/blobs/${BLOB.secret}?ref=${FEATURE}`)).status).toBe(404);
    expect((await get(`git/blobs/${BLOB.secret}?ref=main`)).status).toBe(200);
  });

  it("counts views and reports them to the owner", async () => {
    const { create, call, admin } = setup();
    const { id } = await create({ owner: "me", repo: "secret" });
    await call(`/l/${id}/info`);
    await call(`/l/${id}/info`);
    const list = (await (await admin("/admin/links")).json()) as { links: { views: number }[] };
    expect(list.links[0].views).toBe(2);
  });

  it("stores scope settings on create", async () => {
    const { create } = setup();
    const link = await create({ owner: "me", repo: "secret", ref: "main", lockRef: true, path: "docs" });
    expect(link).toMatchObject({ ref: "main", lockRef: true, path: "docs" });
    const bad = await create({ owner: "me", repo: "secret", path: "../etc" });
    expect((bad as unknown as { message: string }).message).toMatch(/path/);
  });
});

describe("keyhole server: per-link limits", () => {
  it("asks a busy link to wait, per minute and per hour", async () => {
    resetThrottle();
    let allow = true;
    const env = { LINKS: undefined as never, LINK_LIMITER: { limit: async () => ({ success: allow }) }, LINK_REQUESTS_PER_HOUR: "3" };
    const t = Date.UTC(2026, 0, 1, 10, 59, 30);
    expect(await linkThrottle(env, "a", t)).toBe(0);
    allow = false;
    expect(await linkThrottle(env, "a", t)).toBe(30);
    allow = true;
    expect(await linkThrottle(env, "a", t)).toBe(0);
    expect(await linkThrottle(env, "a", t)).toBe(0);
    expect(await linkThrottle(env, "a", t)).toBe(30); // hourly budget of 3 used, next hour starts in 30 s
    expect(await linkThrottle(env, "b", t)).toBe(0); // other links are unaffected
    expect(await linkThrottle(env, "a", t + 31_000)).toBe(0);
  });

  it("returns 429 with Retry-After that the site can read", async () => {
    resetThrottle();
    const { create, call, env } = setup();
    env.LINK_LIMITER = { limit: async () => ({ success: false }) };
    const { id } = await create({ owner: "me", repo: "secret" });
    expect((await call(`/l/${id}/info`)).status).toBe(200); // opening the link isn't throttled
    const res = await call(`/l/${id}/repos/me/secret`);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(res.headers.get("Access-Control-Expose-Headers")).toContain("Retry-After");
  });
});

describe("keyhole server: commits on folder links", () => {
  const record: LinkRecord = { owner: "me", repo: "secret", createdAt: 0, path: "docs" };
  const base = { sha: "1".repeat(40), parents: [{ sha: "0".repeat(40) }], author: { login: "me" } };
  it("keeps commits that touch the folder, trimmed to it", () => {
    const c = scopeCommit(record, { ...base, commit: { message: "Update docs and keys", author: { name: "Me", email: "me@x", date: "d" } },
      files: [{ filename: "docs/a.md", additions: 1, deletions: 0 }, { filename: "src/keys.ts", additions: 9, deletions: 0 }] });
    expect(c.commit.message).toBe("Update docs and keys");
    expect(c.files.map((f) => f.filename)).toEqual(["docs/a.md"]);
    expect(JSON.stringify(c)).not.toContain("me@x");
    expect(c).not.toHaveProperty("author");
  });
  it("hides the message and author of commits that don't touch it", () => {
    const c = scopeCommit(record, { ...base, commit: { message: "Add the secret launch plan", author: { name: "Me", date: "d" } },
      files: [{ filename: "src/plan.ts", additions: 9, deletions: 0 }] });
    expect(JSON.stringify(c)).not.toMatch(/launch plan|plan\.ts|"Me"/);
    expect(c.commit.author.name).toBe("Hidden");
    expect(c.files).toEqual([]);
  });
});

describe("keyhole server: huge repositories", () => {
  it("walks down to a folder when GitHub truncates the tree", async () => {
    clearCache();
    const kv = memoryKV();
    const env: Env = { LINKS: kv, GITHUB_TOKEN: TOKEN, ADMIN_KEY: ADMIN, ALLOWED_ORIGINS: SITE };
    const DEEP = "9".repeat(40);
    const fetchImpl = async (url: string) => {
      const p = new URL(url).pathname.replace("/repos/me/big", "");
      const reply = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
      if (url.includes("recursive=1") && p === "/git/trees/main") return reply({ sha: "r", truncated: true, tree: [{ path: "a", type: "tree", sha: "t1" }] });
      if (p === "/git/trees/main") return reply({ sha: "r", truncated: false, tree: [{ path: "a", type: "tree", sha: "t1" }, { path: "z", type: "tree", sha: "tz" }] });
      if (p === "/git/trees/t1") return reply({ sha: "t1", truncated: false, tree: [{ path: "b", type: "tree", sha: "t2" }] });
      if (p === "/git/trees/t2") return reply({ sha: "t2", truncated: false, tree: [{ path: "deep.txt", type: "blob", sha: DEEP }, { path: "sub", type: "tree", sha: "t3" }] });
      if (p.startsWith("/git/blobs/")) return reply({ content: "", encoding: "base64" });
      return new Response("{}", { status: 404 });
    };
    kv.data.set("link:" + "w".repeat(22), JSON.stringify({ owner: "me", repo: "big", createdAt: 1, path: "a/b" }));
    const get = (p: string) => handle(new Request(`https://server.example/l/${"w".repeat(22)}/repos/me/big/${p}`, { headers: { Origin: SITE } }), env, fetchImpl);
    const tree = (await (await get("git/trees/main?recursive=1")).json()) as { tree: { path: string }[] };
    expect(tree.tree.map((e) => e.path)).toEqual(["a", "a/b", "a/b/deep.txt", "a/b/sub"]);
    expect((await get(`git/blobs/${DEEP}?ref=main`)).status).toBe(200);
  });
});
