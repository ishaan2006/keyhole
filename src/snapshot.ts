/**
 * Encrypted snapshot links (`z.`): a copy of one revision, encrypted in the owner's browser and
 * stored as a secret GitHub Gist. The link holds the gist's ID and the decryption key, in the
 * URL fragment, which browsers never send to a server. GitHub stores only ciphertext, and the
 * viewer needs no token and no Keyhole server.
 *
 * Wire format: AES-256-GCM over a ZIP holding `manifest.json` and one entry per blob, named by
 * its SHA. The ciphertext (IV first) is base64-encoded and split across gist files
 * `keyhole-000.txt`, `keyhole-001.txt`, ... because the Gist API returns at most 1 MB of each file.
 */
import { unzipSync, zipSync } from "fflate";
import { GitHubError, type CommitDiff, type CommitInfo, type RepoInfo, type RepoReader, type TokenMeta, type TreeEntry } from "./github";
import { b64urlDecode, b64urlEncode, LinkError } from "./link";

const API = "https://api.github.com";
const enc = new TextEncoder();
const dec = new TextDecoder();
const IV_LEN = 12;
/** Base64 characters per gist file, well under the API's 1 MB per-file limit. */
export const CHUNK_CHARS = 600_000;
/** The Gist API lists at most 300 files per gist. */
const MAX_CHUNKS = 300;
/** Repository bytes a snapshot may hold before compression. Larger repos should use a server link. */
export const MAX_SNAPSHOT_BYTES = 50 * 1024 * 1024;
const FILE_PREFIX = "keyhole-";
const GIST_ID = /^[0-9a-f]{20,40}$/;

export interface SnapshotManifest {
  v: 1;
  owner: string;
  repo: string;
  label?: string;
  createdAt: number;
  ref: string;
  /** Optional folder/file scope, like a server link's path. */
  path?: string;
  repoInfo: RepoInfo;
  commit: CommitInfo;
  tree: TreeEntry[];
  truncated: boolean;
}

export interface SnapshotLink {
  gist: string;
  key: Uint8Array<ArrayBuffer>;
}

export function isSnapshotLink(payload: string): boolean {
  return payload.startsWith("z.");
}

export function encodeSnapshotLink(link: SnapshotLink): string {
  return "z." + b64urlEncode(enc.encode(JSON.stringify({ v: 1, g: link.gist, k: b64urlEncode(link.key) })));
}

export function decodeSnapshotLink(payload: string): SnapshotLink {
  let raw: { v?: unknown; g?: unknown; k?: unknown };
  try {
    raw = JSON.parse(dec.decode(b64urlDecode(payload.slice(2))));
  } catch {
    throw new LinkError("Link is malformed. It may have been cut off when copied.");
  }
  if (raw?.v !== 1 || typeof raw.g !== "string" || !GIST_ID.test(raw.g) || typeof raw.k !== "string") {
    throw new LinkError("Link is malformed or from an unsupported version.");
  }
  const key = b64urlDecode(raw.k);
  if (key.length !== 32) throw new LinkError("Link is malformed.");
  return { gist: raw.g, key };
}

// ---------- packing ----------

export async function sealSnapshot(manifest: SnapshotManifest, blobs: Map<string, Uint8Array>): Promise<{ key: Uint8Array<ArrayBuffer>; chunks: string[] }> {
  const files: Record<string, Uint8Array> = { "manifest.json": enc.encode(JSON.stringify(manifest)) };
  for (const [sha, bytes] of blobs) files[`b/${sha}`] = bytes;
  const zip = zipSync(files, { level: 6 });
  const key = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(IV_LEN));
  const cryptoKey = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cryptoKey, zip));
  const sealed = new Uint8Array(IV_LEN + ct.length);
  sealed.set(iv);
  sealed.set(ct, IV_LEN);
  const text = b64urlEncode(sealed);
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += CHUNK_CHARS) chunks.push(text.slice(i, i + CHUNK_CHARS));
  if (chunks.length > MAX_CHUNKS) throw new LinkError("This repository is too large for a snapshot link. Use a Keyhole server link instead.");
  return { key, chunks };
}

export async function openSnapshot(chunks: string[], key: Uint8Array<ArrayBuffer>): Promise<{ manifest: SnapshotManifest; blobs: Map<string, Uint8Array> }> {
  const sealed = b64urlDecode(chunks.join(""));
  if (sealed.length <= IV_LEN) throw new LinkError("This snapshot is empty or damaged.");
  const cryptoKey = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]);
  let zip: Uint8Array;
  try {
    zip = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.slice(0, IV_LEN) }, cryptoKey, sealed.slice(IV_LEN)));
  } catch {
    throw new LinkError("This snapshot can't be decrypted. The link may be incomplete, or the snapshot was replaced.");
  }
  const files = unzipSync(zip);
  const manifest = JSON.parse(dec.decode(files["manifest.json"])) as SnapshotManifest;
  if (manifest?.v !== 1 || !Array.isArray(manifest.tree)) throw new LinkError("This snapshot is from an unsupported version.");
  const blobs = new Map<string, Uint8Array>();
  for (const [name, bytes] of Object.entries(files)) if (name.startsWith("b/")) blobs.set(name.slice(2), bytes);
  return { manifest, blobs };
}

// ---------- Gist storage ----------

type Fetch = typeof fetch;
const ghHeaders = (token: string): Record<string, string> => ({
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  Authorization: `Bearer ${token}`,
});

function chunkName(i: number) {
  return `${FILE_PREFIX}${String(i).padStart(3, "0")}.txt`;
}

/** Create a secret gist holding the chunks. Returns its ID and web address. */
export async function uploadSnapshot(token: string, chunks: string[], description: string, fetchImpl: Fetch = fetch): Promise<{ id: string; url: string }> {
  const files: Record<string, { content: string }> = {};
  chunks.forEach((c, i) => (files[chunkName(i)] = { content: c }));
  const res = await fetchImpl(`${API}/gists`, {
    method: "POST",
    headers: { ...ghHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify({ description, public: false, files }),
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  if (res.status === 401) throw new GitHubError("GitHub didn't accept this token.", 401, "auth");
  if (res.status === 403 || res.status === 404) {
    throw new GitHubError("This token can't create gists. Give it the account permission Gists: Read and write, or paste a second token that has it.", res.status, "auth");
  }
  if (!res.ok) throw new GitHubError(`GitHub couldn't save the snapshot (${res.status}).`, res.status, "other");
  const gist = (await res.json()) as { id: string; html_url: string };
  return { id: gist.id, url: gist.html_url };
}

/** Read a snapshot's chunks. Secret gists are readable by anyone with the ID, so no token is needed. */
export async function downloadSnapshot(gist: string, fetchImpl: Fetch = fetch): Promise<string[]> {
  if (!GIST_ID.test(gist)) throw new LinkError("Link is malformed.");
  let res: Response;
  try {
    // Only CORS-safelisted headers, so the browser skips the preflight request.
    res = await fetchImpl(`${API}/gists/${gist}`, { headers: { Accept: "application/vnd.github+json" }, credentials: "omit", referrerPolicy: "no-referrer" });
  } catch {
    throw new LinkError("Could not reach GitHub. Check your connection.");
  }
  if (res.status === 404) throw new LinkError("This snapshot has been deleted by its owner.");
  if ((res.status === 403 || res.status === 429) && res.headers.get("x-ratelimit-remaining") === "0") {
    throw new LinkError("GitHub's limit for anonymous requests was reached. Try again in an hour.");
  }
  if (!res.ok) throw new LinkError(`GitHub returned an error (${res.status}).`);
  const data = (await res.json()) as { files?: Record<string, { filename: string; content?: string; truncated?: boolean; raw_url?: string }> };
  const parts = Object.values(data.files ?? {})
    .filter((f) => /^keyhole-\d{3}\.txt$/.test(f.filename))
    .sort((a, b) => a.filename.localeCompare(b.filename));
  if (!parts.length || parts.some((f, i) => f.filename !== chunkName(i))) throw new LinkError("This snapshot is incomplete.");
  return Promise.all(parts.map(async (f) => {
    if (!f.truncated && f.content !== undefined) return f.content;
    // Large gists come back partly truncated; the full text is at raw_url on GitHub's gist host.
    const raw = new URL(f.raw_url ?? "");
    if (raw.origin !== "https://gist.githubusercontent.com") throw new LinkError("This snapshot is incomplete.");
    const r = await fetchImpl(raw.href, { credentials: "omit", referrerPolicy: "no-referrer" });
    if (!r.ok) throw new LinkError(`GitHub returned an error (${r.status}).`);
    return r.text();
  }));
}

// ---------- building from a repository ----------

function cleanPath(path: string | undefined): string | undefined {
  const p = (path ?? "").replace(/^\/+|\/+$/g, "").replace(/\/+/g, "/");
  if (!p) return undefined;
  if (p.split("/").some((seg) => seg === "." || seg === "..")) throw new LinkError("Folder/file path can't contain . or .. segments.");
  return p;
}

function within(path: string, scope: string): boolean {
  return path === scope || path.startsWith(scope + "/");
}

function scopeTree(entries: TreeEntry[], scope: string): TreeEntry[] {
  const out: TreeEntry[] = [];
  const seen = new Set<string>();
  const keepDir = (path: string) => {
    if (seen.has(path)) return;
    seen.add(path);
    out.push({ path, type: "tree", sha: "" });
  };
  const keepAncestors = (path: string) => {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) keepDir(parts.slice(0, i).join("/"));
  };
  for (const e of entries) {
    if (e.path === scope) {
      keepAncestors(scope);
      out.push(e);
      if (e.type === "tree") for (const child of entries) if (child.path.startsWith(scope + "/")) out.push(child);
      return out;
    }
    if (!within(e.path, scope)) continue;
    keepAncestors(e.path);
    out.push(e);
  }
  return out;
}

/** Read one revision through `source` (the owner's token) and pack it. */
export async function buildSnapshot(
  source: RepoReader,
  ref: string,
  label: string | undefined,
  progress: (done: number, total: number) => void = () => {},
  path?: string,
): Promise<{ manifest: SnapshotManifest; blobs: Map<string, Uint8Array> }> {
  const scope = cleanPath(path);
  const [repoInfo, commit] = await Promise.all([source.getRepo(), source.getLatestCommit(ref)]);
  const { entries, truncated } = await source.getTree(commit.sha);
  const scoped = scope ? scopeTree(entries, scope) : entries;
  if (scope && !scoped.some((e) => e.path === scope || within(e.path, scope))) {
    throw new LinkError(`${scope} isn't in this revision.`);
  }
  const wanted = [...new Map(scoped.filter((e) => e.type === "blob").map((e) => [e.sha, e])).values()];
  const total = wanted.reduce((n, e) => n + (e.size ?? 0), 0);
  if (total > MAX_SNAPSHOT_BYTES) {
    throw new LinkError(`This ${scope ? "folder" : "revision"} holds ${Math.round(total / 1048576)} MB of files, over the ${MAX_SNAPSHOT_BYTES / 1048576} MB snapshot limit. Use a Keyhole server link instead.`);
  }
  const blobs = new Map<string, Uint8Array>();
  let done = 0;
  progress(0, wanted.length);
  const queue = [...wanted];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let e = queue.shift(); e; e = queue.shift()) {
      blobs.set(e.sha, await source.getBlob(e.sha, commit.sha));
      progress(++done, wanted.length);
    }
  }));
  const manifest: SnapshotManifest = {
    v: 1,
    owner: source.owner,
    repo: source.repo,
    ...(label ? { label } : {}),
    createdAt: Math.floor(Date.now() / 1000),
    ref,
    ...(scope ? { path: scope } : {}),
    repoInfo,
    commit,
    tree: scoped,
    truncated: scope ? false : truncated,
  };
  return { manifest, blobs };
}

// ---------- reading ----------

/** Serves one frozen revision from memory, with the same interface the viewer uses for GitHub. */
export class SnapshotReader implements RepoReader {
  readonly meta: TokenMeta = {};
  readonly hasHistory = false;
  readonly owner: string;
  readonly repo: string;

  constructor(readonly manifest: SnapshotManifest, private blobs: Map<string, Uint8Array>) {
    this.owner = manifest.owner;
    this.repo = manifest.repo;
  }

  private check(ref: string) {
    if (ref !== this.manifest.ref && ref !== this.manifest.commit.sha) {
      throw new GitHubError(`This snapshot only holds ${this.manifest.ref} at ${this.manifest.commit.sha.slice(0, 7)}.`, 404, "not-found");
    }
  }

  private allowedSha(sha: string): boolean {
    const scope = this.manifest.path;
    return this.manifest.tree.some((e) => e.type === "blob" && e.sha === sha && (!scope || e.path === scope || e.path.startsWith(scope + "/")));
  }

  async getRepo() {
    return this.manifest.repoInfo;
  }
  async listBranches() {
    return [this.manifest.ref];
  }
  async getTree(ref: string) {
    this.check(ref);
    return { entries: this.manifest.tree, truncated: this.manifest.truncated };
  }
  async getLatestCommit(ref: string) {
    this.check(ref);
    return this.manifest.commit;
  }
  async getBlob(sha: string) {
    if (!this.allowedSha(sha)) throw new GitHubError("That file isn't in this snapshot.", 404, "not-found");
    const b = this.blobs.get(sha);
    if (!b) throw new GitHubError("That file isn't in this snapshot.", 404, "not-found");
    return b;
  }
  async listCommits(): Promise<CommitInfo[]> {
    return [this.manifest.commit];
  }
  async getCommitDiff(): Promise<CommitDiff> {
    throw new GitHubError("Snapshots hold one revision, so they have no history or diffs.", 404, "not-found");
  }
}
