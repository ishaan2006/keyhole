/**
 * Share-link format.
 *
 * Everything a viewer needs lives in the URL *fragment* (after `#`). Browsers
 * never send the fragment to any server, including the static host serving
 * Keyhole, and it is stripped from the Referer header.
 *
 *   https://<host>/<base>/#/s/<payload>[/<path/inside/repo>]
 *
 * payload is one of:
 *   p.<base64url(JSON)>                       plain share (link is the secret)
 *   e.<base64url(ver | salt | iv | ciphertext)> passphrase-encrypted share
 *
 *   k.<base64url(JSON {v, w, i})>             Keyhole server link: server URL + link ID, no token
 *   z.<base64url(JSON {v, g, k})>             snapshot link: secret gist ID + AES key, no token (see snapshot.ts)
 *
 * The leading letter versions the format so a future server-backed mode
 * (opaque link IDs, see docs/ARCHITECTURE.md) can add a new prefix without
 * breaking existing links.
 */

import { parseTour, type Tour } from "./tour";

export interface Share {
  tour?: Tour;
  tours?: Tour[];
  owner: string;
  repo: string;
  /** Branch/tag the viewer opens on. Not a security boundary (see SECURITY.md). */
  ref?: string;
  token: string;
  /** Optional title shown to viewers, e.g. "Thesis draft for reviewers". */
  label?: string;
  /** Unix seconds when the link was made. */
  createdAt: number;
  /** Unix seconds when the token expires, if GitHub reported it. */
  expiresAt?: number;
}

/** Compact on-the-wire shape to keep links short. */
interface WireV1 {
  tour?: Tour;
  tours?: Tour[];
  v: 1;
  o: string;
  r: string;
  b?: string;
  t: string;
  l?: string;
  c: number;
  x?: number;
}

const ENC_VERSION = 1;
export const PBKDF2_ITERATIONS = 600_000; // OWASP 2023 guidance for PBKDF2-SHA256
const SALT_LEN = 16;
const IV_LEN = 12;

// ---------- base64url ----------

export function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(s: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new LinkError("Link is malformed.");
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class LinkError extends Error {}

// ---------- (de)serialisation ----------

function parseTours(value: unknown): Tour[] {
  if (!Array.isArray(value) || !value.length) throw new LinkError("A tour menu needs at least one tour.");
  return value.map(parseTour);
}

function toWire(s: Share): WireV1 {
  const w: WireV1 = { v: 1, o: s.owner, r: s.repo, t: s.token, c: s.createdAt };
  if (s.tours) w.tours = parseTours(s.tours);
  if (s.tour) w.tour = parseTour(s.tour);
  if (s.ref) w.b = s.ref;
  if (s.label) w.l = s.label;
  if (s.expiresAt) w.x = s.expiresAt;
  return w;
}

function fromWire(raw: unknown): Share {
  const w = raw as Partial<WireV1>;
  if (!w || w.v !== 1 || typeof w.o !== "string" || typeof w.r !== "string" || typeof w.t !== "string") {
    throw new LinkError("Link is malformed or from an unsupported version.");
  }
  return {
    ...(w.tours === undefined ? {} : {tours: parseTours(w.tours)}),
    ...(w.tour === undefined ? {} : {tour: parseTour(w.tour)}),
    owner: w.o,
    repo: w.r,
    token: w.t,
    ref: w.b,
    label: w.l,
    createdAt: typeof w.c === "number" ? w.c : 0,
    expiresAt: w.x,
  };
}

const enc = new TextEncoder();
const dec = new TextDecoder();

async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Build the payload string (the part after `#/s/`). */
export async function encodeShare(share: Share, passphrase?: string): Promise<string> {
  const json = enc.encode(JSON.stringify(toWire(share)));
  if (!passphrase) return "p." + b64urlEncode(json);

  const salt = crypto.getRandomValues(new Uint8Array(SALT_LEN));
  const iv = crypto.getRandomValues(new Uint8Array(IV_LEN));
  const key = await deriveKey(passphrase, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, json));
  const out = new Uint8Array(1 + SALT_LEN + IV_LEN + ct.length);
  out[0] = ENC_VERSION;
  out.set(salt, 1);
  out.set(iv, 1 + SALT_LEN);
  out.set(ct, 1 + SALT_LEN + IV_LEN);
  return "e." + b64urlEncode(out);
}

// ---------- Keyhole server links ----------

export interface ServerShare {
  /** Origin (and optional path) of the owner's Keyhole server, without a trailing slash. */
  server: string;
  /** Random link ID issued by that server. */
  id: string;
}

const LINK_ID = /^[A-Za-z0-9_-]{22}$/;

/** Accept https URLs, plus plain http only for a server on this machine (local development). */
export function normalizeServerUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new LinkError("Enter the full server URL, starting with https://.");
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) throw new LinkError("The server URL must start with https://.");
  if (u.username || u.password || u.search || u.hash) throw new LinkError("The server URL can't contain a login, query or #.");
  return (u.origin + u.pathname).replace(/\/+$/, "");
}

export function isServerLink(payload: string): boolean {
  return payload.startsWith("k.");
}

export function encodeServerShare(s: ServerShare): string {
  return "k." + b64urlEncode(enc.encode(JSON.stringify({ v: 1, w: normalizeServerUrl(s.server), i: s.id })));
}

export function decodeServerShare(payload: string): ServerShare {
  let raw: { v?: unknown; w?: unknown; i?: unknown };
  try {
    raw = JSON.parse(dec.decode(b64urlDecode(payload.slice(2))));
  } catch {
    throw new LinkError("Link is malformed. It may have been cut off when copied.");
  }
  if (raw?.v !== 1 || typeof raw.w !== "string" || typeof raw.i !== "string" || !LINK_ID.test(raw.i)) {
    throw new LinkError("Link is malformed or from an unsupported version.");
  }
  return { server: normalizeServerUrl(raw.w), id: raw.i };
}

export function isEncrypted(payload: string): boolean {
  return payload.startsWith("e.");
}

/** Parse a payload. Encrypted payloads need the passphrase. */
export async function decodeShare(payload: string, passphrase?: string): Promise<Share> {
  if (payload.startsWith("p.")) {
    try {
      return fromWire(JSON.parse(dec.decode(b64urlDecode(payload.slice(2)))));
    } catch (e) {
      if (e instanceof LinkError) throw e;
      throw new LinkError("Link is malformed. It may have been cut off when copied.");
    }
  }
  if (payload.startsWith("e.")) {
    if (passphrase === undefined) throw new LinkError("This link needs a passphrase.");
    const bytes = b64urlDecode(payload.slice(2));
    if (bytes.length < 1 + SALT_LEN + IV_LEN + 16 || bytes[0] !== ENC_VERSION) {
      throw new LinkError("Link is malformed or from an unsupported version.");
    }
    const salt = bytes.subarray(1, 1 + SALT_LEN);
    const iv = bytes.subarray(1 + SALT_LEN, 1 + SALT_LEN + IV_LEN);
    const ct = bytes.subarray(1 + SALT_LEN + IV_LEN);
    const key = await deriveKey(passphrase, salt);
    let plain: ArrayBuffer;
    try {
      plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
    } catch {
      throw new WrongPassphraseError("Wrong passphrase.");
    }
    return fromWire(JSON.parse(dec.decode(plain)));
  }
  throw new LinkError("Link is malformed or from an unsupported version.");
}

export class WrongPassphraseError extends LinkError {}

// ---------- routing helpers ----------

export type Route =
  | { kind: "home" }
  | { kind: "new" }
  | { kind: "server" }
  | { kind: "snapshot" }
  | { kind: "share"; payload: string; path: string; ref?: string; tourNumber?: number; view?: ShareView; lines?: { start: number; end: number } }
  | { kind: "repo"; owner: string; repo: string; path: string; ref?: string; view?: ShareView; lines?: { start: number; end: number } };

/** A page inside a share other than a file or folder. */
export type ShareView = { kind: "history" } | { kind: "commit"; sha: string } | { kind: "search"; q: string };

export const MAX_SEARCH = 200;

const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function parseLines(value: string | null): { start: number; end: number } | undefined {
  if (!value) return undefined;
  const m = /^L?(\d+)(?:-L?(\d+))?$/i.exec(value);
  if (!m) return undefined;
  const a = Number(m[1]);
  const b = Number(m[2] ?? m[1]);
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 1 || b < 1) return undefined;
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

/** Parse `location.hash` into a route. */
export function parseHash(hash: string): Route {
  const h = hash.replace(/^#/, "");
  if (h === "" || h === "/") return { kind: "home" };
  if (h === "/new") return { kind: "new" };
  if (h === "/server") return { kind: "server" };
  if (h === "/snapshot") return { kind: "snapshot" };
  // Paths are percent-encoded by shareHash, so the first "?" starts the options.
  const q = h.indexOf("?");
  const params = new URLSearchParams(q < 0 ? "" : h.slice(q + 1));
  const head = q < 0 ? h : h.slice(0, q);

  const readExtras = () => {
    const commit = params.get("commit");
    const lines = parseLines(params.get("L") ?? params.get("lines"));
    let view: ShareView | undefined;
    if (commit && COMMIT_SHA.test(commit)) view = { kind: "commit", sha: commit };
    else if (params.has("history")) view = { kind: "history" };
    else if (params.get("search")?.trim()) view = { kind: "search", q: params.get("search")!.slice(0, MAX_SEARCH) };
    return { lines, view };
  };

  const m = /^\/s\/([pekz]\.[A-Za-z0-9_-]+)(?:\/(.*))?$/.exec(head);
  if (m) {
    let segments: string[];
    try {
      segments = (m[2] ?? "").split("/").filter(Boolean).map(decodeURIComponent);
    } catch {
      segments = [];
    }
    const ref = segments[0]?.startsWith("@") ? segments.shift()!.slice(1) : undefined;
    const route: Route = { kind: "share", payload: m[1], path: segments.join("/"), ref };
    const tour = params.get("tour");
    if (tour && /^[1-9]\d*$/.test(tour)) route.tourNumber = Number(tour);
    const { lines, view } = readExtras();
    if (lines) route.lines = lines;
    if (view) route.view = view;
    return route;
  }

  const p = /^\/repo\/([\w-]+)\/([\w.-]+)(?:\/(.*))?$/.exec(head);
  if (p) {
    let segments: string[];
    try {
      segments = (p[3] ?? "").split("/").filter(Boolean).map(decodeURIComponent);
    } catch {
      segments = [];
    }
    const ref = segments[0]?.startsWith("@") ? segments.shift()!.slice(1) : undefined;
    const { lines, view } = readExtras();
    return { kind: "repo", owner: p[1], repo: p[2], path: segments.join("/"), ref, lines, view };
  }
  return { kind: "home" };
}

function viewSuffix(view?: ShareView, lines?: { start: number; end: number }): string {
  const params = new URLSearchParams();
  if (lines) params.set("L", lines.start === lines.end ? String(lines.start) : `${lines.start}-${lines.end}`);
  if (view?.kind === "history") params.set("history", "");
  else if (view?.kind === "commit") params.set("commit", view.sha);
  else if (view?.kind === "search") params.set("search", view.q);
  return params.size ? `?${params.toString().replace(/=(&|$)/g, "$1")}` : "";
}

export function shareHash(payload: string, path = "", ref?: string, view?: ShareView, lines?: { start: number; end: number }): string {
  const p = path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
  const branch = ref ? `/@${encodeURIComponent(ref)}` : "";
  return `#/s/${payload}${branch}${p ? "/" + p : ""}${viewSuffix(view, lines)}`;
}

/** Link to a public repo's files (no token). */
export function publicRepoHash(owner: string, repo: string, path = "", ref?: string, view?: ShareView, lines?: { start: number; end: number }): string {
  const p = path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
  const branch = ref ? `/@${encodeURIComponent(ref)}` : "";
  return `#/repo/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${branch}${p ? "/" + p : ""}${viewSuffix(view, lines)}`;
}

/** Only fine-grained PATs are accepted: they can be scoped to one repo and read-only. */
export function tokenKind(token: string): "fine-grained" | "classic" | "other" | "invalid" {
  const t = token.trim();
  if (/^github_pat_[A-Za-z0-9_]{20,}$/.test(t)) return "fine-grained";
  if (/^gh[pousr]_[A-Za-z0-9]{20,}$/.test(t)) return "classic";
  if (t.length === 0) return "invalid";
  return "other";
}

/** Prefilled GitHub page for making a suitable token. */
export function tokenTemplateUrl(owner: string, repo: string, days = 30): string {
  const q = new URLSearchParams({
    name: `Keyhole: ${repo}`.slice(0, 40),
    description: `Read-only link sharing for ${owner}/${repo} via Keyhole. Delete this token to revoke the link.`,
    target_name: owner,
    expires_in: String(days),
    contents: "read",
  });
  return `https://github.com/settings/personal-access-tokens/new?${q}`;
}
