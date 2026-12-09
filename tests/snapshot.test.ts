import { describe, expect, it } from "vitest";
import type { CommitInfo, RepoInfo, RepoReader, TreeEntry } from "../src/github";
import { buildSnapshot, CHUNK_CHARS, decodeSnapshotLink, downloadSnapshot, encodeSnapshotLink, openSnapshot, sealSnapshot, SnapshotReader, uploadSnapshot } from "../src/snapshot";

const enc = new TextEncoder();
const commit: CommitInfo = { sha: "c".repeat(40), message: "first", author: "me", date: "2026-01-01T00:00:00Z" };
const repoInfo: RepoInfo = { fullName: "me/secret", description: null, private: true, defaultBranch: "main", htmlUrl: "https://github.com/me/secret" };
const tree: TreeEntry[] = [
  { path: "README.md", type: "blob", sha: "a".repeat(40), size: 5 },
  { path: "src", type: "tree", sha: "d".repeat(40) },
  { path: "src/a.ts", type: "blob", sha: "b".repeat(40), size: 9 },
  { path: "copy.md", type: "blob", sha: "a".repeat(40), size: 5 },
];
const files: Record<string, Uint8Array> = { ["a".repeat(40)]: enc.encode("hello"), ["b".repeat(40)]: enc.encode("export {}") };

const source: RepoReader = {
  owner: "me", repo: "secret", meta: {},
  getRepo: async () => repoInfo,
  listBranches: async () => ["main"],
  getTree: async () => ({ entries: tree, truncated: false }),
  getLatestCommit: async () => commit,
  getBlob: async (sha) => files[sha],
  listCommits: async () => [commit],
  getCommitDiff: async () => { throw new Error("unused"); },
};

describe("snapshot links", () => {
  it("round-trips the link and rejects bad keys", () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const payload = encodeSnapshotLink({ gist: "0123456789abcdef0123", key });
    expect(payload).toMatch(/^z\./);
    const back = decodeSnapshotLink(payload);
    expect(back.gist).toBe("0123456789abcdef0123");
    expect([...back.key]).toEqual([...key]);
    expect(() => decodeSnapshotLink("z.e30")).toThrow();
    expect(() => decodeSnapshotLink(encodeSnapshotLink({ gist: "../x", key }))).toThrow();
  });

  it("builds, seals and opens a snapshot, fetching each blob once", async () => {
    const fetched: string[] = [];
    const { manifest, blobs } = await buildSnapshot({ ...source, getBlob: async (sha) => (fetched.push(sha), files[sha]) }, "main", "For you");
    expect(fetched.sort()).toEqual(["a".repeat(40), "b".repeat(40)]);
    const { key, chunks } = await sealSnapshot(manifest, blobs);
    expect(chunks.join("")).not.toContain("hello");
    const opened = await openSnapshot(chunks, key);
    expect(opened.manifest.label).toBe("For you");
    const reader = new SnapshotReader(opened.manifest, opened.blobs);
    expect(new TextDecoder().decode(await reader.getBlob("b".repeat(40)))).toBe("export {}");
    expect((await reader.getTree("main")).entries).toHaveLength(4);
    expect((await reader.getTree(commit.sha)).entries).toHaveLength(4);
    await expect(reader.getTree("other")).rejects.toThrow(/only holds/);
    await expect(reader.getBlob("e".repeat(40))).rejects.toThrow();
    expect(reader.hasHistory).toBe(false);
  });

  it("can scope a snapshot to one folder", async () => {
    const fetched: string[] = [];
    const { manifest, blobs } = await buildSnapshot({ ...source, getBlob: async (sha) => (fetched.push(sha), files[sha]) }, "main", "Only src", () => {}, "src");
    expect(manifest.path).toBe("src");
    expect(manifest.tree.map((e) => e.path)).toEqual(["src", "src/a.ts"]);
    expect(fetched).toEqual(["b".repeat(40)]);
    const reader = new SnapshotReader(manifest, blobs);
    expect(new TextDecoder().decode(await reader.getBlob("b".repeat(40)))).toBe("export {}");
    await expect(reader.getBlob("a".repeat(40))).rejects.toThrow();
  });

  it("refuses a wrong key", async () => {
    const { manifest, blobs } = await buildSnapshot(source, "main", undefined);
    const { chunks } = await sealSnapshot(manifest, blobs);
    await expect(openSnapshot(chunks, crypto.getRandomValues(new Uint8Array(32)))).rejects.toThrow(/can't be decrypted/);
  });

  it("uploads as a secret gist and reads it back without a token, following raw URLs for truncated files", async () => {
    const big = "x".repeat(CHUNK_CHARS * 2 + 10);
    const chunks = [big.slice(0, CHUNK_CHARS), big.slice(CHUNK_CHARS, CHUNK_CHARS * 2), big.slice(CHUNK_CHARS * 2)];
    let sent: { public: boolean; files: Record<string, { content: string }> } | undefined;
    const requests: { url: string; auth: string | null }[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      requests.push({ url, auth: new Headers(init?.headers).get("Authorization") });
      if (init?.method === "POST") {
        sent = JSON.parse(init.body as string);
        return new Response(JSON.stringify({ id: "0123456789abcdef0123", html_url: "https://gist.github.com/x" }), { status: 201 });
      }
      if (url.startsWith("https://gist.githubusercontent.com/")) return new Response(chunks[1]);
      const out: Record<string, object> = {};
      Object.entries(sent!.files).forEach(([name, f], i) => {
        out[name] = i === 1 ? { filename: name, content: "partial", truncated: true, raw_url: "https://gist.githubusercontent.com/u/raw/1" } : { filename: name, content: f.content };
      });
      return new Response(JSON.stringify({ files: out }));
    }) as typeof fetch;
    const gist = await uploadSnapshot("tok", chunks, "desc", fake);
    expect(sent!.public).toBe(false);
    expect(Object.keys(sent!.files)).toEqual(["keyhole-000.txt", "keyhole-001.txt", "keyhole-002.txt"]);
    const back = await downloadSnapshot(gist.id, fake);
    expect(back.join("")).toBe(big);
    expect(requests.filter((r) => !r.url.endsWith("/gists")).every((r) => r.auth === null)).toBe(true);
  });

  it("explains a token that can't create gists and a deleted snapshot", async () => {
    const forbidden = (async () => new Response("{}", { status: 403 })) as unknown as typeof fetch;
    await expect(uploadSnapshot("tok", ["a"], "d", forbidden)).rejects.toThrow(/Gists/);
    const gone = (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;
    await expect(downloadSnapshot("0123456789abcdef0123", gone)).rejects.toThrow(/deleted/);
  });
});
