# Keyhole

**Share a private GitHub repo with anyone who has the link.** Read-only, expiring, revocable, and free. No server, no account for viewers.

GitHub has no "anyone with the link can view" option for private repos ([community discussion #44506](https://github.com/orgs/community/discussions/44506), open since 2023). Keyhole adds one, using only features GitHub already has.

## Guided code tours

Give readers a choice of guided tours on the repository opening page. Each tour explains a different topic through annotated code excerpts pinned to a commit. Attach your own images or interactive HTML visualizations to individual stops. Build a tour in the browser or ask a coding agent to write the same JSON file. [Try the source tour](https://ishaan2006.github.io/keyhole/#/demo) · [Authoring guide and agent prompt](docs/TOURS.md)

## Who it's for

- **Paper authors** whose journal wants the code while the repo stays private until publication.
- **Students** who want a class project on their resume without making it public.
- **Anyone collecting feedback** who wants reviewers to always see the latest commit.

## How it works

1. You make a [fine-grained personal access token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) scoped to **one repo** with **Contents: read-only** and an expiry. Keyhole opens GitHub's token page with all of that prefilled except the repo, which you pick.
2. Keyhole packs the token into the link's `#fragment`, optionally encrypted with a passphrase (AES-256-GCM, PBKDF2-SHA256, 600k iterations).
3. A viewer opens the link. Their browser reads the fragment, which browsers never send to any server, and calls `api.github.com` directly to show the file tree, README, syntax-highlighted code, images and PDFs, plus a ZIP download.
4. To revoke, delete the token on GitHub. Every link made from it stops working.

```
 ┌──────────────┐  link: https://you.github.io/keyhole/#/s/<token, maybe encrypted>
 │  You (owner) │ ─────────────────────────────────────────────────────────────┐
 └──────────────┘                                                              ▼
                       static files only                           ┌────────────────┐
 ┌──────────────┐ ◀──────────────────────────────────────────────  │ Viewer browser │
 │ GitHub Pages │      (never sees the #fragment)                  └────────────────┘
 └──────────────┘                                                     │  Bearer token
                                                                      ▼  (CSP: only here)
                                                              ┌─────────────────┐
                                                              │ api.github.com  │
                                                              └─────────────────┘
```

## Security in one minute

- **The link is the key.** Anyone holding it can read the repo until the token expires or is deleted. Add a passphrase and send it separately for anything sensitive.
- **The branch picker is a convenience, not a wall.** A technical viewer can pull the token out of the link and read every branch and the full history.
- **Only Contents + Metadata read.** Issues, PRs, settings and Actions secrets stay hidden. Anything ever committed is visible.
- **Classic tokens are refused**, since they reach every repo you can access. Keyhole also warns if a fine-grained token can see other private repos.
- **Locked-down page.** A strict Content Security Policy only allows network requests to `api.github.com`, scripts only from Keyhole itself, and no inline scripts. READMEs are sanitized with DOMPurify. No analytics, cookies or storage.

Full details: [SECURITY.md](SECURITY.md).

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (link format, crypto, file helpers)
npm run build      # static site in dist/
```

### Host your own (free)

Keyhole is meant to run from your own account, so your tokens only ever reach a site you control. The deploy workflow passes your repository name to the build, so the "Source" link, the security link and the demo all point at your copy with no edits.

1. Fork this repo.
2. In **Settings → Pages**, set **Source** to **GitHub Actions**.
3. Push to `main`. The workflow tests, builds and deploys to `https://<you>.github.io/<repo>/`.

Because it's just static files, any static host works (Cloudflare Pages, Netlify, your own server). Set `KEYHOLE_BASE` to the path it's served from.

## Roadmap

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Highlights:

- [ ] Optional self-hosted **server mode** (Cloudflare Worker + GitHub App) for links that are truly limited to one branch, have per-link revocation, and show view counts
- [ ] Commit history and diffs
- [ ] Branch in the URL so deep links survive branch switches
- [ ] Lazy-load the code highlighter to shrink the first load
- [ ] Share a single file or folder instead of the whole repo

## Contributing

PRs welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
