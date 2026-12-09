# Architecture

## Why static-first

The goal is "free and open source, forever". A static site on GitHub Pages costs nothing, has no servers to patch, no database to breach, and nobody operating it ever holds a user's token. The trade-off is that Keyhole can only enforce what a GitHub token enforces.

| | Static (today) | Server mode (planned, optional) |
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
    viewer.ts    viewer: tree, README, code, images, PDFs, ZIP
  style.css      light/dark theme, no external fonts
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

## Server mode sketch

1. Owner installs a "Keyhole" GitHub App on chosen repos (read-only Contents).
2. Owner signs in with GitHub on the Worker and creates a link: `{repo, ref, expiresAt, passphraseHash?}` stored in KV under a random 128-bit ID.
3. Viewer requests `/{id}/tree`, `/{id}/blob/{sha}`. The Worker checks expiry and that the SHA is reachable from the allowed ref, then proxies to GitHub with a short-lived installation token.
4. Revoke = delete the KV entry. Views are counted per ID.

Open question: verifying "blob reachable from ref" cheaply. Likely approach: cache the allowed ref's recursive tree per commit SHA and only serve blob SHAs present in it.
