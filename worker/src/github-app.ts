/**
 * GitHub App authentication for the Keyhole server, without dependencies.
 *
 * Instead of one long-lived personal token, the Worker holds the App's private key and, per
 * repository, asks GitHub for an installation token that:
 *   - expires after one hour,
 *   - can read only that one repository, and
 *   - has only Contents: read (plus Metadata: read, which GitHub always includes).
 *
 * The private key never leaves the Worker. It signs a short JWT (10 minutes at most) that is
 * sent only to api.github.com to mint those tokens.
 */

const GITHUB = "https://api.github.com";
type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export class AppAuthError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

// ---------- key handling ----------

function pemBody(pem: string, label: string): Uint8Array<ArrayBuffer> | undefined {
  const m = new RegExp(`-----BEGIN ${label}-----([\\s\\S]+?)-----END ${label}-----`).exec(pem);
  if (!m) return undefined;
  const bin = atob(m[1].replace(/\s+/g, ""));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function derLength(n: number): number[] {
  if (n < 0x80) return [n];
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return [0x80 | bytes.length, ...bytes];
}

/** GitHub hands out PKCS#1 keys ("BEGIN RSA PRIVATE KEY"); WebCrypto wants PKCS#8. Wrap one in the other. */
export function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array<ArrayBuffer> {
  const version = [0x02, 0x01, 0x00];
  const rsaAlgorithm = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const octet = [0x04, ...derLength(pkcs1.length)];
  const inner = version.length + rsaAlgorithm.length + octet.length + pkcs1.length;
  const out = new Uint8Array([0x30, ...derLength(inner), ...version, ...rsaAlgorithm, ...octet, ...pkcs1]);
  return out;
}

let keyCache: { pem: string; key: Promise<CryptoKey> } | undefined;

/** Accepts the .pem file GitHub downloads (PKCS#1) or a PKCS#8 key. Literal "\n" sequences are allowed too. */
export function importAppKey(pem: string): Promise<CryptoKey> {
  const text = pem.replace(/\\n/g, "\n");
  if (keyCache?.pem === text) return keyCache.key;
  const pkcs8 = pemBody(text, "PRIVATE KEY");
  const pkcs1 = pkcs8 ? undefined : pemBody(text, "RSA PRIVATE KEY");
  if (!pkcs8 && !pkcs1) throw new AppAuthError("GITHUB_APP_PRIVATE_KEY isn't a PEM private key. Paste the whole .pem file GitHub gave you.", 503);
  const der = pkcs8 ?? pkcs1ToPkcs8(pkcs1!);
  const key = crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  key.catch(() => (keyCache = undefined));
  keyCache = { pem: text, key };
  return key;
}

// ---------- JWT ----------

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlJson = (value: unknown) => b64url(new TextEncoder().encode(JSON.stringify(value)));

/** A JWT that identifies the App for up to 10 minutes. `iat` is backdated a minute for clock drift, as GitHub recommends. */
export async function appJwt(appId: string, key: CryptoKey, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  const unsigned = `${b64urlJson({ alg: "RS256", typ: "JWT" })}.${b64urlJson({ iat: nowSeconds - 60, exp: nowSeconds + 540, iss: appId })}`;
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)));
  return `${unsigned}.${b64url(signature)}`;
}

// ---------- installation tokens ----------

const tokens = new Map<string, Promise<{ token: string; until: number }>>();
const REFRESH_EARLY_MS = 5 * 60 * 1000;

/** For tests. */
export function clearAppTokens(): void {
  tokens.clear();
  keyCache = undefined;
}

function headers(auth: string): Record<string, string> {
  return { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "keyhole-server", Authorization: `Bearer ${auth}` };
}

async function mint(appId: string, pem: string, owner: string, repo: string, fetchImpl: Fetch): Promise<{ token: string; until: number }> {
  const jwt = await appJwt(appId, await importAppKey(pem));
  const where = `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  let res = await fetchImpl(`${GITHUB}/repos/${where}/installation`, { headers: headers(jwt) });
  if (res.status === 401) throw new AppAuthError("GitHub rejected the App's credentials. Check GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY.", 503);
  if (res.status === 404) throw new AppAuthError(`The Keyhole GitHub App isn't installed on ${owner}/${repo}. Install it on that repository first.`, 404);
  if (!res.ok) throw new AppAuthError(`GitHub returned ${res.status} while finding the App's installation.`, 502);
  const { id } = (await res.json()) as { id: number };

  res = await fetchImpl(`${GITHUB}/app/installations/${id}/access_tokens`, {
    method: "POST",
    headers: { ...headers(jwt), "Content-Type": "application/json" },
    // Narrow the token to this one repository and to reading it, whatever else the App may do.
    body: JSON.stringify({ repositories: [repo], permissions: { contents: "read", metadata: "read" } }),
  });
  if (res.status === 422 || res.status === 403) {
    throw new AppAuthError("The GitHub App needs the repository permission Contents: Read-only, and access to this repository.", 403);
  }
  if (!res.ok) throw new AppAuthError(`GitHub returned ${res.status} while creating an access token.`, 502);
  const body = (await res.json()) as { token: string; expires_at: string };
  return { token: body.token, until: Date.parse(body.expires_at) || Date.now() + 3_600_000 };
}

/** A read-only token for one repository, reused until five minutes before it expires. */
export async function installationToken(appId: string, pem: string, owner: string, repo: string, fetchImpl: Fetch, nowMs = Date.now()): Promise<string> {
  const key = `${owner}/${repo}`.toLowerCase();
  let pending = tokens.get(key);
  if (pending) {
    const cached = await pending.catch(() => undefined);
    if (!cached || cached.until - REFRESH_EARLY_MS <= nowMs) pending = undefined;
  }
  if (!pending) {
    if (tokens.size >= 500) tokens.clear();
    pending = mint(appId, pem, owner, repo, fetchImpl);
    tokens.set(key, pending);
    pending.catch(() => tokens.delete(key));
  }
  return (await pending).token;
}
