import { describe, expect, it } from "vitest";
import {
  b64urlDecode,
  b64urlEncode,
  decodeShare,
  encodeShare,
  isEncrypted,
  LinkError,
  parseHash,
  publicRepoHash,
  shareHash,
  tokenKind,
  tokenTemplateUrl,
  WrongPassphraseError,
  type Share,
} from "../src/link";

const share: Share = {
  owner: "ishaan2006",
  repo: "secret-thesis",
  ref: "main",
  token: "github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz",
  label: "Draft for reviewers",
  createdAt: 1_765_000_000,
  expiresAt: 1_767_600_000,
};

describe("base64url", () => {
  it("round-trips arbitrary bytes without padding or unsafe chars", () => {
    const bytes = new Uint8Array(256).map((_, i) => i);
    const s = b64urlEncode(bytes);
    expect(s).not.toMatch(/[+/=]/);
    expect(Array.from(b64urlDecode(s))).toEqual(Array.from(bytes));
  });
  it("rejects garbage", () => {
    expect(() => b64urlDecode("abc$")).toThrow(LinkError);
  });
});

describe("plain links", () => {
  it("round-trip", async () => {
    const p = await encodeShare(share);
    expect(p.startsWith("p.")).toBe(true);
    expect(isEncrypted(p)).toBe(false);
    expect(await decodeShare(p)).toEqual(share);
  });
  it("do not contain the raw token text", async () => {
    const p = await encodeShare(share);
    expect(p).not.toContain("github_pat_");
  });
  it("omit optional fields", async () => {
    const minimal: Share = { owner: "a", repo: "b", token: share.token, createdAt: 1 };
    expect(await decodeShare(await encodeShare(minimal))).toEqual(minimal);
  });
  it("give a friendly error when truncated", async () => {
    const p = await encodeShare(share);
    await expect(decodeShare(p.slice(0, 20))).rejects.toThrow(LinkError);
  });
});

describe("encrypted links", () => {
  it("round-trip with the right passphrase", async () => {
    const p = await encodeShare(share, "correct horse");
    expect(isEncrypted(p)).toBe(true);
    expect(await decodeShare(p, "correct horse")).toEqual(share);
  });
  it("reject the wrong passphrase", async () => {
    const p = await encodeShare(share, "correct horse");
    await expect(decodeShare(p, "battery staple")).rejects.toThrow(WrongPassphraseError);
  });
  it("ask for a passphrase when none is given", async () => {
    const p = await encodeShare(share, "x");
    await expect(decodeShare(p)).rejects.toThrow(/passphrase/);
  });
  it("use a fresh salt and IV each time", async () => {
    const a = await encodeShare(share, "pw");
    const b = await encodeShare(share, "pw");
    expect(a).not.toEqual(b);
  });
  it("detect tampering", async () => {
    const p = await encodeShare(share, "pw");
    const bytes = b64urlDecode(p.slice(2));
    bytes[bytes.length - 1] ^= 1;
    await expect(decodeShare("e." + b64urlEncode(bytes), "pw")).rejects.toThrow(WrongPassphraseError);
  });
});

describe("routing", () => {
  it("parses home, new and share routes", () => {
    expect(parseHash("")).toEqual({ kind: "home" });
    expect(parseHash("#/new")).toEqual({ kind: "new" });
    expect(parseHash("#/s/p.abc_-")).toEqual({ kind: "share", payload: "p.abc_-", path: "" });
    expect(parseHash("#/s/e.xyz/src/my%20file.ts")).toEqual({
      kind: "share",
      payload: "e.xyz",
      path: "src/my file.ts",
    });
  });
  it("round-trips paths through shareHash", () => {
    const h = shareHash("p.abc", "docs/a b/#weird.md");
    expect(parseHash(h)).toEqual({ kind: "share", payload: "p.abc", path: "docs/a b/#weird.md" });
  });
  it("keeps branch and file path in a deep link", () => {
    const hash = shareHash("p.abc", "src/my file.ts", "release/2.0");
    expect(parseHash(hash)).toEqual({ kind: "share", payload: "p.abc", path: "src/my file.ts", ref: "release/2.0" });
  });
  it("falls back to home for unknown routes", () => {
    expect(parseHash("#/s/notapayload")).toEqual({ kind: "home" });
  });
});

describe("tokens", () => {
  it("classifies token kinds", () => {
    expect(tokenKind(share.token)).toBe("fine-grained");
    expect(tokenKind("ghp_" + "a".repeat(36))).toBe("classic");
    expect(tokenKind("")).toBe("invalid");
    expect(tokenKind("hunter2")).toBe("other");
  });
  it("builds a read-only token template URL", () => {
    const u = new URL(tokenTemplateUrl("ishaan2006", "secret-thesis", 14));
    expect(u.pathname).toBe("/settings/personal-access-tokens/new");
    expect(u.searchParams.get("contents")).toBe("read");
    expect(u.searchParams.get("target_name")).toBe("ishaan2006");
    expect(u.searchParams.get("expires_in")).toBe("14");
    expect(u.searchParams.get("name")!.length).toBeLessThanOrEqual(40);
  });
});

describe("server links", () => {
  const id = "AbCdEfGhIjKlMnOpQrStUv";
  it("round-trips and contains no token", async () => {
    const { encodeServerShare, decodeServerShare, isServerLink, parseHash } = await import("../src/link");
    const payload = encodeServerShare({ server: "https://keyhole.me.workers.dev/", id });
    expect(isServerLink(payload)).toBe(true);
    expect(decodeServerShare(payload)).toEqual({ server: "https://keyhole.me.workers.dev", id });
    expect(payload).not.toMatch(/github_pat|ghp_/);
    expect(parseHash(`#/s/${payload}/src/a.ts`)).toMatchObject({ kind: "share", payload, path: "src/a.ts" });
  });
  it("rejects unsafe server URLs and bad IDs", async () => {
    const { encodeServerShare, decodeServerShare, normalizeServerUrl } = await import("../src/link");
    for (const bad of ["http://example.com", "javascript:alert(1)", "https://u:p@example.com", "https://example.com/?x=1", "not a url"]) {
      expect(() => normalizeServerUrl(bad)).toThrow();
    }
    expect(normalizeServerUrl("http://localhost:8787")).toBe("http://localhost:8787");
    const { b64urlEncode } = await import("../src/link");
    const enc = (o: object) => "k." + b64urlEncode(new TextEncoder().encode(JSON.stringify(o)));
    expect(() => decodeServerShare(enc({ v: 1, w: "https://x.dev", i: "short" }))).toThrow();
    expect(() => decodeServerShare(enc({ v: 2, w: "https://x.dev", i: id }))).toThrow();
    expect(() => encodeServerShare({ server: "http://evil.com", id })).toThrow();
  });
});

describe("history and commit routes", () => {
  it("parses ?history and ?commit, and builds them back", () => {
    const sha = "f".repeat(40);
    expect(parseHash("#/s/p.abc/@main/src?history")).toMatchObject({ kind: "share", path: "src", ref: "main", view: { kind: "history" } });
    expect(parseHash(`#/s/p.abc/@main?commit=${sha}`)).toMatchObject({ view: { kind: "commit", sha } });
    expect(parseHash("#/s/p.abc?commit=nothex")).not.toHaveProperty("view");
    expect(parseHash("#/s/p.abc/a%3Fb.txt")).toMatchObject({ path: "a?b.txt" });
    expect(shareHash("p.abc", "src", "main", { kind: "history" })).toBe("#/s/p.abc/@main/src?history");
    expect(parseHash(shareHash("p.abc", "", "main", { kind: "commit", sha }))).toMatchObject({ view: { kind: "commit", sha } });
    expect(parseHash("#/s/z.abc")).toMatchObject({ kind: "share", payload: "z.abc" });
    expect(parseHash("#/snapshot")).toEqual({ kind: "snapshot" });
  });
});

describe("search route", () => {
  it("round-trips a search query", () => {
    const hash = shareHash("p.abc", "src", "main", { kind: "search", q: "a&b #c?" });
    expect(parseHash(hash)).toMatchObject({ path: "src", ref: "main", view: { kind: "search", q: "a&b #c?" } });
    expect(parseHash("#/s/p.abc?search=")).not.toHaveProperty("view");
  });
});

describe("line links", () => {
  it("round-trips a line range in the hash", () => {
    const hash = shareHash("p.abc", "src/app.ts", "main", undefined, { start: 12, end: 24 });
    expect(hash).toBe("#/s/p.abc/@main/src/app.ts?L=12-24");
    expect(parseHash(hash)).toMatchObject({ path: "src/app.ts", ref: "main", lines: { start: 12, end: 24 } });
  });
  it("parses a single line and ignores bad ranges", () => {
    expect(parseHash("#/s/p.abc/src/app.ts?L=7")).toMatchObject({ lines: { start: 7, end: 7 } });
    expect(parseHash("#/s/p.abc/src/app.ts?L=nope")).not.toHaveProperty("lines");
  });
});


describe("public repo links", () => {
  it("round-trips a public repo path and line range", () => {
    const h = publicRepoHash("octocat", "hello", "src/main.ts", "main", undefined, { start: 5, end: 9 });
    expect(h).toBe("#/repo/octocat/hello/@main/src/main.ts?L=5-9");
    expect(parseHash(h)).toEqual({ kind: "repo", owner: "octocat", repo: "hello", path: "src/main.ts", ref: "main", lines: { start: 5, end: 9 }, view: undefined });
    expect(parseHash("#/repo/octocat/hello")).toEqual({ kind: "repo", owner: "octocat", repo: "hello", path: "", ref: undefined, view: undefined, lines: undefined });
  });
});
