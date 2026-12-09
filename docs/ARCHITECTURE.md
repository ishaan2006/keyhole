# Architecture

## Why static-first

The goal is "free and open source, forever". A static site on GitHub Pages costs nothing, has no servers to patch, no database to breach, and nobody operating it ever holds a user's token. The trade-off is that Keyhole can only enforce what a GitHub token enforces.

| | Static (default) | Keyhole server (optional, [docs/SERVER.md](SERVER.md)) |
|---|---|---|
| Hosting | GitHub Pages, free | Cloudflare Worker free tier + KV |
| Who holds credentials | The link itself | The server (GitHub App installation token) |
| Restrict to one branch | No | Yes, checked server-side |
| Per-link revoke | Per token | Per link ID |
| View counts / audit log | No | Yes |
| Trust required | Only the static JS | The server operator |
| Ops burden | None | Secrets, uptime, abuse handling |

The link format is versioned (`p.` and `e.` prefixes), so server-mode links can use a new prefix (for example `k.<id>`) and run in the same viewer.

## Code map

```
src/
  link.ts        link format, passphrase crypto, routing helpers   (unit-tested)
  files.ts       file classification, dir listing, link resolution (unit-tested)
  github.ts      read-only REST client and the RepoReader interface the viewer uses
  snapshot.ts    z. snapshot links: build, encrypt, gist storage, in-memory reader (unit-tested)
  dom.ts         tiny hyperscript helper (text nodes by default, no innerHTML)
  ui/
    home.ts      landing page
    create.ts    owner flow: repo → token → options → link
    server.ts    owner page for server links: create (with scope), list with views, revoke
    snapshot.ts  owner page for snapshot links
    highlight.ts highlight.js, loaded on first use
    markdown.ts  sanitized Markdown rendering, shared by share links and tours
    viewer.ts    viewer: tree, README, code, images, PDFs, ZIP, history, diffs, search, LFS and submodule notes
  style.css      light/dark theme, no external fonts
worker/src/     optional Keyhole server (Cloudflare Worker, unit-tested)
e2e/            Playwright browser tests against a fake GitHub (desktop and phone)
vite.config.ts   build + CSP injection
tests/           vitest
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

The recursive tree endpoint returns up to 100,000 entries; beyond that Keyhole shows a "truncated" notice.

## Keyhole server

Built and optional: see [SERVER.md](SERVER.md). `worker/src/index.ts` is a dependency-free Cloudflare Worker. It holds a GitHub App's private key (or, alternatively, a fine-grained token) and stores link records (`{owner, repo, ref?, lockRef?, path?, label?, createdAt, expiresAt?}`) in KV under random 128-bit IDs. It serves the same GitHub REST paths the viewer already uses under `/l/<id>/…`, so the viewer only swaps the client's base URL (`k.` links) and never holds a token. Each request is parsed into a typed `ViewerRequest` before anything reaches GitHub; scoped links filter trees and diffs and check blob membership against the requested revision's tree. The viewer passes `?ref=` with blob requests so the server knows which tree to check. Views are counted in KV under `views:<id>`.

With a GitHub App (`worker/src/github-app.ts`), the Worker signs a 10-minute RS256 JWT with WebCrypto, finds the App's installation for the link's repository, and mints an installation token restricted to that one repository and to `contents: read`. Tokens are cached per repository until five minutes before they expire (one hour). GitHub's PKCS#1 `.pem` is wrapped into PKCS#8 in code, so the downloaded file works as is.
