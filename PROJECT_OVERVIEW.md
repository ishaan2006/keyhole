# Keyhole

Keyhole lets you share a private GitHub repository through a read-only link. The recipient opens it in a browser without a GitHub account, and the repository stays private. By default the link carries a read-only GitHub token and dies when the token is deleted; two optional modes keep the token out of the link entirely.

## What problem it solves

A paper reviewer needs to see the implementation before publication. A student wants to show a private class project to a hiring manager. A maintainer wants feedback from someone outside their organization. In each case, the recipient needs to read the code, and the owner wants to choose how long access lasts. A ZIP is a snapshot that goes stale, while granting access through GitHub requires the recipient to have an account. A Keyhole link opens a live view of the selected branch.

## How it works

1. The owner creates a fine-grained GitHub token scoped to one repository with read-only Contents permission and an expiration date. Keyhole prefills the token form and checks whether the token can read the chosen repository.
2. Keyhole puts the token and repository details in the part of the link after `#`. The browser keeps that fragment out of its HTTP request to the static host. If the owner sets a passphrase, the browser encrypts the payload with AES-256-GCM using a key derived with PBKDF2-SHA256.
3. The recipient opens the link and, if prompted, enters the passphrase. The browser uses the token to read directly from GitHub's API and builds the repository view locally.

## What makes it technically interesting

- **The whole app can run on a static host.** For default links, GitHub handles permissions, expiration, and revocation. The browser handles link creation, decryption, and file rendering. A deployment needs the built site files, with no application server, database, or Keyhole account system to operate.
- **The viewer makes a private repository usable from a link.** Recipients can browse the tree, switch branches, follow relative links in rendered READMEs, inspect syntax-highlighted code, preview images and PDFs, and download a ZIP. The viewer caches immutable Git blobs by SHA so repeated reads can reuse the same response, and it builds the ZIP in the browser.
- **The credential handling is visible in the product.** The creation flow rejects classic tokens, warns when its access check finds other private repositories, and explains when GitHub's token expiration date is unavailable. The production build limits network connections to GitHub (plus the owner's own server, if configured), the viewer sanitizes repository Markdown, and images from other websites wait for the viewer's click.

## The trade-off, and the two ways around it

A default link carries a credential. Its reach follows the token's GitHub permissions, so the branch picker controls the starting view while a repository-scoped token can still read other branches and commit history. Revocation applies to every link made with that token and leaves recipients' downloaded copies intact. A passphrase protects the payload if the link alone is forwarded or exposed.

Two optional modes remove the token from the link:

- **Server links.** The owner deploys a small Cloudflare Worker on their own free account. A link holds only a random ID; the Worker forwards six read-only GitHub requests for the one repository the link names, can limit a link to one branch or one folder, counts views, and revokes links one at a time. With a GitHub App, the Worker only ever uses tokens that last an hour and reach one repository. [Server setup](docs/SERVER.md)
- **Snapshot links.** The owner's browser zips one revision, encrypts it with a fresh AES-256-GCM key and stores the ciphertext in a secret gist. The link holds the gist ID and the key; GitHub sees only ciphertext. Deleting the gist revokes it.

Beyond plain browsing, viewers get commit history and diffs, search inside files, and **guided code tours**: annotated walkthroughs pinned to an exact commit, which owners can write in the browser or have a coding agent generate from a published JSON Schema.

[Architecture and roadmap](docs/ARCHITECTURE.md)

## See it in action

Open a link for a private test repository in a browser where you are signed out of GitHub. Follow a relative link from the README into a source file, then push a change to the selected branch and reload to see the latest version. Delete the test token on GitHub and reload again to see GitHub deny further access.

[Setup and deployment](README.md) · [Security and threat model](SECURITY.md)
