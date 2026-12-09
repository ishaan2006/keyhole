# Security and threat model

Keyhole makes a private repo readable by **anyone who holds the link**. That is the feature. This document is about doing it with as little extra risk as possible, and being clear about what it can't protect.

Keyhole has three kinds of link. This page covers the default **token link** first, then [server links](#server-links-optional) and [snapshot links](#snapshot-links-optional), which keep the token out of the link.

## What a token link grants

A token link (`p.`, or `e.` with a passphrase) contains a fine-grained personal access token (PAT). Keyhole guides owners to create it with:

| Setting | Value | Why |
|---|---|---|
| Repository access | Only select repositories → one repo | Limits blast radius to one repo |
| Contents | Read-only | Files, branches, tags, full git history |
| Metadata | Read-only (always on) | Repo name, description, branches list |
| Everything else | No access | Issues, PRs, wiki, Actions, secrets stay hidden |
| Expiration | 7 to 366 days | Links die on their own |

**Anyone with the link can read every branch, tag and past commit of that repo**, even though the viewer UI opens on one branch. If something must stay hidden, it can't be anywhere in the repo's history.

## What Keyhole enforces

- **Fine-grained tokens only.** Classic tokens (`ghp_…`) are rejected at link creation because they usually reach every repo the owner can access.
- **Over-broad token warning.** On creation, Keyhole asks GitHub which other private repos the token can see and warns if there are any.
- **Fragment-only transport.** The token lives after `#` in the URL. Browsers do not send the fragment in HTTP requests or in the `Referer` header, so the static host never receives it. `<meta name="referrer" content="no-referrer">` is set as well.
- **Network allowlist.** Production builds ship a Content Security Policy with `default-src 'none'`, `script-src 'self'` (no inline or eval), and `connect-src` limited to `https://api.github.com`, `https://gist.githubusercontent.com` (snapshot downloads) and the Keyhole server URLs set at build time. Even if an attacker got HTML into the page, the browser would refuse to send data elsewhere with `fetch`.
- **Sanitized rendering.** Markdown is rendered with `marked` and sanitized with DOMPurify. SVGs are shown through `<img>`, which never runs their scripts.
- **No outside requests without consent.** Every attribute that would fetch something (`src`, `srcset`, `poster`, SVG `href`) is set aside during sanitizing, before the HTML reaches the page. Repository images load through the API; images from other websites load only after the viewer clicks **Show images**, because loading them reveals the viewer's IP address to those sites. GitHub hides it with an image proxy, which a static site can't offer. The choice lasts until the tab closes.
- **Tour visualizations.** Images render as images. Self-contained HTML runs on reader request in a sandboxed iframe with scripts enabled and an opaque origin. A separate static bridge passes only the selected HTML, with referrers suppressed. Its CSP blocks network fetches and external scripts. The main application retains its own script policy.
- **No persistence.** The token is held in memory while the tab is open. Nothing is written to localStorage, cookies or any server. Going back to the Keyhole home page drops the decoded token.
- **Passphrase option.** Encrypts the token with AES-256-GCM using a key from PBKDF2-SHA256 (600,000 iterations, random 16-byte salt, random 12-byte IV). Tampering is detected by GCM.

## Server links (optional)

With a [Keyhole server](docs/SERVER.md), the credential stays on a Cloudflare Worker that the owner deploys, and a link carries only the server URL and a random 128-bit ID. The Worker forwards only six read-only GitHub endpoints for the repository named in the stored link record. A link can be limited to one branch (other refs are refused unless the compare API shows them in that branch's history) and to one folder or file (trees, diffs and history are filtered, and blobs are served only if their SHA appears inside the path in an allowed revision). It never returns the token, refuses browser requests from origins not in `ALLOWED_ORIGINS`, and treats unknown, revoked and expired IDs the same way. Admin requests need a key of at least 24 characters, compared in constant time. With a GitHub App (recommended), the Worker holds the App's private key and uses, per request, an installation token restricted to the link's one repository and to Contents: Read, which expires within an hour; the key itself only signs 10-minute JWTs sent to `api.github.com`. The site's CSP adds only the server URLs configured at build time. On a folder or file link, commits that change nothing inside the path appear without their message or author; commits that do touch it are shown in full, message included. Each link is rate-limited (per minute through Cloudflare's rate limiting binding, per hour in the Worker), so one link can't use up the token's shared GitHub quota. Without the branch and folder limits a server link exposes the whole repository it names until it's revoked. The Worker and its Cloudflare account become part of what you trust.

## Snapshot links (optional)

A snapshot link (`z.`) holds no token and needs no server. The owner's browser reads one revision with their token, zips it, encrypts it with a fresh random AES-256-GCM key, and stores the ciphertext in a **secret gist**. The link holds the gist ID and the key, both in the fragment. GitHub stores only ciphertext; the viewer downloads it anonymously and decrypts it in memory.

- **Revoke** by deleting the gist. The owner's token can be deleted as soon as the snapshot is made.
- **Secret gists are unlisted, not private.** Anyone who learns the gist ID can download the ciphertext, but can't read it without the key in the link.
- **A snapshot never updates** and has no history: it holds one revision (50 MB of files at most). It can be scoped to one folder or file, in which case only that path is packed and served.
- The CSP allows `https://gist.githubusercontent.com`, where GitHub serves large gist files. No token is ever sent there.

## What Keyhole cannot protect against

| Risk | Notes |
|---|---|
| Link forwarded or leaked | By design anyone with it gets access. Use a passphrase, short expiry, and revoke when done. Server links can be revoked one at a time. |
| Browser history and sync | The full URL, fragment included, is saved in the viewer's history and synced bookmarks. |
| Weak passphrase | An attacker with the link can try passphrases offline. Use 4+ random words. |
| Compromised Keyhole host | Whoever controls the site's JavaScript could exfiltrate tokens. Self-host from a fork you control, or pin a reviewed commit. |
| Compromised Keyhole server | Whoever controls your Worker or its Cloudflare account can read every repository its credential reaches. With a GitHub App, delete the App's private key or suspend the installation to cut it off at once. |
| Branch scoping | Not possible with PATs. Use a server link locked to a branch or folder, or a snapshot. |
| Org policies | Orgs may block or require approval for fine-grained PATs. That is the org's control, and Keyhole respects it. |
| Shared rate limit | All viewers of one link share that token's 5,000 requests/hour. ZIP download and search use one request per file (cached afterwards). Server links limit each link's share. |

## Revoking

- **Token link:** delete the token at <https://github.com/settings/personal-access-tokens>. Every link built from it fails immediately with "expired or been revoked". To revoke one audience but not another, give each audience its own token.
- **Server link:** choose **Revoke** next to it on `#/server`. Other links keep working. To stop every link at once, delete the App's private key (or the server's token) on GitHub.
- **Snapshot link:** delete the gist at <https://gist.github.com>. The page then says the snapshot was deleted by its owner.

## Reporting a vulnerability

Please open a [private security advisory](../../security/advisories/new) instead of a public issue.
