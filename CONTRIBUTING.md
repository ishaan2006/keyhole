# Contributing

Thanks for helping. Keyhole is small on purpose, so please keep these in mind:

1. **No new network destinations.** The CSP allows `api.github.com`, `gist.githubusercontent.com` (snapshot downloads) and the Keyhole server URLs set at build time, nothing else. Anything that would need a third-party request (fonts, analytics, CDNs) is out of scope.
2. **No storing tokens.** No localStorage, cookies, or IndexedDB for anything token-related. On the Worker, no credential ever goes into a response.
3. **Never `innerHTML` untrusted text.** Use the `h()` helper, which creates text nodes. The only exceptions are highlight.js output and DOMPurify-sanitized markdown.
4. **Keep the link format backwards compatible.** New link features get a new prefix or an optional field.

## Setup

```bash
npm install
npm run dev
npm test            # unit tests
npm run test:e2e    # browser tests (needs Google Chrome installed)
npm run build && npm run preview   # check the production build with the real CSP
npm run setup:server -- --check    # if you run a Keyhole server: what's set up
```

## Pull requests

- One topic per PR, with a short description of the user-facing change.
- Add or update tests in `tests/` for logic in `link.ts`, `files.ts`, `github.ts`, `snapshot.ts` or the Worker, and in `e2e/` for anything a viewer sees. The browser tests run against a fake GitHub (`e2e/fake-github.ts`), so they never touch the network.
- Run `npm run build`; it typechecks first.
- Changes to `worker/` take effect only after `npx wrangler deploy` in `worker/`. If you add a setting, add it to the committed `worker/wrangler.toml` template and to [docs/SERVER.md](docs/SERVER.md).

Good first issues: keyboard navigation in the file tree, line links (`#L12-L24`) in the file view, and anything on the [roadmap](README.md#roadmap).
