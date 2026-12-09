/**
 * Keyhole server: a Cloudflare Worker that keeps the GitHub token on the
 * server. A share link carries only this server's URL and a random link ID.
 *
 *   GET    /l/<id>/info                                   link details for the viewer
 *   GET    /l/<id>/repos/<owner>/<repo>[/...]             read-only GitHub proxy (allowlisted paths)
 *
 * A link can be scoped to one branch (`lockRef`: that branch and the commits in its history)
 * and/or one folder or file (`path`). The server enforces both: trees and diffs are filtered,
 * and blobs are served only if they appear inside the scope at an allowed revision.
 *   GET    /admin/links                                   list links      (Authorization: Bearer ADMIN_KEY)
 *   POST   /admin/links                                   create a link   (Authorization: Bearer ADMIN_KEY)
 *   DELETE /admin/links/<id>                              revoke a link   (Authorization: Bearer ADMIN_KEY)
 *
 * The token is only ever sent to api.github.com and never appears in a response.
 */

export interface KVNamespace {
  get(key: string, type: "json"): Promise<unknown>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options: { prefix: string; cursor?: string }): Promise<{ keys: { name: string }[]; list_complete: boolean; cursor?: string }>;
}

export interface Env {
  LINKS: KVNamespace;
  /** Fine-grained, read-only token. Optional: without it only public repos work. */
  GITHUB_TOKEN?: string;
  /** Long random secret for creating and revoking links. */
  ADMIN_KEY?: string;
  /** Comma-separated origins of the Keyhole sites allowed to call this server, e.g. https://you.github.io */
  ALLOWED_ORIGINS?: string;
}

export interface LinkRecord {
  owner: string;
  repo: string;
  ref?: string;
  /** Only `ref` and commits in its history can be read. */
  lockRef?: boolean;
  /** Only this folder or file (and the folders above it, for navigation) can be read. */
  path?: string;
  label?: string;
  /** Unix seconds. */
  createdAt: number;
  /** Unix seconds. */
  expiresAt?: number;
}

const GITHUB = "https://api.github.com";
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const LINK_ID = /^[A-Za-z0-9_-]{22}$/;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const MAX_REF = 255;
const MAX_LABEL = 120;
const MAX_LIST = 200;
const MAX_PATH = 1024;

/** A repository-relative path with no empty, "." or ".." segments. */
export function validScopePath(p: unknown): p is string {
  return typeof p === "string" && p.length > 0 && p.length <= MAX_PATH && !/[\u0000-\u001f]/.test(p)
    && p.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

export function inScope(record: LinkRecord, path: string): boolean {
  return !record.path || path === record.path || path.startsWith(record.path + "/");
}

/** Folders above the scope stay visible so the viewer can navigate down to it. */
function aboveScope(record: LinkRecord, path: string): boolean {
  return !!record.path && record.path.startsWith(path + "/");
}

const scoped = (r: LinkRecord) => Boolean(r.lockRef || r.path);

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const now = () => Math.floor(Date.now() / 1000);

function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean);
}

function corsHeaders(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get("Origin");
  if (!origin || !allowedOrigins(env).includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, X-GitHub-Api-Version",
    "Access-Control-Expose-Headers": "x-ratelimit-remaining, x-ratelimit-reset",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

function json(req: Request, env: Env, status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...corsHeaders(req, env), ...extra },
  });
}

const fail = (req: Request, env: Env, status: number, message: string) => json(req, env, status, { message });

/** Compare secrets without leaking where they differ. */
async function sameSecret(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  const u = new Uint8Array(x);
  const v = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i];
  return diff === 0;
}

export function newLinkId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function githubHeaders(env: Env): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "keyhole-server",
    ...(env.GITHUB_TOKEN ? { Authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}),
  };
}

async function readLink(env: Env, id: string): Promise<LinkRecord | undefined> {
  if (!LINK_ID.test(id)) return undefined;
  const record = (await env.LINKS.get("link:" + id, "json")) as LinkRecord | null;
  if (!record) return undefined;
  if (record.expiresAt !== undefined && record.expiresAt <= now()) return undefined;
  return record;
}

function decodeSegment(s: string): string | undefined {
  try {
    return decodeURIComponent(s);
  } catch {
    return undefined;
  }
}

const validRef = (ref: string | undefined): ref is string => !!ref && ref.length <= MAX_REF && !/[\u0000-\u001f\s]/.test(ref);

function pageParam(search: URLSearchParams, name: string, fallback: number, max: number): number | undefined {
  const raw = search.get(name);
  const n = raw === null ? fallback : Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= max ? n : undefined;
}

/** The GitHub reads a viewer may ask for. Anything else is refused before reaching GitHub. */
export type ViewerRequest =
  | { kind: "repo" }
  | { kind: "branches"; perPage: number; page: number }
  | { kind: "tree"; ref: string }
  | { kind: "commit"; ref: string }
  | { kind: "commits"; sha?: string; path?: string; perPage: number; page: number }
  | { kind: "blob"; sha: string; ref?: string };

export function parseViewerRequest(record: LinkRecord, rest: string[], search: URLSearchParams): ViewerRequest | undefined {
  const [r, owner, repo, ...tail] = rest;
  if (r !== "repos" || !owner || !repo) return undefined;
  if (owner.toLowerCase() !== record.owner.toLowerCase() || repo.toLowerCase() !== record.repo.toLowerCase()) return undefined;
  const key = tail.join("/");
  if (tail.length === 0) return { kind: "repo" };
  if (key === "branches") {
    const perPage = pageParam(search, "per_page", 30, 100);
    const page = pageParam(search, "page", 1, 100);
    return perPage && page ? { kind: "branches", perPage, page } : undefined;
  }
  if (key === "commits") {
    const perPage = pageParam(search, "per_page", 30, 100);
    const page = pageParam(search, "page", 1, 400);
    const sha = search.get("sha") ?? undefined;
    const path = search.get("path") ?? undefined;
    if (!perPage || !page || (sha !== undefined && !validRef(sha)) || (path !== undefined && path !== "" && !validScopePath(path))) return undefined;
    return { kind: "commits", sha, path: path || undefined, perPage, page };
  }
  const refAfter = (prefix: string[]) => {
    if (tail.length !== prefix.length + 1 || prefix.some((p, i) => tail[i] !== p)) return undefined;
    const ref = decodeSegment(tail[prefix.length]);
    return validRef(ref) ? ref : undefined;
  };
  const tree = refAfter(["git", "trees"]);
  if (tree) return { kind: "tree", ref: tree };
  const commit = refAfter(["commits"]);
  if (commit) return { kind: "commit", ref: commit };
  if (tail.length === 3 && tail[0] === "git" && tail[1] === "blobs" && SHA.test(tail[2])) {
    const ref = search.get("ref") ?? undefined;
    if (ref !== undefined && !validRef(ref)) return undefined;
    return { kind: "blob", sha: tail[2], ref };
  }
  return undefined;
}

// ---- small in-memory cache (per Worker instance) ----

const memo = new Map<string, { until: number; value: unknown }>();

async function cached<T>(key: string, ttlSeconds: number, load: () => Promise<T | undefined>): Promise<T | undefined> {
  const hit = memo.get(key);
  if (hit && hit.until > Date.now()) return hit.value as T;
  const value = await load();
  if (value !== undefined) {
    if (memo.size >= 50) memo.delete(memo.keys().next().value!);
    memo.set(key, { until: Date.now() + ttlSeconds * 1000, value });
  }
  return value;
}

/** For tests. */
export function clearCache(): void {
  memo.clear();
}

/** GitHub answered with an error; relay it to the viewer as is. */
class UpstreamError extends Error {
  constructor(readonly response: Response) {
    super(`GitHub returned ${response.status}`);
  }
}

function relay(req: Request, env: Env, upstream: Response, immutable = false): Response {
  const headers: Record<string, string> = {
    "Content-Type": upstream.headers.get("Content-Type") ?? "application/json",
    "Cache-Control": upstream.ok && immutable ? "private, max-age=31536000, immutable" : "no-store",
    ...corsHeaders(req, env),
  };
  for (const h of ["x-ratelimit-remaining", "x-ratelimit-reset"]) {
    const v = upstream.headers.get(h);
    if (v !== null) headers[h] = v;
  }
  // GitHub's JSON never contains the token.
  return new Response(upstream.body, { status: upstream.status, headers });
}

function github(env: Env, fetchImpl: Fetch, path: string): Promise<Response> {
  return fetchImpl(GITHUB + path, { headers: githubHeaders(env) });
}

async function githubJson<T>(env: Env, fetchImpl: Fetch, path: string): Promise<T> {
  const response = await github(env, fetchImpl, path);
  if (!response.ok) throw new UpstreamError(response);
  return (await response.json()) as T;
}

const repoBase = (r: LinkRecord) => `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}`;
const isCommitSha = (ref: string) => /^[0-9a-f]{40}$/.test(ref);

/** For a branch-locked link: the branch itself, or a commit in its history. */
async function refAllowed(env: Env, fetchImpl: Fetch, record: LinkRecord, ref: string): Promise<boolean> {
  if (!record.lockRef || ref === record.ref) return true;
  if (!isCommitSha(ref) || !record.ref) return false;
  const key = `${record.owner}/${record.repo}:${ref}..${record.ref}`.toLowerCase();
  const ok = await cached(key, 3600, async () => {
    const res = await github(env, fetchImpl, `${repoBase(record)}/compare/${ref}...${encodeURIComponent(record.ref!)}?per_page=1`);
    if (!res.ok) return undefined;
    const { status } = (await res.json()) as { status?: string };
    // "ahead" or "identical": the branch contains this commit.
    return status === "ahead" || status === "identical" ? true : undefined;
  });
  return ok === true;
}

interface TreeData {
  sha: string;
  truncated: boolean;
  tree: { path: string; type: string; sha: string; size?: number }[];
}

function treeAt(env: Env, fetchImpl: Fetch, record: LinkRecord, ref: string): Promise<TreeData | undefined> {
  const key = `${record.owner}/${record.repo}@${ref}`.toLowerCase();
  return cached(key, isCommitSha(ref) ? 3600 : 60, () =>
    githubJson<TreeData>(env, fetchImpl, `${repoBase(record)}/git/trees/${encodeURIComponent(ref)}?recursive=1`));
}

const notInLink = (req: Request, env: Env) => fail(req, env, 404, "That isn't part of this link.");

async function serveViewer(req: Request, env: Env, fetchImpl: Fetch, record: LinkRecord, want: ViewerRequest): Promise<Response> {
  const base = repoBase(record);
  const ok = (data: unknown) => json(req, env, 200, data);
  const pass = async (path: string, immutable = false) => relay(req, env, await github(env, fetchImpl, path), immutable);

  switch (want.kind) {
    case "repo":
      return pass(base);
    case "branches":
      if (record.lockRef) return ok(want.page === 1 ? [{ name: record.ref }] : []);
      return pass(`${base}/branches?per_page=${want.perPage}&page=${want.page}`);
    case "tree": {
      if (!(await refAllowed(env, fetchImpl, record, want.ref))) return notInLink(req, env);
      if (!record.path) return pass(`${base}/git/trees/${encodeURIComponent(want.ref)}?recursive=1`, isCommitSha(want.ref));
      const data = (await treeAt(env, fetchImpl, record, want.ref))!;
      return ok({ ...data, tree: data.tree.filter((e) => inScope(record, e.path) || (e.type === "tree" && aboveScope(record, e.path))) });
    }
    case "commit": {
      if (!(await refAllowed(env, fetchImpl, record, want.ref))) return notInLink(req, env);
      if (!record.path) return pass(`${base}/commits/${encodeURIComponent(want.ref)}`);
      type Commit = { files?: { filename: string; previous_filename?: string; additions: number; deletions: number }[] };
      const data = await githubJson<Commit>(env, fetchImpl, `${base}/commits/${encodeURIComponent(want.ref)}`);
      const files = (data.files ?? []).filter((f) => inScope(record, f.filename) || (f.previous_filename !== undefined && inScope(record, f.previous_filename)));
      const additions = files.reduce((n, f) => n + f.additions, 0);
      const deletions = files.reduce((n, f) => n + f.deletions, 0);
      return ok({ ...data, files, stats: { additions, deletions, total: additions + deletions } });
    }
    case "commits": {
      const sha = want.sha ?? record.ref;
      if (record.lockRef && (!sha || !(await refAllowed(env, fetchImpl, record, sha)))) return notInLink(req, env);
      let path = want.path;
      if (record.path) {
        if (!path) path = record.path;
        else if (!inScope(record, path)) return notInLink(req, env);
      }
      const q = new URLSearchParams({ per_page: String(want.perPage), page: String(want.page) });
      if (sha) q.set("sha", sha);
      if (path) q.set("path", path);
      return pass(`${base}/commits?${q}`);
    }
    case "blob": {
      if (!scoped(record)) return pass(`${base}/git/blobs/${want.sha}`, true);
      const ref = want.ref ?? record.ref ?? (await githubJson<{ default_branch: string }>(env, fetchImpl, base)).default_branch;
      if (!(await refAllowed(env, fetchImpl, record, ref))) return notInLink(req, env);
      const data = (await treeAt(env, fetchImpl, record, ref))!;
      if (!data.tree.some((e) => e.type === "blob" && e.sha === want.sha && inScope(record, e.path))) return notInLink(req, env);
      return pass(`${base}/git/blobs/${want.sha}`, true);
    }
  }
}

async function serveViewerSafely(req: Request, env: Env, fetchImpl: Fetch, record: LinkRecord, want: ViewerRequest): Promise<Response> {
  try {
    return await serveViewer(req, env, fetchImpl, record, want);
  } catch (e) {
    if (e instanceof UpstreamError) return relay(req, env, e.response);
    return fail(req, env, 502, "Could not reach GitHub.");
  }
}

interface CreateBody {
  owner?: unknown;
  repo?: unknown;
  ref?: unknown;
  lockRef?: unknown;
  path?: unknown;
  label?: unknown;
  expiresInDays?: unknown;
}

async function createLink(req: Request, env: Env, fetchImpl: Fetch): Promise<Response> {
  let body: CreateBody;
  try {
    body = (await req.json()) as CreateBody;
  } catch {
    return fail(req, env, 400, "Send a JSON body.");
  }
  const { owner, repo, ref, label, expiresInDays, lockRef, path } = body;
  if (typeof owner !== "string" || !OWNER.test(owner)) return fail(req, env, 400, "Invalid owner.");
  if (typeof repo !== "string" || !REPO.test(repo) || repo === "." || repo === "..") return fail(req, env, 400, "Invalid repository name.");
  if (ref !== undefined && (typeof ref !== "string" || !ref || ref.length > MAX_REF || /[\u0000-\u001f\s]/.test(ref))) return fail(req, env, 400, "Invalid branch.");
  if (lockRef !== undefined && typeof lockRef !== "boolean") return fail(req, env, 400, "lockRef must be true or false.");
  if (path !== undefined && path !== "" && !validScopePath(path)) return fail(req, env, 400, "Invalid folder or file path.");
  if (label !== undefined && (typeof label !== "string" || label.length > MAX_LABEL)) return fail(req, env, 400, `Labels can be up to ${MAX_LABEL} characters.`);
  if (expiresInDays !== undefined && (typeof expiresInDays !== "number" || !Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 366)) {
    return fail(req, env, 400, "Expiry must be 1 to 366 days.");
  }

  let check: Response;
  try {
    check = await fetchImpl(`${GITHUB}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, { headers: githubHeaders(env) });
  } catch {
    return fail(req, env, 502, "Could not reach GitHub.");
  }
  if (!check.ok) return fail(req, env, 400, `This server's GitHub token can't read ${owner}/${repo} (GitHub returned ${check.status}).`);
  const branch = typeof ref === "string" && ref ? ref : ((await check.json().catch(() => ({}))) as { default_branch?: string }).default_branch;
  if (lockRef && !branch) return fail(req, env, 400, "Choose a branch to lock the link to.");

  const createdAt = now();
  const record: LinkRecord = {
    owner,
    repo,
    createdAt,
    ...(lockRef ? { ref: branch, lockRef: true } : ref ? { ref } : {}),
    ...(typeof path === "string" && path ? { path } : {}),
    ...(label ? { label: label.trim() } : {}),
    ...(expiresInDays ? { expiresAt: createdAt + expiresInDays * 86400 } : {}),
  };
  const id = newLinkId();
  await env.LINKS.put("link:" + id, JSON.stringify(record), expiresInDays ? { expirationTtl: expiresInDays * 86400 } : undefined);
  return json(req, env, 201, { id, ...record });
}

/** Opening a link counts one view. Best effort: KV is eventually consistent and the free plan allows 1,000 writes a day. */
async function countView(env: Env, id: string, record: LinkRecord): Promise<void> {
  try {
    const views = Number(await env.LINKS.get("views:" + id, "json")) || 0;
    const ttl = record.expiresAt ? Math.max(60, record.expiresAt - now()) : undefined;
    await env.LINKS.put("views:" + id, String(views + 1), ttl ? { expirationTtl: ttl } : undefined);
  } catch {
    // Never block a viewer over a counter.
  }
}

async function listLinks(req: Request, env: Env): Promise<Response> {
  const out: (LinkRecord & { id: string; views: number })[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.LINKS.list({ prefix: "link:", cursor });
    for (const k of page.keys) {
      if (out.length >= MAX_LIST) break;
      const id = k.name.slice(5);
      const record = await readLink(env, id);
      if (record) out.push({ id, ...record, views: Number(await env.LINKS.get("views:" + id, "json")) || 0 });
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor && out.length < MAX_LIST);
  out.sort((a, b) => b.createdAt - a.createdAt);
  return json(req, env, 200, { links: out });
}

export async function handle(req: Request, env: Env, fetchImpl: Fetch = (i, init) => fetch(i, init)): Promise<Response> {
  const url = new URL(req.url);
  const origin = req.headers.get("Origin");
  if (origin && !allowedOrigins(env).includes(origin)) return fail(req, env, 403, "This Keyhole site isn't allowed to use this server.");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req, env) });

  const parts = url.pathname.split("/").filter(Boolean);

  if (parts[0] === "admin") {
    if (!env.ADMIN_KEY || env.ADMIN_KEY.length < 24) return fail(req, env, 503, "Set an ADMIN_KEY of at least 24 characters on this server.");
    const auth = req.headers.get("Authorization") ?? "";
    const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!(await sameSecret(given, env.ADMIN_KEY))) return fail(req, env, 401, "Wrong admin key.");
    if (parts[1] === "links" && parts.length === 2) {
      if (req.method === "GET") return listLinks(req, env);
      if (req.method === "POST") return createLink(req, env, fetchImpl);
    }
    if (parts[1] === "links" && parts.length === 3 && req.method === "DELETE") {
      if (!LINK_ID.test(parts[2])) return fail(req, env, 404, "No such link.");
      await Promise.all([env.LINKS.delete("link:" + parts[2]), env.LINKS.delete("views:" + parts[2])]);
      return new Response(null, { status: 204, headers: corsHeaders(req, env) });
    }
    return fail(req, env, 404, "Not found.");
  }

  if (parts[0] === "l" && parts[1] && req.method === "GET") {
    const record = await readLink(env, parts[1]);
    // Unknown, revoked and expired links look the same to a viewer.
    if (!record) return fail(req, env, 401, "This link has expired or been revoked by its owner.");
    const rest = parts.slice(2);
    if (rest.length === 1 && rest[0] === "info") {
      await countView(env, parts[1], record);
      const { owner, repo, ref, lockRef, path, label, createdAt, expiresAt } = record;
      return json(req, env, 200, { owner, repo, ref, lockRef, path, label, createdAt, expiresAt });
    }
    const want = parseViewerRequest(record, rest, url.searchParams);
    if (!want) return fail(req, env, 404, "Not found.");
    return serveViewerSafely(req, env, fetchImpl, record, want);
  }

  if (parts.length === 0 && req.method === "GET") return json(req, env, 200, { service: "keyhole-server", ok: true });
  return fail(req, env, 404, "Not found.");
}

export default {
  fetch: (req: Request, env: Env) => handle(req, env),
};
