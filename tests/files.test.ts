import { describe, expect, it } from "vitest";
import { findReadme, imageMime, isSafeArchivePath, languageFor, listDir, looksBinary, isSearchable, parseGitmodules, parseLfsPointer, resolveRepoLink, searchText, submoduleWebUrl } from "../src/files";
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

describe("Git LFS and submodules", () => {
  it("recognises LFS pointers", () => {
    const ptr = new TextEncoder().encode(`version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 1048576\n`);
    expect(parseLfsPointer(ptr)).toEqual({ oid: "a".repeat(64), size: 1048576 });
    expect(parseLfsPointer(new TextEncoder().encode("version https://git-lfs.github.com/spec/v1 is a URL in my notes"))).toBeUndefined();
  });
  it("reads .gitmodules and makes safe web links", () => {
    const m = parseGitmodules('[submodule "lib"]\n\tpath = vendor/lib\n\turl = git@github.com:me/lib.git\n[submodule "x"]\n  url = https://gitlab.com/a/x.git\n  path = x\n');
    expect([...m]).toEqual([["vendor/lib", "git@github.com:me/lib.git"], ["x", "https://gitlab.com/a/x.git"]]);
    expect(submoduleWebUrl("git@github.com:me/lib.git")).toBe("https://github.com/me/lib");
    expect(submoduleWebUrl("https://gitlab.com/a/x.git")).toBe("https://gitlab.com/a/x");
    expect(submoduleWebUrl("../sibling.git")).toBeUndefined();
    expect(submoduleWebUrl("javascript:alert(1)")).toBeUndefined();
    expect(submoduleWebUrl("https://user:pw@host/x")).toBeUndefined();
  });
});

describe("searchText", () => {
  it("finds matches case-insensitively with line numbers", () => {
    expect(searchText("one\nTwo three\nfour two", "two")).toEqual([
      { line: 2, text: "Two three", start: 0, end: 3 },
      { line: 3, text: "four two", start: 5, end: 8 },
    ]);
    expect(searchText("a\nb", "")).toEqual([]);
    expect(searchText("x\nx\nx", "x", 2)).toHaveLength(2);
  });
  it("cuts long lines around the match", () => {
    const line = "a".repeat(1000) + "NEEDLE" + "b".repeat(1000);
    const [m] = searchText(line, "needle");
    expect(m.text.length).toBeLessThan(310);
    expect(m.text.slice(m.start, m.end)).toBe("NEEDLE");
  });
  it("skips files that aren't worth searching", () => {
    expect(isSearchable({ path: "src/a.ts", type: "blob", sha: "x", size: 10 })).toBe(true);
    expect(isSearchable({ path: "logo.png", type: "blob", sha: "x", size: 10 })).toBe(false);
    expect(isSearchable({ path: "package-lock.json", type: "blob", sha: "x", size: 10 })).toBe(true);
    expect(isSearchable({ path: "big.txt", type: "blob", sha: "x", size: 600 * 1024 })).toBe(false);
    expect(isSearchable({ path: "src", type: "tree", sha: "x" })).toBe(false);
  });
});
