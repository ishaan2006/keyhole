# Contributing

Thanks for helping. Keyhole is small on purpose, so please keep these in mind:

1. **No new network destinations.** The CSP only allows `api.github.com`. Anything that would need a third-party request (fonts, analytics, CDNs) is out of scope.
2. **No storing tokens.** No localStorage, cookies, or IndexedDB for anything token-related.
3. **Never `innerHTML` untrusted text.** Use the `h()` helper, which creates text nodes. The only exceptions are highlight.js output and DOMPurify-sanitized markdown.
4. **Keep the link format backwards compatible.** New link features get a new prefix or an optional field.

## Setup

```bash
npm install
npm run dev
npm test
npm run build && npm run preview   # check the production build with the real CSP
```

## Pull requests

- One topic per PR, with a short description of the user-facing change.
- Add or update tests in `tests/` for logic in `link.ts`, `files.ts` or `github.ts`.
- Run `npm run build`; it typechecks first.

Good first issues: commit history view, branch in the URL, lazy-loading highlight.js, keyboard navigation in the file tree.
