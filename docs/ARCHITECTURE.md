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
  github.ts      read-only REST client, error mapping, blob cache
  dom.ts         tiny hyperscript helper (text nodes by default, no innerHTML)
  ui/
    home.ts      landing page
    create.ts    owner flow: repo → token → options → link
    server.ts    owner page for server links: create, list, revoke
    markdown.ts  sanitized Markdown rendering, shared by share links and tours
    viewer.ts    viewer: tree, README, code, images, PDFs, ZIP
  style.css      light/dark theme, no external fonts
worker/src/     optional Keyhole server (Cloudflare Worker, unit-tested)
vite.config.ts   build + CSP injection
tests/           vitest
```

## GitHub API usage per view

| Action | Requests |
|---|---|
| Open a link | 3 (repo, tree, latest commit) + 1 lazy (branches) |
| Open a file / README | 1 (blob, cached by SHA for the session) |
| Download ZIP | 1 per file (capped at 3,000 files) |

The recursive tree endpoint returns up to 100,000 entries; beyond that Keyhole shows a "truncated" notice.

## Keyhole server

Built and optional: see [SERVER.md](SERVER.md). `worker/src/index.ts` is a dependency-free Cloudflare Worker. It holds a fine-grained token and stores link records (`{owner, repo, ref?, label?, createdAt, expiresAt?}`) in KV under random 128-bit IDs. It serves the same five GitHub REST paths the viewer already uses under `/l/<id>/…`, so the viewer only swaps the client's base URL (`k.` links) and never holds a token.

Still open:

- **Branch-limited links.** Serve only commits reachable from the allowed branch. Likely approach: check ancestry with the compare API, and only serve blob SHAs found in an allowed tree (cached per commit).
- **GitHub App instead of a PAT,** for short-lived installation tokens.
- **View counts,** within the free tier's KV write limits.
