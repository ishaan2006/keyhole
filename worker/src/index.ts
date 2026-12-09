/**
 * Keyhole server: a Cloudflare Worker that keeps the GitHub token on the
 * server. A share link carries only this server's URL and a random link ID.
 *
 *   GET    /l/<id>/info                                   link details for the viewer
 *   GET    /l/<id>/repos/<owner>/<repo>[/...]             read-only GitHub proxy (allowlisted paths)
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

/** Map a viewer request onto the one GitHub URL it may reach, or undefined if it isn't allowed. */
export function upstreamPath(record: LinkRecord, rest: string[], search: URLSearchParams): string | undefined {
  const [r, owner, repo, ...tail] = rest;
  if (r !== "repos" || !owner || !repo) return undefined;
  if (owner.toLowerCase() !== record.owner.toLowerCase() || repo.toLowerCase() !== record.repo.toLowerCase()) return undefined;
  const base = `/repos/${encodeURIComponent(record.owner)}/${encodeURIComponent(record.repo)}`;
  const key = tail.join("/");
  if (tail.length === 0) return base;
  if (key === "branches") {
    const q = new URLSearchParams();
    const perPage = Number(search.get("per_page") ?? 30);
    const page = Number(search.get("page") ?? 1);
    if (!Number.isInteger(perPage) || perPage < 1 || perPage > 100 || !Number.isInteger(page) || page < 1 || page > 100) return undefined;
    q.set("per_page", String(perPage));
    q.set("page", String(page));
    return `${base}/branches?${q}`;
  }
  const refRoute = (prefix: string[]) => {
    if (tail.length !== prefix.length + 1 || prefix.some((p, i) => tail[i] !== p)) return undefined;
    const ref = decodeSegment(tail[prefix.length]);
    if (!ref || ref.length > MAX_REF || /[\u0000-\u001f\s]/.test(ref)) return undefined;
    return encodeURIComponent(ref);
  };
  const treeRef = refRoute(["git", "trees"]);
  if (treeRef) return `${base}/git/trees/${treeRef}${search.get("recursive") === "1" ? "?recursive=1" : ""}`;
  const commitRef = refRoute(["commits"]);
  if (commitRef) return `${base}/commits/${commitRef}`;
  if (tail.length === 3 && tail[0] === "git" && tail[1] === "blobs" && SHA.test(tail[2])) return `${base}/git/blobs/${tail[2]}`;
  return undefined;
}

async function proxy(req: Request, env: Env, fetchImpl: Fetch, path: string, immutable: boolean): Promise<Response> {
  let upstream: Response;
  try {
    upstream = await fetchImpl(GITHUB + path, { headers: githubHeaders(env) });
  } catch {
    return fail(req, env, 502, "Could not reach GitHub.");
  }
  const headers: Record<string, string> = {
    "Content-Type": upstream.headers.get("Content-Type") ?? "application/json",
    "Cache-Control": upstream.ok && immutable ? "private, max-age=31536000, immutable" : "no-store",
    ...corsHeaders(req, env),
  };
  for (const h of ["x-ratelimit-remaining", "x-ratelimit-reset"]) {
    const v = upstream.headers.get(h);
    if (v !== null) headers[h] = v;
  }
  // Pass GitHub's JSON through; it never contains the token.
  return new Response(upstream.body, { status: upstream.status, headers });
}

interface CreateBody {
  owner?: unknown;
  repo?: unknown;
  ref?: unknown;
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
  const { owner, repo, ref, label, expiresInDays } = body;
  if (typeof owner !== "string" || !OWNER.test(owner)) return fail(req, env, 400, "Invalid owner.");
  if (typeof repo !== "string" || !REPO.test(repo) || repo === "." || repo === "..") return fail(req, env, 400, "Invalid repository name.");
  if (ref !== undefined && (typeof ref !== "string" || !ref || ref.length > MAX_REF || /[\u0000-\u001f\s]/.test(ref))) return fail(req, env, 400, "Invalid branch.");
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

  const createdAt = now();
  const record: LinkRecord = {
    owner,
    repo,
    createdAt,
    ...(ref ? { ref } : {}),
    ...(label ? { label: label.trim() } : {}),
    ...(expiresInDays ? { expiresAt: createdAt + expiresInDays * 86400 } : {}),
  };
  const id = newLinkId();
  await env.LINKS.put("link:" + id, JSON.stringify(record), expiresInDays ? { expirationTtl: expiresInDays * 86400 } : undefined);
  return json(req, env, 201, { id, ...record });
}

async function listLinks(req: Request, env: Env): Promise<Response> {
  const out: (LinkRecord & { id: string })[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.LINKS.list({ prefix: "link:", cursor });
    for (const k of page.keys) {
      if (out.length >= MAX_LIST) break;
      const id = k.name.slice(5);
      const record = await readLink(env, id);
      if (record) out.push({ id, ...record });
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
      await env.LINKS.delete("link:" + parts[2]);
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
      const { owner, repo, ref, label, createdAt, expiresAt } = record;
      return json(req, env, 200, { owner, repo, ref, label, createdAt, expiresAt });
    }
    const path = upstreamPath(record, rest, url.searchParams);
    if (!path) return fail(req, env, 404, "Not found.");
    return proxy(req, env, fetchImpl, path, path.includes("/git/blobs/"));
  }

  if (parts.length === 0 && req.method === "GET") return json(req, env, 200, { service: "keyhole-server", ok: true });
  return fail(req, env, 404, "Not found.");
}

export default {
  fetch: (req: Request, env: Env) => handle(req, env),
};
