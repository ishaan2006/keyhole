/** Pure helpers for classifying and navigating repo files (unit-tested). */

import type { TreeEntry } from "./github";

export const MAX_PREVIEW_BYTES = 1024 * 1024;

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  // SVG is rendered via <img>, which never runs scripts inside it.
  svg: "image/svg+xml",
};

export function extOf(path: string): string {
  const name = path.split("/").pop() ?? "";
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

export function imageMime(path: string): string | undefined {
  const extension = extOf(path);
  return Object.hasOwn(IMAGE_TYPES, extension) ? IMAGE_TYPES[extension] : undefined;
}

export function isMarkdown(path: string): boolean {
  return ["md", "markdown", "mdown", "mkd"].includes(extOf(path));
}

export function isPdf(path: string): boolean {
  return extOf(path) === "pdf";
}

/** Same heuristic as git: a NUL byte in the first 8000 bytes means binary. */
export function looksBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8000);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

/** Map file extensions / names to highlight.js language ids. */
export function languageFor(path: string): string | undefined {
  const name = (path.split("/").pop() ?? "").toLowerCase();
  if (name === "dockerfile") return "dockerfile";
  if (name === "makefile") return "makefile";
  if (name === "cmakelists.txt") return "cmake";
  const map: Record<string, string> = {
    ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
    js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
    py: "python", pyi: "python", rb: "ruby", go: "go", rs: "rust", java: "java",
    kt: "kotlin", kts: "kotlin", swift: "swift", c: "c", h: "c", cc: "cpp", cpp: "cpp",
    cxx: "cpp", hpp: "cpp", hh: "cpp", cs: "csharp", php: "php", pl: "perl", lua: "lua",
    r: "r", sh: "bash", bash: "bash", zsh: "bash", ps1: "powershell", sql: "sql",
    html: "xml", htm: "xml", xml: "xml", svg: "xml", vue: "xml", css: "css", scss: "scss",
    less: "less", json: "json", jsonc: "json", yml: "yaml", yaml: "yaml", toml: "ini",
    ini: "ini", cfg: "ini", md: "markdown", diff: "diff", patch: "diff", graphql: "graphql",
    gql: "graphql", m: "objectivec", mm: "objectivec", scala: "scala", dart: "dart",
    ex: "elixir", exs: "elixir", hs: "haskell", tex: "latex", asm: "x86asm", s: "x86asm",
    v: "verilog", sv: "verilog", vhd: "vhdl", vhdl: "vhdl", proto: "protobuf",
  };
  return map[extOf(path)];
}

export interface DirListing {
  dirs: string[];
  files: TreeEntry[];
}

/** Immediate children of `dir` ("" = root), dirs first, both sorted. */
export function listDir(entries: TreeEntry[], dir: string): DirListing {
  const prefix = dir ? dir + "/" : "";
  const dirs = new Set<string>();
  const files: TreeEntry[] = [];
  for (const e of entries) {
    if (!e.path.startsWith(prefix)) continue;
    const rest = e.path.slice(prefix.length);
    if (!rest) continue;
    const slash = rest.indexOf("/");
    if (slash >= 0) dirs.add(rest.slice(0, slash));
    else if (e.type === "tree") dirs.add(rest);
    else files.push(e);
  }
  const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });
  return {
    dirs: [...dirs].sort(cmp),
    files: files.sort((a, b) => cmp(a.path, b.path)),
  };
}

/** Pick a README for a directory listing, GitHub-style. */
/** True for a repository path that stays inside the archive folder when extracted. */
export function isSafeArchivePath(path: string): boolean {
  return path !== "" && !path.startsWith("/") && !path.includes("\\") && !path.split("/").some((p) => p === ".." || p === "." || p === "");
}

export function findReadme(files: TreeEntry[]): TreeEntry | undefined {
  const score = (p: string) => {
    const n = (p.split("/").pop() ?? "").toLowerCase();
    if (n === "readme.md") return 0;
    if (/^readme\.(md|markdown)$/.test(n)) return 1;
    if (n === "readme" || n === "readme.txt") return 2;
    if (n.startsWith("readme.")) return 3;
    return 99;
  };
  return files.filter((f) => score(f.path) < 99).sort((a, b) => score(a.path) - score(b.path))[0];
}

/**
 * Resolve a link written inside a repo file (e.g. a README) to a repo path.
 * Returns undefined for external URLs and pure #anchors.
 */
export function resolveRepoLink(fromFile: string, href: string): string | undefined {
  if (!href || href.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) {
    return undefined;
  }
  const clean = href.split("#")[0].split("?")[0];
  let decoded: string;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    decoded = clean;
  }
  const base = decoded.startsWith("/") ? [] : fromFile.split("/").slice(0, -1);
  const parts = [...base];
  for (const seg of decoded.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

/** A Git LFS pointer: the API serves this small text file instead of the real content. */
export function parseLfsPointer(bytes: Uint8Array): { oid: string; size: number } | undefined {
  if (bytes.length > 1024) return undefined;
  const text = new TextDecoder().decode(bytes);
  if (!text.startsWith("version https://git-lfs.github.com/spec/v1\n")) return undefined;
  const oid = /^oid sha256:([0-9a-f]{64})$/m.exec(text)?.[1];
  const size = Number(/^size (\d+)$/m.exec(text)?.[1]);
  return oid && Number.isFinite(size) ? { oid, size } : undefined;
}

/** Submodule paths and URLs from a `.gitmodules` file. */
export function parseGitmodules(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let path: string | undefined;
  let url: string | undefined;
  const flush = () => {
    if (path && url) out.set(path, url);
    path = url = undefined;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^\[submodule\b/.test(line)) flush();
    const m = /^(path|url)\s*=\s*(.+)$/.exec(line);
    if (m?.[1] === "path") path = m[2].trim().replace(/^\.\//, "");
    else if (m?.[1] === "url") url = m[2].trim();
  }
  flush();
  return out;
}

/** A browsable https address for a submodule URL, or undefined for anything else (ssh, file, relative). */
export function submoduleWebUrl(url: string): string | undefined {
  const ssh = /^git@([\w.-]+):(.+?)(?:\.git)?$/.exec(url);
  const candidate = ssh ? `https://${ssh[1]}/${ssh[2]}` : url.replace(/\.git$/, "");
  try {
    const u = new URL(candidate);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : undefined;
  } catch {
    return undefined;
  }
}

export interface TextMatch {
  /** 1-based line number. */
  line: number;
  text: string;
  /** Where the match starts and ends in `text`. */
  start: number;
  end: number;
}

const MAX_LINE_CHARS = 300;

/** Case-insensitive plain-text search. Long lines are cut around the match. */
export function searchText(text: string, query: string, limit = 20): TextMatch[] {
  const q = query.toLowerCase();
  if (!q) return [];
  const out: TextMatch[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length && out.length < limit; i++) {
    const at = lines[i].toLowerCase().indexOf(q);
    if (at < 0) continue;
    let line = lines[i];
    let start = at;
    if (line.length > MAX_LINE_CHARS) {
      const from = Math.max(0, at - 100);
      line = (from ? "…" : "") + line.slice(from, from + MAX_LINE_CHARS) + (from + MAX_LINE_CHARS < lines[i].length ? "…" : "");
      start = at - from + (from ? 1 : 0);
    }
    out.push({ line: i + 1, text: line, start, end: start + q.length });
  }
  return out;
}

/** Files worth searching: no images, PDFs or very large files. */
export function isSearchable(e: TreeEntry): boolean {
  return e.type === "blob" && !imageMime(e.path) && !isPdf(e.path) && (e.size ?? 0) <= 512 * 1024
    && !/\.(zip|gz|tgz|bz2|xz|7z|jar|wasm|woff2?|ttf|otf|eot|ico|mp[34]|mov|webm|avi|bin|exe|dll|so|dylib|o|a|class|pyc|lock)$/i.test(e.path);
}
