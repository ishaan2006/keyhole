import { describe, expect, it } from "vitest";
import { findReadme, imageMime, isSafeArchivePath, languageFor, listDir, looksBinary, resolveRepoLink } from "../src/files";
import { parseExpiry } from "../src/github";
import type { TreeEntry } from "../src/github";

const blob = (path: string): TreeEntry => ({ path, type: "blob", sha: path });
const tree = (path: string): TreeEntry => ({ path, type: "tree", sha: path });

const entries: TreeEntry[] = [
  tree("src"),
  blob("src/main.ts"),
  tree("src/util"),
  blob("src/util/a.ts"),
  blob("README.md"),
  blob("package.json"),
  tree("docs"),
  blob("docs/b.md"),
  tree("empty"),
];

describe("listDir", () => {
  it("lists the root with dirs first", () => {
    const l = listDir(entries, "");
    expect(l.dirs).toEqual(["docs", "empty", "src"]);
    expect(l.files.map((f) => f.path)).toEqual(["package.json", "README.md"]);
  });
  it("lists a nested dir", () => {
    const l = listDir(entries, "src");
    expect(l.dirs).toEqual(["util"]);
    expect(l.files.map((f) => f.path)).toEqual(["src/main.ts"]);
  });
});

describe("findReadme", () => {
  it("prefers README.md", () => {
    expect(findReadme([blob("readme.txt"), blob("README.md")])?.path).toBe("README.md");
    expect(findReadme([blob("main.c")])).toBeUndefined();
  });
});

describe("resolveRepoLink", () => {
  it("resolves relative, parent and root-relative links", () => {
    expect(resolveRepoLink("docs/guide.md", "img/a.png")).toBe("docs/img/a.png");
    expect(resolveRepoLink("docs/guide.md", "../src/main.ts#L3")).toBe("src/main.ts");
    expect(resolveRepoLink("docs/guide.md", "/LICENSE")).toBe("LICENSE");
    expect(resolveRepoLink("README.md", "./my%20file.md")).toBe("my file.md");
  });
  it("ignores external links and anchors", () => {
    expect(resolveRepoLink("README.md", "https://x.com")).toBeUndefined();
    expect(resolveRepoLink("README.md", "mailto:a@b.c")).toBeUndefined();
    expect(resolveRepoLink("README.md", "#install")).toBeUndefined();
    expect(resolveRepoLink("README.md", "//cdn.x/y.js")).toBeUndefined();
  });
});

describe("classification", () => {
  it("detects binary content", () => {
    expect(looksBinary(new Uint8Array([104, 105]))).toBe(false);
    expect(looksBinary(new Uint8Array([104, 0, 105]))).toBe(true);
  });
  it("maps languages and images", () => {
    expect(languageFor("a/b/main.ts")).toBe("typescript");
    expect(languageFor("Dockerfile")).toBe("dockerfile");
    expect(languageFor("x.unknown")).toBeUndefined();
    expect(imageMime("logo.PNG")).toBe("image/png");
  });
});

describe("parseExpiry", () => {
  it("parses GitHub's header formats", () => {
    expect(parseExpiry("2026-01-07 00:00:00 UTC")).toBe(Date.UTC(2026, 0, 7) / 1000);
    expect(parseExpiry("2026-01-07 00:00:00 -0700")).toBe(Date.UTC(2026, 0, 7, 7) / 1000);
    expect(parseExpiry(null)).toBeUndefined();
    expect(parseExpiry("garbage")).toBeUndefined();
  });
});

describe("isSafeArchivePath", () => {
  it("accepts ordinary nested paths", () => {
    for (const p of ["a.txt", "src/ui/viewer.ts", ".github/workflows/x.yml", "dir/..hidden", "a/b.c/d"]) expect(isSafeArchivePath(p)).toBe(true);
  });
  it("rejects paths that could escape the folder", () => {
    for (const p of ["", "../evil", "a/../../b", "a/..", "/etc/passwd", "a//b", "./a", "a/./b", "a\\..\\b"]) expect(isSafeArchivePath(p)).toBe(false);
  });
});
