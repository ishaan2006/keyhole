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
