<div align="center">

<img src="docs/images/logo.svg" width="84" height="84" alt="Keyhole logo">

# Keyhole

### Share a private repo by link. No server ever sees your token.

“Anyone with the link can view” for private GitHub repos. Read-only, expiring, revocable, and no GitHub account needed to view.

[![Test and deploy](https://github.com/ishaan2006/keyhole/actions/workflows/deploy.yml/badge.svg)](https://github.com/ishaan2006/keyhole/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-e0a243)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![Backend](https://img.shields.io/badge/backend-none-2ea44f)
![Runtime deps](https://img.shields.io/badge/runtime%20deps-4-informational)

**[Open the live app](https://ishaan2006.github.io/keyhole/)** &nbsp;·&nbsp;
**[Browse Keyhole’s public source](https://ishaan2006.github.io/keyhole/#/repo/ishaan2006/keyhole/@main)** &nbsp;·&nbsp;
**[Take the guided tour](https://ishaan2006.github.io/keyhole/#/demo)** &nbsp;·&nbsp;
[Threat model](SECURITY.md)

<br>

<img src="docs/images/home.png" alt="Keyhole home page: 'Anyone with the link can view your private repo', a Create a share link button, and four guided tours of Keyhole's own source" width="880">

</div>

## Try it (30 seconds)

1. **Open [the app](https://ishaan2006.github.io/keyhole/)** and click **Create a share link**.
2. **Make a read-only token** — Keyhole opens GitHub’s token page prefilled (one repo, read-only, expiry set). You just pick the repo.
3. **Share the link.** The viewer gets a live, read-only view of the repo in any browser, no GitHub account needed. **Delete the token to revoke it.**

> The token lives in the URL `#fragment`, which browsers never send to the server. By default Keyhole is a static site with no backend.

## Why it’s interesting

- **No backend by default.** A static page talks directly to `api.github.com`. No database, no accounts, no server holding tokens.
- **Real security model, not hand-waving.** Fine-grained tokens only (classic tokens refused), strict CSP (`connect-src` only GitHub + your optional server), DOMPurify-sanitized Markdown, external images blocked until click, and tour HTML runs in nested opaque sandboxes with no network/access to the token.
- **Three trust models.** Default token link (`#fragment`) · server link (token stays on *your* Cloudflare Worker; optional GitHub App issues 1-hour, repo-scoped creds; per-link revoke/rate limits/scopes) · encrypted snapshot (AES-256-GCM, stored as a secret gist, no token/server).
- **Small and tested.** 4 runtime deps (`marked`, `DOMPurify`, `highlight.js`, `fflate`), strict TypeScript. 117 unit tests + 25 Playwright browser tests (desktop & phone sizes) run on every push in CI.

## The problem

GitHub has no “anyone with the link can view” for private repos. The usual options are: add a collaborator (needs an account, easy to forget to remove), send a ZIP (stale immediately), or make the repo public.

**Keyhole gives you one link.** Live, read-only, revocable.

| Who | Why |
|---|---|
| 🎓 **Students / job seekers** | Show a private project to a recruiter without going public. |
| 📄 **Researchers** | Share code with reviewers while the repo stays private. |
| 💬 **Async feedback** | Reviewers always see the latest commit, no ZIPs to resend. |

## What you get

<table>
<tr>
<td width="50%" valign="top">

### 🔗 Share links
- **One-click token setup** (prefilled, read-only, expiring).
- **Full repo viewer:** file tree, rendered READMEs, syntax highlighting, images/PDFs, branch switching, ZIP download, in-file search, LFS/submodule notes.
- **Deep links** to a file/branch/line range (`?L=12-24`), clickable line numbers, keyboard-navigable file tree.
- **Commit history & diffs** (repo/folder/file).
- **Optional passphrase** (AES-256-GCM, PBKDF2-SHA256 600k).
- **[Server links](docs/SERVER.md):** token never in the link; per-link revoke, view counts, branch/folder scope, rate limits, GitHub App (1-hr creds).
- **Snapshot links:** freeze one revision (whole repo or a folder/file), encrypted in-browser to a secret gist; no token, no server.

</td>
<td width="50%" valign="top">

### 🧭 Guided code tours
- Annotated stops pinned to an exact commit (never drift).
- Multiple tours per repo, picked from an opening page.
- Images or interactive HTML per stop (HTML sandboxed).
- Agent-ready: JSON Schema, validator, and a ready prompt.

</td>
</tr>
</table>

<table>
<tr>
<td width="50%"><img src="docs/images/tour.png" alt="A guided tour stop: a note above an annotated, syntax-highlighted excerpt of src/link.ts pinned to a commit"></td>
<td width="50%"><img src="docs/images/viz-link-lab.png" alt="The link lab visualization: a passphrase link built live, its byte layout, and what the host, GitHub and the link's holder each learn"></td>
</tr>
<tr>
<td align="center"><sub><b>A guided tour.</b> Real code at a pinned commit.</sub></td>
<td align="center"><sub><b>Link lab.</b> Builds and decrypts real links in the browser.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/viz-server.png" alt="The server simulator: a branch- and folder-limited link where a request for src/train.py is stopped at the scope check with a 404"></td>
<td width="50%"><img src="docs/images/viz-readme.png" alt="The hostile README demo: a malicious README run through Keyhole's real sanitizer, listing the scripts, handlers and frames it removed"></td>
</tr>
<tr>
<td align="center"><sub><b>Server simulator.</b> Each request stops at the first check it fails.</sub></td>
<td align="center"><sub><b>Hostile README.</b> The real sanitizer, editable.</sub></td>
</tr>
</table>

Every visualization runs in two nested sandboxes with no network access and no way to reach the share token.

## How it works

By default there is no Keyhole server. The link carries the credential in the URL fragment, which browsers never send anywhere.

<p align="center"><img src="docs/images/how-it-works.svg" alt="How a Keyhole link works: the owner makes a read-only token and shares a link; the viewer's browser loads Keyhole from a static host that never sees the fragment, then reads the repo directly from the GitHub API; deleting the token stops every link." width="880"><br><sub>The default token link. Server and snapshot links are compared in the table below.</sub></p>

### Three kinds of share link

| | Token link (default) | [Server link](docs/SERVER.md) | Snapshot link |
|---|---|---|---|
| Link holds | A read-only token (optionally passphrase-encrypted) | Server URL + random ID | Gist ID + encryption key |
| Viewers see | Live repo, every branch & history | Live repo, optionally scoped to a branch/folder | One frozen revision (whole repo or folder/file) |
| Revoke | Delete the token (all links from it) | Per link | Delete the gist |
| Runs on | Nothing | Your free Cloudflare Worker (`npm run setup:server`) | Nothing |

Public repositories can also be browsed directly, with no token: `#/repo/<owner>/<repo>`.

<p align="center"><img src="docs/images/viewer.png" alt="Keyhole's repository viewer: a file tree beside src/link.ts with syntax highlighting and lines 4 to 6 highlighted from a line link" width="880"><br><sub>The viewer: file tree, syntax highlighting, and a line link (<code>?L=4-6</code>) highlighting the lines it points at.</sub></p>

Server links can use a **GitHub App**, so the server only ever holds 1-hour, repo-scoped tokens.

## Security (the point)

The link is the capability, so the security model is the product. Claims below are enforced in code ([full threat model](SECURITY.md)).

| Risk | What Keyhole does |
|---|---|
| Over-broad token | **Classic tokens refused.** Fine-grained checked; warns if it can see other private repos. |
| Token leaks to a server | Fragment never sent to host. **Strict CSP:** `connect-src` only `api.github.com` (+ gist host for snapshots, + your server if configured). No inline scripts/eval. |
| Malicious README | **DOMPurify** sanitization. SVGs as images (no script). External images load only on click (no tracking pixel). |
| Malicious tour HTML | **Two nested opaque sandboxes**, no network/storage/access to the token page. |
| Forwarded link / extraction | Optional **passphrase (AES-256-GCM)**; tokens expire. **Server links** keep creds off the link (random ID, per-link revoke). **Snapshots** contain no token (key in fragment, ciphertext on gist). |
| Over-sharing / abuse | Server links can **scope to a branch/folder** and are **per-link rate-limited**. ZIP paths sanitized (`..`/absolute/empty dropped). |
| Leftovers / supply chain | **No storage/analytics/cookies.** Token only in memory. **GitHub Actions pinned to SHAs.** |

> [!IMPORTANT]
> **The link is the key.** Anyone with it can read what the link grants until it expires or you revoke it. For token links, the branch picker is a landing point, not a wall (the token can read the whole repo/history) — use a scoped server link or a snapshot to share less.

## Run your own / develop

Keyhole is meant to run from *your* account, so tokens only reach a site you control.

**Host (free, ~2 min):** fork → Settings → Pages → Source: **GitHub Actions** → push to `main` → live at `https://<you>.github.io/<repo>/`. Any static host works (`KEYHOLE_BASE`).

**Run locally:**
```bash
git clone https://github.com/ishaan2006/keyhole.git && cd keyhole
npm install
npm run dev        # http://localhost:5173
```
```bash
npm test           # 117 unit tests
npm run test:e2e   # browser tests (Google Chrome)
npm run build      # static site in dist/
```

**Server links (optional, ~5 min):** `npm run setup:server` deploys the Worker, creates a read-only GitHub App, and connects your site. See [docs/SERVER.md](docs/SERVER.md).

## Guided tours

A tour is a JSON file in `.keyhole/tours/` (pinned to a commit). You can build one in the browser or have a coding agent generate it.

```bash
npm run tour:check -- .keyhole/tours/your-tour.json
```

See the **[tour authoring guide](docs/TOURS.md)** for the format, schema, and a ready agent prompt.

<div align="center">
<img src="docs/images/mobile.png" alt="Keyhole on a phone-sized screen" width="260">
<br><sub>Works on phones too.</sub>
</div>

## Roadmap

- [x] Server links (Worker): token off-link, per-link revoke/expiry, view counts, branch/folder scope
- [x] GitHub App on server (1-hour, repo-scoped creds)
- [x] Encrypted snapshot links (secret gist), scoped to a folder/file
- [x] Commit history & diffs, in-file search
- [x] Keyboard file-tree nav + line links (`?L=12-24`)
- [ ] More snapshot scoping (e.g. glob)

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Ideas welcome in [issues](https://github.com/ishaan2006/keyhole/issues).

## Contributing

Issues and PRs welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © Ishaan Dixit

## Author

Built by **Ishaan Dixit** · [LinkedIn](https://www.linkedin.com/in/ishaan-dixit-828878275) · [GitHub](https://github.com/ishaan2006)
