/**
 * Minimal read-only GitHub REST client. Runs entirely in the viewer's browser;
 * the token is only ever sent to api.github.com (also enforced by the CSP in
 * index.html).
 */

const API = "https://api.github.com";

export interface RepoInfo {
  fullName: string;
  description: string | null;
  private: boolean;
  defaultBranch: string;
  htmlUrl: string;
}

export interface TreeEntry {
  path: string;
  type: "blob" | "tree" | "commit"; // commit = submodule
  sha: string;
  size?: number;
}

export interface CommitInfo {
  sha: string;
  message: string;
  author: string;
  date: string;
}

export interface DiffFile {
  path: string;
  previousPath?: string;
  status: string;
  additions: number;
  deletions: number;
  /** Unified diff text. GitHub leaves it out for binary and very large files. */
  patch?: string;
}

export interface CommitDiff extends CommitInfo {
  /** Full commit message, including the body. */
  fullMessage: string;
  parents: string[];
  additions: number;
  deletions: number;
  files: DiffFile[];
}

/** What the viewer needs from a repository, whether it comes from GitHub, a Keyhole server or a snapshot. */
export interface RepoReader {
  readonly owner: string;
  readonly repo: string;
  readonly meta: TokenMeta;
  /** False for a snapshot, which holds one revision only. */
  readonly hasHistory?: boolean;
  getRepo(): Promise<RepoInfo>;
  listBranches(): Promise<string[]>;
  getTree(ref: string): Promise<{ entries: TreeEntry[]; truncated: boolean }>;
  getLatestCommit(ref: string): Promise<CommitInfo>;
  /** `ref` names the revision the blob was found in, so a Keyhole server can check a scoped link. */
  getBlob(sha: string, ref?: string): Promise<Uint8Array>;
  listCommits(ref: string, path?: string, page?: number): Promise<CommitInfo[]>;
  getCommitDiff(sha: string): Promise<CommitDiff>;
}

interface RawCommit {
  sha: string;
  parents?: { sha: string }[];
  commit: { message: string; author: { name: string; date: string } };
  stats?: { additions: number; deletions: number };
  files?: { filename: string; previous_filename?: string; status: string; additions: number; deletions: number; patch?: string }[];
}

function commitInfo(c: RawCommit): CommitInfo {
  return { sha: c.sha, message: c.commit.message.split("\n")[0], author: c.commit.author.name, date: c.commit.author.date };
}

export const COMMITS_PER_PAGE = 30;

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly kind: "auth" | "not-found" | "rate-limit" | "other",
  ) {
    super(message);
  }
}

export interface TokenMeta {
  /** Unix seconds, from GitHub's `github-authentication-token-expiration` header. */
  expiresAt?: number;
}

export class GitHubClient implements RepoReader {
  private blobCache = new Map<string, Promise<Uint8Array>>();
  readonly meta: TokenMeta = {};

  constructor(
    private token: string | undefined,
    readonly owner: string,
    readonly repo: string,
    private fetchImpl: typeof fetch = (...a) => fetch(...a),
    /** A Keyhole server's link endpoint, which adds the token on the server; defaults to GitHub itself. */
    private apiBase: string = API,
    private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  private get base() {
    return `${this.apiBase}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`;
  }

  private async request<T>(url: string, attempt = 0): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        headers: {
          ...(this.token === undefined ? {} : {Authorization: `Bearer ${this.token}`}),
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        referrerPolicy: "no-referrer",
        credentials: "omit",
      });
    } catch {
      throw new GitHubError("Could not reach GitHub. Check your connection.", 0, "other");
    }
    const exp = parseExpiry(res.headers.get("github-authentication-token-expiration"));
    if (exp) this.meta.expiresAt = exp;
    if (res.ok) return (await res.json()) as T;

    // A Keyhole server throttles busy links and says when to come back: wait (up to a minute, three times).
    const retryAfter = Number(res.headers.get("Retry-After"));
    if (res.status === 429 && this.apiBase !== API && retryAfter > 0 && retryAfter <= 60 && attempt < 3) {
      await this.sleep(retryAfter * 1000);
      return this.request<T>(url, attempt + 1);
    }
    if (res.status === 429 && this.apiBase !== API) {
      const mins = retryAfter > 0 ? Math.max(1, Math.ceil(retryAfter / 60)) : undefined;
      throw new GitHubError(`This link is being used heavily, so its owner's server is pausing it.${mins ? ` Try again in about ${mins} min.` : ""}`, 429, "rate-limit");
    }

    if (res.status === 401) {
      throw new GitHubError("This link has expired or been revoked by its owner.", 401, "auth");
    }
    if ((res.status === 403 || res.status === 429) && res.headers.get("x-ratelimit-remaining") === "0") {
      const reset = Number(res.headers.get("x-ratelimit-reset")) * 1000;
      const mins = reset ? Math.max(1, Math.ceil((reset - Date.now()) / 60000)) : undefined;
      throw new GitHubError(
        `This link has hit GitHub's hourly request limit.${mins ? ` Try again in about ${mins} min.` : ""}`,
        res.status,
        "rate-limit",
      );
    }
    if (res.status === 404 || res.status === 403) {
      throw new GitHubError(
        "The token in this link can't see that repository or branch. The owner may have changed its access.",
        res.status,
        "not-found",
      );
    }
    throw new GitHubError(`GitHub returned an error (${res.status}).`, res.status, "other");
  }

  async getRepo(): Promise<RepoInfo> {
    const r = await this.request<{
      full_name: string;
      description: string | null;
      private: boolean;
      default_branch: string;
      html_url: string;
    }>(this.base);
    return {
      fullName: r.full_name,
      description: r.description,
      private: r.private,
      defaultBranch: r.default_branch,
      htmlUrl: r.html_url,
    };
  }

  async listBranches(): Promise<string[]> {
    const out: string[] = [];
    for (let page = 1; page <= 10; page++) {
      const batch = await this.request<{ name: string }[]>(`${this.base}/branches?per_page=100&page=${page}`);
      out.push(...batch.map((b) => b.name));
      if (batch.length < 100) break;
    }
    return out;
  }

  async getTree(ref: string): Promise<{ entries: TreeEntry[]; truncated: boolean }> {
    const r = await this.request<{ tree: TreeEntry[]; truncated: boolean }>(
      `${this.base}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
    );
    return { entries: r.tree, truncated: r.truncated };
  }

  async getLatestCommit(ref: string): Promise<CommitInfo> {
    return commitInfo(await this.request<RawCommit>(`${this.base}/commits/${encodeURIComponent(ref)}`));
  }

  async listCommits(ref: string, path = "", page = 1): Promise<CommitInfo[]> {
    const q = new URLSearchParams({ sha: ref, per_page: String(COMMITS_PER_PAGE), page: String(page) });
    if (path) q.set("path", path);
    return (await this.request<RawCommit[]>(`${this.base}/commits?${q}`)).map(commitInfo);
  }

  async getCommitDiff(sha: string): Promise<CommitDiff> {
    const c = await this.request<RawCommit>(`${this.base}/commits/${encodeURIComponent(sha)}`);
    return {
      ...commitInfo(c),
      fullMessage: c.commit.message,
      parents: (c.parents ?? []).map((p) => p.sha),
      additions: c.stats?.additions ?? 0,
      deletions: c.stats?.deletions ?? 0,
      files: (c.files ?? []).map((f) => ({
        path: f.filename,
        previousPath: f.previous_filename,
        status: f.status,
        additions: f.additions,
        deletions: f.deletions,
        patch: f.patch,
      })),
    };
  }

  /** File bytes by blob SHA. Cached, since blobs are immutable. */
  getBlob(sha: string, ref?: string): Promise<Uint8Array> {
    let p = this.blobCache.get(sha);
    if (!p) {
      // Only a Keyhole server needs the revision; GitHub itself finds blobs by SHA alone.
      const hint = ref && this.apiBase !== API ? `?ref=${encodeURIComponent(ref)}` : "";
      p = this.request<{ content: string; encoding: string }>(`${this.base}/git/blobs/${sha}${hint}`).then((b) => {
        if (b.encoding !== "base64") throw new GitHubError("Unexpected blob encoding.", 0, "other");
        const bin = atob(b.content.replace(/\n/g, ""));
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      });
      p.catch(() => this.blobCache.delete(sha));
      this.blobCache.set(sha, p);
    }
    return p;
  }

  /**
   * Best-effort check for over-broad tokens: lists other *private* repos this
   * token can see. Returns undefined if GitHub won't say.
   */
  async otherVisibleRepos(): Promise<string[] | undefined> {
    try {
      const repos = await this.request<{ full_name: string; private: boolean }[]>(
        `${API}/user/repos?per_page=20&visibility=private`,
      );
      const self = `${this.owner}/${this.repo}`.toLowerCase();
      return repos.filter((r) => r.private && r.full_name.toLowerCase() !== self).map((r) => r.full_name);
    } catch {
      return undefined;
    }
  }
}

/** GitHub sends e.g. "2026-01-07 00:00:00 UTC" or "2026-01-07 00:00:00 -0700". */
export function parseExpiry(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s*(UTC|Z|[+-]\d{2}:?\d{2})?$/.exec(raw.trim());
  if (!m) return undefined;
  let tz = m[3] ?? "Z";
  if (tz === "UTC") tz = "Z";
  else if (/^[+-]\d{4}$/.test(tz)) tz = tz.slice(0, 3) + ":" + tz.slice(3);
  const t = Date.parse(`${m[1]}T${m[2]}${tz}`);
  return Number.isNaN(t) ? undefined : Math.floor(t / 1000);
}
