<div align="center">

<img src="docs/images/logo.svg" width="84" height="84" alt="Keyhole logo">

# Keyhole

### “Anyone with the link can view” for private GitHub repos.

Read-only, expiring and revocable. No server needed, no database, and no GitHub account needed to view.

[![Test and deploy](https://github.com/ishaan2006/keyhole/actions/workflows/deploy.yml/badge.svg)](https://github.com/ishaan2006/keyhole/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-e0a243)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![Backend](https://img.shields.io/badge/backend-none-2ea44f)
![Runtime deps](https://img.shields.io/badge/runtime%20deps-4-informational)

**[Open the live app](https://ishaan2006.github.io/keyhole/)** &nbsp;·&nbsp;
**[Take the guided tour](https://ishaan2006.github.io/keyhole/#/demo)** &nbsp;·&nbsp;
[Threat model](SECURITY.md) &nbsp;·&nbsp;
[Architecture](docs/ARCHITECTURE.md)

<br>

<img src="docs/images/home.png" alt="Keyhole home page: 'Anyone with the link can view your private repo', with a Create a share link button and a list of guided tours" width="880">

</div>

<br>

## The problem

Google Drive has “anyone with the link can view”. GitHub doesn't, and people have been [asking for it since 2023](https://github.com/orgs/community/discussions/44506). Today the options for showing someone a private repo are:

- add them as a collaborator, which means they need a GitHub account and you have to remember to remove them,
- send a ZIP, which is out of date as soon as you push again, or
- make the repo public, which defeats the point.

**Keyhole gives you one link.** The recipient opens it in any browser and gets a live, read-only view of your repo. When you're done, you delete the token and the link stops working.

| Who | Why they use it |
|---|---|
| 🎓 **Students and job seekers** | Show a private class project to a recruiter without making the repo public. |
| 📄 **Researchers** | Share code with journal reviewers while the repo stays private until publication. |
| 💬 **Anyone collecting feedback** | Reviewers always see the latest commit, with no ZIPs to resend. |

## What you get

<table>
<tr>
<td width="50%" valign="top">

### 🔗 Share links
- **One-click token setup.** Keyhole opens GitHub's token page already filled in (one repo, read-only, with an expiry).
- **Optional passphrase.** AES-256-GCM, with the key derived using PBKDF2-SHA256 at 600,000 iterations.
- **A full repo viewer.** File tree, rendered READMEs, syntax highlighting, images, PDFs, branch switching, ZIP download, search inside files, and clear notes for Git LFS files and submodules.
- **Deep links** to a specific file, branch, or line range (`?L=12-24`). Line numbers are clickable, and the file tree supports keyboard navigation.
- **Commit history and diffs.** Browse the log for the repo, a folder or a file, and read each commit's changes.
- **Keep the token out of the link** (optional). Run a small [Keyhole server](docs/SERVER.md) on your own free Cloudflare account: links carry only a random ID, you revoke each one separately, see how often it was opened, and can limit it to one branch or one folder or file. With a GitHub App, the server's credentials expire every hour.
- **Snapshot links** (optional). Freeze one revision (whole repo, or one folder/file), encrypt it in your browser and store it as a secret gist. The link holds the key and no token, and needs no server. Delete the gist to revoke it.

</td>
<td width="50%" valign="top">

### 🧭 Guided code tours
- **Walk readers through the code.** Annotated stops, each pinned to an exact commit so they never go out of date.
- **Several tours per repo.** Readers pick one from the opening page.
- **Attach images or interactive HTML** to any stop. HTML runs in a locked-down sandbox.
- **Agent-ready.** There's a published JSON Schema, a validator, and a prompt you can give your coding agent.

</td>
</tr>
</table>

<table>
<tr>
<td width="50%"><img src="docs/images/tour.png" alt="A guided tour stop showing an annotated excerpt of src/link.ts with syntax highlighting"></td>
<td width="50%"><img src="docs/images/sandbox.png" alt="An interactive visualization running inside the tour sandbox, showing that only the viewer holds the share token"></td>
</tr>
<tr>
<td align="center"><sub><b>A guided tour.</b> Notes next to real code at a pinned commit.</sub></td>
<td align="center"><sub><b>An interactive stop.</b> Runs sandboxed, with no network and no token.</sub></td>
</tr>
</table>

## How it works

By default there is no Keyhole server. The link itself carries the credential, in the one part of a URL that browsers never send anywhere.

<p align="center"><img src="docs/images/how-it-works.svg" alt="How a Keyhole link works: the owner makes a read-only token and shares a link; the viewer's browser loads Keyhole from a static host that never sees the fragment, then reads the repo directly from the GitHub API; deleting the token stops every link." width="880"></p>

1. **Make a token.** Keyhole prefills GitHub's form. You only pick the repo.
2. **Get a link.** The token goes into the URL `#fragment`, which browsers leave out of HTTP requests and `Referer` headers.
3. **Share it.** The viewer's browser talks straight to `api.github.com`, so the static host never sees the token.
4. **Revoke whenever you like.** Delete the token on GitHub.

### Three kinds of link

| | Token link (default) | [Server link](docs/SERVER.md) | Snapshot link |
|---|---|---|---|
| What the link holds | A read-only token, optionally passphrase-encrypted | A server URL and a random ID | A gist ID and an encryption key |
| Viewers see | The live repo, every branch and its history | The live repo, optionally only one branch or folder | One frozen revision (whole repo or one folder/file), no history |
| Revoke | Delete the token (ends every link made from it) | Each link on its own | Delete the gist |
| Something to run | Nothing | A free Cloudflare Worker of your own (`npm run setup:server`) | Nothing |
| Make one at | [`#/new`](https://ishaan2006.github.io/keyhole/#/new) | `#/server` on your own copy | [`#/snapshot`](https://ishaan2006.github.io/keyhole/#/snapshot) |

Server links work with a **GitHub App**, so the server itself only ever holds tokens that last an hour and reach one repository each.

## Security, built in

Keyhole hands a credential to whoever holds the link, so the security model is the product. Every claim below is enforced in code.

| Risk | How Keyhole handles it |
|---|---|
| A token that reaches too much | **Classic tokens are refused.** Fine-grained tokens are checked, and Keyhole warns if one can see other private repos. |
| A token sent somewhere it shouldn't be | A **strict Content Security Policy** only allows `connect-src https://api.github.com` (plus GitHub's gist host for snapshots, and your own server if you set one). No inline scripts, no `eval`. |
| A malicious README | Markdown is **sanitized with DOMPurify**. SVGs render as images, so their scripts never run. Images from other websites **wait for the viewer's click**, so a tracking pixel can't learn who opened the link. |
| A malicious tour visualization | It runs in **two nested opaque sandboxes** with no network, no storage and no access to the page that holds the token. |
| A forwarded link | An **optional passphrase** (AES-256-GCM). Tokens expire on their own after 7 to 366 days. |
| A viewer extracting the token | **Server links** keep the credential on your own Cloudflare Worker, ideally a **GitHub App** whose tokens last an hour and reach one repository each. The link holds a random ID, and you can revoke it on its own. [Setup](docs/SERVER.md) **Snapshot links** hold no token at all: GitHub stores only ciphertext, and the key stays in the link's fragment. |
| Sharing more than you meant to | Server links can be **limited to one branch, or one folder or file**. The Worker filters trees and diffs, refuses blobs outside the scope, and hides the messages of commits that don't touch it. |
| One viewer draining the token | Server links are **rate-limited per link** (per minute and per hour), so one busy link can't use up the GitHub quota the others share. |
| A crafted ZIP path | Paths containing `..`, absolute paths and empty segments are dropped before zipping. |
| Data left behind | **No storage of any kind.** No cookies, no localStorage, no analytics. The token lives only in memory. |
| A compromised build pipeline | GitHub Actions are **pinned to commit SHAs**. |

> [!IMPORTANT]
> **The link is the key.** Anyone who holds it can read the whole repo, every branch and all past commits included, until the token expires or you delete it (or, for a server link, until you revoke it). On token links, branch selection controls where viewers land, not what they can reach. To share less, use a server link limited to a branch or folder, or a snapshot. See the [full threat model](SECURITY.md).

## Under the hood

- **Zero backend by default.** Strict TypeScript compiles to static files that any web server can host. The optional [Keyhole server](docs/SERVER.md) is a single dependency-free Cloudflare Worker.
- **Small footprint.** Four runtime dependencies (`marked`, `DOMPurify`, `highlight.js`, `fflate`). The first load is about 70 kB gzipped; the syntax highlighter (about 52 kB) loads when the first code file opens.
- **Content-addressed caching.** Git blobs are cached by SHA because they never change. ZIP files are built entirely in the browser.
- **A versioned link format.** `p.` (plain), `e.` (passphrase), `k.` (server) and `z.` (snapshot) links share one router, so new modes never break old links.
- **Tested.** 113 unit tests cover the link formats, the crypto round-trips, snapshots, path handling, tour validation, the server's access, scoping and rate-limit rules, the GitHub App signing, and the setup command. 31 Playwright tests open every kind of link in a real Chrome against a fake GitHub, at desktop and phone sizes. Both run on every push in CI.
- **Fork-aware builds.** The deploy workflow passes the repo name into the build, so a fork's links point at itself with no code changes.

## Quick start

**Just want to use it?** Open **[ishaan2006.github.io/keyhole](https://ishaan2006.github.io/keyhole/)**, click **Create a share link**, and paste in a read-only token. No install, no account on Keyhole.

**Want to run your own copy?**

```bash
git clone https://github.com/ishaan2006/keyhole.git && cd keyhole
npm install
npm run dev        # http://localhost:5173
```

```bash
npm test           # 116 unit tests
npm run test:e2e   # browser tests (uses your installed Google Chrome)
npm run build      # static site in dist/
```

### Host your own copy (free, about 2 minutes)

Keyhole is designed to run **from your own account**, so your tokens only ever reach a site you control.

1. **Fork** this repo.
2. In **Settings → Pages**, set **Source** to **GitHub Actions**. Enable Actions on the fork if GitHub asks.
3. **Push to `main`.** The workflow tests, builds and deploys to `https://<you>.github.io/<repo>/`.

Any static host works (Cloudflare Pages, Netlify, your own server). Set `KEYHOLE_BASE` to the path it's served from.

Token links and snapshot links work right away. For server links, run `npm install && npm run setup:server` in a clone of your copy: it deploys the Worker, creates a read-only GitHub App and connects your site, asking a few questions along the way (about 5 minutes). Details are in [docs/SERVER.md](docs/SERVER.md).

## Write a guided tour

A tour is a small JSON file committed under `.keyhole/tours/`:

```json
{
  "version": 1,
  "title": "Follow a request",
  "description": "From the router to the database and back.",
  "commit": "<full 40-character SHA>",
  "stops": [
    { "title": "Route the request", "file": "src/server.ts", "start": 12, "end": 24,
      "note": "Every request enters here. Notice how auth runs before routing." }
  ]
}
```

Check it with `npm run tour:check -- .keyhole/tours/your-tour.json`. You can also build one in the browser, or give your coding agent the ready-made prompt in the **[tour authoring guide](docs/TOURS.md)**.

<div align="center">
<img src="docs/images/mobile.png" alt="Keyhole on a phone-sized screen" width="260">
<br><sub>Works on phones too.</sub>
</div>

## Roadmap

Done:

- [x] Optional **[Keyhole server](docs/SERVER.md)** (Cloudflare Worker): the token stays off the link, with per-link expiry and revocation
- [x] Server links limited to one branch, and view counts
- [x] Encrypted snapshot links: no server and no token, stored as a secret Gist
- [x] Commit history and diffs
- [x] Share a single file or folder instead of the whole repo (server and snapshot links)
- [x] Lazy-load the syntax highlighter for a faster first load
- [x] A GitHub App instead of a personal token on the server: one-hour, one-repository, read-only credentials
- [x] Keyboard navigation in the file tree
- [x] Line links in the file view (`?L=12-24`), with clickable line numbers and highlighted ranges

Ideas for next:

- [ ] More ways to scope snapshot links (e.g. by glob)

Details are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Have an idea? [Open an issue](https://github.com/ishaan2006/keyhole/issues).

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). For security reports, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © Ishaan Dixit
