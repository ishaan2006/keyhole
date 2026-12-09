# Keyhole server: share links without the token

A regular Keyhole link carries a read-only GitHub token. A passphrase protects it if the link is forwarded, but the person you share with can still extract the token.

With a **Keyhole server**, the credential stays on a small Cloudflare Worker that you deploy on your own free Cloudflare account. A link carries only the server's URL and a random 128-bit ID:

```
https://you.github.io/keyhole/#/s/k.<server URL + link ID>
```

| | Regular link | Server link |
|---|---|---|
| Token inside the link | Yes, a viewer can extract it | **No** |
| Revoke one link | Deleting the token revokes every link made from it | **Each link separately** |
| Expiry | The token's expiry | **Per link**, or none |
| Limit to a branch or folder | No, the token reads the whole repo | **Yes, enforced by the server** |
| View counts | No | **Yes** |
| Something to run | Nothing | A Cloudflare Worker (free tier) |
| Credential lifetime | Up to a year | **One hour** with a GitHub App (recommended), or the token's expiry |
| Who you trust | The static site | The static site, plus your Worker |

The Worker only forwards six read-only GitHub requests (repo, branches, tree, commit, commit list, blob) for the one repository each link names. It never returns the token, and only your Keyhole site's origin may call it from a browser.

## Quick setup (one command, about 5 minutes)

You need Git, Node 22+, a free [Cloudflare account](https://dash.cloudflare.com/sign-up), and your own Keyhole copy on GitHub Pages ([Host your own](../README.md#host-your-own-copy-free-about-2-minutes)). From a clone of your copy:

```bash
npm install
npm run setup:server
```

The setup:

1. signs you in to Cloudflare (in your browser), creates the link storage and fills in `wrangler.toml`,
2. deploys the Worker,
3. creates an admin key, saves it on the Worker and copies it to your clipboard for your password manager,
4. creates a **GitHub App** through GitHub's [manifest flow](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest): your browser opens GitHub with the App filled in (Contents: Read-only, no webhook), you click **Create**, and the App's private key goes straight to the Worker without being shown or saved on your computer. Then you pick the repositories it may read,
5. with the [GitHub CLI](https://cli.github.com/) signed in, sets `KEYHOLE_SERVER_URL` on your repository (and turns on Pages if needed) and rebuilds your site. Without it, it opens the page where you add the variable yourself,
6. checks that the server answers.

Run it again any time: it skips what's done, so it also finishes an interrupted setup or repairs a broken one. Other options:

```bash
npm run setup:server -- --check           # report what's set up, change nothing
npm run setup:server -- --new-admin-key   # replace the admin key
npm run setup:server -- --new-app         # create a new GitHub App and switch to it
```

The `#/server` page shows the same steps, with the commands ready to copy. If you'd rather see every step, follow the manual setup below.

## Manual setup (about 15 minutes)

You need a [Cloudflare account](https://dash.cloudflare.com/sign-up) (the free plan is enough), Node 22+, and your own Keyhole copy on GitHub Pages ([Host your own](../README.md#host-your-own-copy-free-about-2-minutes)). Run the commands from your Keyhole checkout.

> [!TIP]
> `npx wrangler secret put NAME` takes only the secret's **name**. It then asks for the value at a hidden prompt. Never put a secret's value on the command line: your shell saves it in its history.

**1. Create a GitHub App.** The App gives the server short-lived credentials: each token lasts one hour, reads only one repository, and has only Contents: Read.

1. Open this pre-filled form. Change the name if GitHub says it's taken (for example, add your username). Once your server is running, `#/server` also links to a form pre-filled for your own site.

   <https://github.com/settings/apps/new?name=Keyhole%20server&description=Serves%20read-only%20Keyhole%20links&url=https%3A%2F%2Fgithub.com%2Fishaan2006%2Fkeyhole&public=false&webhook_active=false&contents=read>

   It asks only for **Repository permissions → Contents: Read-only** (Metadata: Read-only comes with it), has no webhook, and can only be installed on your account. For an organization, use `https://github.com/organizations/ORG/settings/apps/new` with the same query. Click **Create GitHub App**.
2. On the App's page, note the **App ID** near the top. Under **Private keys**, choose **Generate a private key**. GitHub downloads a file named like `keyhole-server.2026-12-08.private-key.pem`.
3. In the App's sidebar, choose **Install App**, then your account, then **Only select repositories**, and pick the repos you want to share. To share another repo later, add it to this installation.

<details>
<summary>Prefer a personal token instead?</summary>

Create a [fine-grained token](https://github.com/settings/personal-access-tokens/new) with **Contents: Read-only**, **Only select repositories**, and the repos you want to share. In step 2, run `npx wrangler secret put GITHUB_TOKEN` instead of the two `GITHUB_APP_…` lines. It works the same, but the token lasts until it expires (up to a year) and reads every repo you gave it. You can [switch to an App later](#switch-from-a-personal-token-to-a-github-app).

</details>

**2. Deploy the Worker.**

```bash
cd worker
npx wrangler login
npx wrangler kv namespace create LINKS    # prints an id
```

Open `worker/wrangler.toml`. Replace `REPLACE_WITH_YOUR_KV_NAMESPACE_ID` with that id, and set `ALLOWED_ORIGINS` to your Keyhole site's origin, for example `https://you.github.io` (no path). Then:

```bash
npx wrangler secret put GITHUB_APP_ID      # type the App ID from step 1
ls ~/Downloads/*.private-key.pem           # find the key's exact file name
npx wrangler secret put GITHUB_APP_PRIVATE_KEY < ~/Downloads/keyhole-server.2026-12-08.private-key.pem   # use your file name
openssl rand -base64 32 | pbcopy           # makes an admin key and copies it without printing it (Linux: xclip -sel c)
npx wrangler secret put ADMIN_KEY          # paste the admin key, then save it in your password manager
npx wrangler deploy                        # prints https://keyhole-server.<subdomain>.workers.dev
```

On your first deploy, Wrangler may ask you to register a `workers.dev` subdomain. Any name works; it becomes part of the Worker's URL. Once the server works (step 4), move the `.pem` file into your password manager or delete it. If you lose it, generate a new key on the App's page.

**3. Point your Keyhole site at it.** In your Keyhole repository on GitHub, open **Settings → Secrets and variables → Actions → Variables**. Add `KEYHOLE_SERVER_URL` with the Worker URL from step 2, then re-run the **Test and deploy** workflow (or push to `main`). The build adds that URL, and only that URL, to the page's Content Security Policy.

**4. Create links.** Open `https://you.github.io/keyhole/#/server`, enter your admin key and connect. The page should say the server uses a GitHub App. Create a link and open it in a private window to check it. The same page lists your active links with their view counts, and revokes them.

**Updating.** After pulling a new Keyhole version, compare your `wrangler.toml` with the one in the repository (new settings such as `[[ratelimits]]` appear there), then run `npx wrangler deploy` in `worker/` again so the Worker matches the site.

## Limit what a link shows

- **Lock to a branch.** The viewer sees that branch and the commits in its history, and nothing else. The Worker checks each requested commit with GitHub's compare API (cached for an hour) and lists only that branch.
- **Limit to a folder or file.** The Worker filters the file tree down to that path (plus the folders above it, so viewers can navigate), removes other files from commit diffs, limits history to the path, and serves a file's contents only after finding its SHA inside the path in the requested revision's tree.

Both can be combined. A blob shared by an in-scope and an out-of-scope file is served, since the bytes are identical.

## View counts

Each time a link is opened, the Worker adds one to a counter in KV and shows it on `#/server`. Counts are approximate: KV is eventually consistent, and Cloudflare's free plan allows 1,000 KV writes a day, so a heavily viewed server may want the paid plan.

## Switch from a personal token to a GitHub App

If your server already runs on `GITHUB_TOKEN`, `#/server` says so after you connect. To switch:

1. Run `npm run setup:server` and answer yes to creating a GitHub App; it offers to remove the old token at the end. Or, by hand: do step 1 of the [manual setup](#manual-setup-about-15-minutes): create the App, generate its key, and install it on the repos your links use.
2. In `worker/`, run the `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` lines from step 2, then `npx wrangler deploy`. If both credentials are set, the App wins, so your links switch over immediately.
3. Reconnect on `#/server` and open one of your links. If it says the App "isn't installed" on a repository, add that repository to the App's installation.
4. Clean up: run `npx wrangler secret delete GITHUB_TOKEN`, delete the token at <https://github.com/settings/personal-access-tokens>, and put the `.pem` file in your password manager or delete it.

To revoke the server's access to everything at once, delete the App's private key on GitHub or suspend the installation.

## Troubleshooting

| Message | Fix |
|---|---|
| `KV namespace 'REPLACE_WITH_YOUR_KV_NAMESPACE_ID' is not valid` | Put the id from `npx wrangler kv namespace create LINKS` into `wrangler.toml`. |
| `You need to register a workers.dev subdomain` | Answer yes and pick any name. |
| `no such file or directory` after `secret put … <` | The `.pem` path is wrong. Run `ls ~/Downloads/*.private-key.pem` and use the exact name. |
| "The Keyhole GitHub App isn't installed on owner/repo" | Add that repository to the App's installation (App page → **Install App** → the gear icon). |
| "GitHub rejected the App's credentials" | `GITHUB_APP_ID` or `GITHUB_APP_PRIVATE_KEY` is wrong, or the key was deleted. Set both again. |
| "The GitHub App needs the repository permission Contents: Read-only" | In the App's settings, set **Repository permissions → Contents** to **Read-only**, then accept the new permission on the installation. |
| "This Keyhole site isn't allowed to use this server" | `ALLOWED_ORIGINS` in `wrangler.toml` must be your site's origin exactly (`https://you.github.io`, no trailing slash), then deploy again. |
| "GITHUB_APP_PRIVATE_KEY isn't a PEM private key" | Set it again from the file with `< path/to/key.pem`, rather than pasting it at the prompt. |
| "This copy of Keyhole isn't connected to a server yet" | `KEYHOLE_SERVER_URL` isn't set, or the site wasn't rebuilt after setting it. |

## How it's protected

- **No token in responses.** The Worker rebuilds every GitHub URL from the stored link record, so a viewer can't reach other repositories, other GitHub endpoints, or anything outside `api.github.com`.
- **Short-lived, narrow credentials (GitHub App).** Each request uses a token minted for that link's repository alone, with only Contents: Read, that expires within an hour. The App's private key only signs 10-minute JWTs sent to `api.github.com`.
- **Link IDs are unguessable.** Each ID is 128 random bits. Unknown, revoked and expired links all return the same response.
- **Admin actions need the admin key.** It's compared in constant time and must be at least 24 characters. The `#/server` page keeps it in memory only.
- **Other websites are refused.** Browser requests from origins not listed in `ALLOWED_ORIGINS` get a 403.
- **The site's lock stays strict.** The CSP allows `api.github.com` plus exactly the server URLs set at build time.
- **One link can't drain the token.** Each link may make 120 requests a minute (`[[ratelimits]]` in `wrangler.toml`) and 1,500 an hour (`LINK_REQUESTS_PER_HOUR`). Past that the Worker answers 429 with `Retry-After`, and the viewer waits and retries, so a big ZIP download slows down instead of failing. Both limits are approximate: Cloudflare counts per location, and the hourly count is kept per Worker instance.

### What a server link doesn't change

- Without a branch or folder limit, a viewer can read the whole repository the link names, including every branch and its history, until you revoke the link.
- Your Worker is now part of what you trust. Anyone who can change it, or read its secrets in Cloudflare, can use the token or the App's key.
- All links on one server share the GitHub rate limit of 5,000 requests per hour (with a personal token; a GitHub App gets its own 5,000 per installation). The per-link limits stop one link from using it all, not several links together.
- On a folder or file link, commit messages of commits that touch the folder are shown in full, even if those commits also changed other files.

## Run it locally

`worker/src/index.ts` exports `handle(request, env)`, a plain `fetch`-style function. The tests in `tests/worker.test.ts` and `tests/github-app.test.ts` run it with an in-memory store and a fake GitHub, and the browser tests in `e2e/` run it behind the real site. To try the whole flow, put `ADMIN_KEY=…` and either `GITHUB_TOKEN=…` or `GITHUB_APP_ID=…` and `GITHUB_APP_PRIVATE_KEY="…"` (the key on one line, with `\n` for line breaks) in `worker/.dev.vars` (git ignores it), run `npx wrangler dev` in `worker/`, then build Keyhole with `KEYHOLE_SERVERS=http://localhost:8787 npm run build`. Add `http://localhost:4173` to `ALLOWED_ORIGINS` and run `npm run preview`.
