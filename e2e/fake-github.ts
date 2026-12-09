/**
 * A small fake GitHub for the browser tests: one private repository with a README, docs,
 * source, an image, a Git LFS pointer and a submodule, two commits and two branches.
 * Nothing in the browser tests touches the real network.
 */
const enc = new TextEncoder();

export const OWNER = "me";
export const REPO = "secret";
const hex = (n: number) => n.toString(16).padStart(40, "0");
export const HEAD = "c".repeat(40);
export const PARENT = "b".repeat(40);

// 1×1 transparent PNG
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

const FILES: Record<string, string | Uint8Array> = {
  "README.md": [
    "# Secret project",
    "",
    "![build](https://img.shields.io/badge/build-passing-green)",
    "![logo](docs/logo.png)",
    "",
    "> [!NOTE]",
    "> Private for now.",
    "",
    "See the [guide](docs/guide.md).",
    "",
  ].join("\n"),
  "docs/guide.md": "# Guide\n\nhello from the guide\n",
  "docs/logo.png": PNG,
  "src/app.ts": "export function hello(name: string) {\n  return `hello ${name}`;\n}\n\nexport const veryLongLine = \"" + "x".repeat(400) + "\";\n",
  "assets/demo.mp4": `version https://git-lfs.github.com/spec/v1\noid sha256:${"d".repeat(64)}\nsize 52428800\n`,
  ".gitmodules": '[submodule "lib"]\n\tpath = vendor/lib\n\turl = https://github.com/someone/lib.git\n',
};

const blobs = new Map<string, Uint8Array>();
const tree: { path: string; type: string; sha: string; size?: number }[] = [];
Object.entries(FILES).forEach(([path, content], i) => {
  const bytes = typeof content === "string" ? enc.encode(content) : content;
  const sha = hex(i + 1);
  blobs.set(sha, bytes);
  tree.push({ path, type: "blob", sha, size: bytes.length });
});
for (const dir of ["assets", "docs", "src", "vendor"]) tree.push({ path: dir, type: "tree", sha: hex(100 + dir.length) });
tree.push({ path: "vendor/lib", type: "commit", sha: "e".repeat(40) });
tree.sort((a, b) => a.path.localeCompare(b.path));

export const blobShaOf = (path: string) => tree.find((e) => e.path === path)!.sha;

const author = { name: "Owner", email: "owner@example.com", date: "2026-11-30T12:00:00Z" };
const commits: Record<string, unknown> = {
  [HEAD]: {
    sha: HEAD,
    parents: [{ sha: PARENT }],
    commit: { message: "Say hello by name\n\nThe guide explains why.", author },
    stats: { additions: 2, deletions: 1, total: 3 },
    files: [
      { filename: "src/app.ts", status: "modified", additions: 1, deletions: 1, patch: "@@ -1,3 +1,3 @@\n export function hello(name: string) {\n-  return \"hello\";\n+  return `hello ${name}`;\n }" },
      { filename: "docs/guide.md", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+hello from the guide" },
    ],
  },
  [PARENT]: {
    sha: PARENT,
    parents: [],
    commit: { message: "First commit", author },
    stats: { additions: 3, deletions: 0, total: 3 },
    files: [{ filename: "src/app.ts", status: "added", additions: 3, deletions: 0, patch: "@@ -0,0 +1,3 @@\n+export function hello(name: string) {\n+  return \"hello\";\n+}" }],
  },
};

const json = (body: unknown, status = 200) => ({ status, body: JSON.stringify(body) });

function b64(bytes: Uint8Array) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/** Answer one GitHub REST request. */
export function github(url: string): { status: number; body: string } {
  const u = new URL(url);
  const base = `/repos/${OWNER}/${REPO}`;
  if (u.pathname === "/user/repos") return json([]);
  if (!u.pathname.startsWith(base)) return json({ message: "Not Found" }, 404);
  const p = decodeURIComponent(u.pathname.slice(base.length));
  const ref = (r: string) => r === "main" || r === "feature" || r === HEAD;
  if (p === "") return json({ full_name: `${OWNER}/${REPO}`, description: "A private test repository", private: true, default_branch: "main", html_url: `https://github.com/${OWNER}/${REPO}` });
  if (p === "/branches") return json([{ name: "main" }, { name: "feature" }]);
  if (p.startsWith("/git/trees/")) return ref(p.slice(11)) || p.slice(11) === PARENT ? json({ sha: "t", truncated: false, tree }) : json({ message: "Not Found" }, 404);
  if (p === "/commits") {
    const path = u.searchParams.get("path");
    const list = [HEAD, PARENT].filter((sha) => !path || (commits[sha] as { files: { filename: string }[] }).files.some((f) => f.filename === path || f.filename.startsWith(path + "/")));
    return json(list.map((sha) => commits[sha]));
  }
  if (p.startsWith("/commits/")) {
    const r = p.slice(9);
    const c = commits[ref(r) ? HEAD : r];
    return c ? json(c) : json({ message: "Not Found" }, 404);
  }
  if (p.startsWith("/git/blobs/")) {
    const bytes = blobs.get(p.slice(11));
    return bytes ? json({ sha: p.slice(11), encoding: "base64", content: b64(bytes) }) : json({ message: "Not Found" }, 404);
  }
  if (p.startsWith("/compare/")) return json({ status: "ahead" });
  return json({ message: "Not Found" }, 404);
}

/** A Response for code that calls `fetch` (the Worker). */
export function githubFetch(url: string): Promise<Response> {
  const r = github(url);
  return Promise.resolve(new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json" } }));
}

export const fixtureTree = tree;
export const fixtureBlobs = blobs;
export const fixtureHead = commits[HEAD] as { sha: string; commit: { message: string } };
