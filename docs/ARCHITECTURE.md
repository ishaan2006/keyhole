# Architecture

## Why static-first

The goal is "free and open source, forever". A static site on GitHub Pages costs nothing, has no servers to patch, no database to breach, and nobody operating it ever holds a user's token. The trade-off is that Keyhole can only enforce what a GitHub token enforces.

| | Token link (default) | Snapshot link | Server link ([SERVER.md](SERVER.md)) |
|---|---|---|---|
| Hosting | GitHub Pages, free | GitHub Pages + a secret gist | Pages + Cloudflare Worker free tier + KV |
| Who holds credentials | The link itself | Nobody: the link holds a decryption key | The Worker (a GitHub App key, or a token) |
| Restrict to a branch or folder | No | One revision only | Yes, checked server-side |
| Per-link revoke | Per token | Per gist | Per link ID |
| View counts | No | No | Yes |
| Trust required | Only the static JS | Only the static JS | The static JS and the Worker's operator |
| Ops burden | None | None | Secrets, deploys, rate limits |

The link format is versioned by prefix, and one router reads them all: `p.` (plain token), `e.` (passphrase-encrypted token), `k.` (server URL and link ID) and `z.` (gist ID and key). A new mode gets a new prefix, so old links keep working.

## Code map

```
src/
  main.ts        hash router
  link.ts        link format, passphrase crypto, routing helpers   (unit-tested)
  files.ts       file classification, dir listing, link resolution, LFS and submodules, search (unit-tested)
  github.ts      read-only REST client and the RepoReader interface the viewer uses (unit-tested)
  snapshot.ts    z. snapshot links: build, encrypt, gist storage, in-memory reader (unit-tested)
  tour.ts        tour manifest parsing and validation (unit-tested)
  dom.ts         tiny hyperscript helper (text nodes by default, no innerHTML)
  ui/
    common.ts    logo, notices, build-time settings (repo name, server URLs)
    home.ts      landing page
    create.ts    owner flow: repo → token → options → link
    server.ts    owner page for server links: connect, auth status, create (with scope), list with views, revoke
    snapshot.ts  owner page for snapshot links
    viewer.ts    viewer: tree, README, code, images, PDFs, ZIP, history, diffs, search, LFS and submodule notes
    markdown.ts  sanitized Markdown rendering, shared by share links and tours
    highlight.ts highlight.js, loaded on first use
    tours.ts     tour reader and in-browser tour editor
    tour-list.ts, public-tour.ts, demo-tours.ts   tour pickers and the public demo tour
    tour-visualization.ts   sandboxed visualizations for tour stops
  style.css      light/dark theme, no external fonts
public/
  tour-frame.html   static, credential-free bridge for sandboxed tour HTML
  tour.schema.json  JSON Schema for tour files
scripts/
  check-tour.mjs      tour validator (npm run tour:check)
  setup-server.mjs    guided server setup (npm run setup:server); logic in setup-lib.mjs (unit-tested)
worker/
  src/index.ts      optional Keyhole server (Cloudflare Worker, unit-tested)
  src/github-app.ts GitHub App JWTs and installation tokens (unit-tested)
  wrangler.toml     template; your copy holds your KV id and site origin
tests/          vitest unit tests
e2e/            Playwright browser tests against a fake GitHub and the real Worker code (desktop and phone)
vite.config.ts  build + CSP injection
```

## GitHub API usage per view

| Action | Requests |
|---|---|
| Open a link | 3 (repo, tree, latest commit) + 1 lazy (branches) |
| Open a file / README | 1 (blob, cached by SHA for the session) |
| Download ZIP | 1 per file (capped at 3,000 files) |
| History page | 1 per 30 commits |
| Commit diff | 1 |
| Search | 1 per text file under 512 KB in the folder (at most 3,000 files / 40 MB), cached for the tab |
| Snapshot link | 1 gist read, anonymous; everything else is in memory |
| Server link | The same requests, made by the Worker. With a GitHub App, add 2 per repository about once an hour to mint a token |

The recursive tree endpoint returns up to 100,000 entries; beyond that Keyhole shows a "truncated" notice.

## Keyhole server

Built and optional: see [SERVER.md](SERVER.md). `worker/src/index.ts` is a dependency-free Cloudflare Worker. It holds a GitHub App's private key (or, alternatively, a fine-grained token) and stores link records (`{owner, repo, ref?, lockRef?, path?, label?, createdAt, expiresAt?}`) in KV under random 128-bit IDs. It serves the same GitHub REST paths the viewer already uses under `/l/<id>/…`, so the viewer only swaps the client's base URL (`k.` links) and never holds a token. Each request is parsed into a typed `ViewerRequest` before anything reaches GitHub; scoped links filter trees and diffs and check blob membership against the requested revision's tree. The viewer passes `?ref=` with blob requests so the server knows which tree to check. Views are counted in KV under `views:<id>`.

With a GitHub App (`worker/src/github-app.ts`), the Worker signs a 10-minute RS256 JWT with WebCrypto, finds the App's installation for the link's repository, and mints an installation token restricted to that one repository and to `contents: read`. Tokens are cached per repository until five minutes before they expire (one hour). GitHub's PKCS#1 `.pem` is wrapped into PKCS#8 in code, so the downloaded file works as is.
