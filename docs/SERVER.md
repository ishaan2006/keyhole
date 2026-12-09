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

## Set it up (about 10 minutes)

You need a [Cloudflare account](https://dash.cloudflare.com/sign-up) (the free plan is enough), Node 22+, and your own Keyhole copy on GitHub Pages ([Host your own](../README.md#host-your-own-copy-free-about-2-minutes)).

**1. Give the server read access.** Use a GitHub App (recommended, see [below](#use-a-github-app-recommended)), or a [fine-grained token](https://github.com/settings/personal-access-tokens/new) with **Contents: Read-only**, **Only select repositories**, and the repos you want to share. Either way, the server can only share repos it was given.

**2. Deploy the Worker.** From your Keyhole checkout:

```bash
cd worker
npx wrangler login
npx wrangler kv namespace create LINKS        # copy the printed id into wrangler.toml
# In wrangler.toml, set ALLOWED_ORIGINS to your Keyhole site's origin, e.g. https://you.github.io
npx wrangler secret put GITHUB_TOKEN          # paste the token from step 1 (skip if you use a GitHub App)
openssl rand -base64 32                       # make an admin key and keep it in your password manager
npx wrangler secret put ADMIN_KEY             # paste that admin key
npx wrangler deploy                           # prints https://keyhole-server.<you>.workers.dev
```

**3. Point your Keyhole site at it.** In your Keyhole repository on GitHub, open **Settings → Secrets and variables → Actions → Variables**. Add `KEYHOLE_SERVER_URL` with the Worker URL from step 2, then re-run the **Test and deploy** workflow (or push to `main`). The build adds that URL, and only that URL, to the page's Content Security Policy.

**4. Create links.** Open `https://you.github.io/keyhole/#/server`, enter your admin key, and create a link. The same page lists your active links with their view counts, and revokes them.

**Updating.** After pulling a new Keyhole version, compare your `wrangler.toml` with the one in the repository (new settings such as `[[ratelimits]]` appear there), then run `npx wrangler deploy` in `worker/` again so the Worker matches the site.

## Limit what a link shows

- **Lock to a branch.** The viewer sees that branch and the commits in its history, and nothing else. The Worker checks each requested commit with GitHub's compare API (cached for an hour) and lists only that branch.
- **Limit to a folder or file.** The Worker filters the file tree down to that path (plus the folders above it, so viewers can navigate), removes other files from commit diffs, limits history to the path, and serves a file's contents only after finding its SHA inside the path in the requested revision's tree.

Both can be combined. A blob shared by an in-scope and an out-of-scope file is served, since the bytes are identical.

## View counts

Each time a link is opened, the Worker adds one to a counter in KV and shows it on `#/server`. Counts are approximate: KV is eventually consistent, and Cloudflare's free plan allows 1,000 KV writes a day, so a heavily viewed server may want the paid plan.

## Use a GitHub App (recommended)

A personal token lasts until it expires, up to a year, and reads every repo you gave it. With a GitHub App, the Worker holds the App's private key and asks GitHub for a new token per repository as needed. Each token **expires after one hour**, **can read only the one repository** a request is for, and has **only Contents: Read**. If the Worker's secrets ever leaked, you'd revoke the key in one click and lose nothing else.

**1. Create the App.** The `#/server` page links to a form pre-filled for your site. Or open this one (change the name if GitHub says it's taken, for example add your username):

<https://github.com/settings/apps/new?name=Keyhole%20server&description=Serves%20read-only%20Keyhole%20links&url=https%3A%2F%2Fgithub.com%2Fishaan2006%2Fkeyhole&public=false&webhook_active=false&contents=read>

It asks for nothing but **Repository permissions → Contents: Read-only** (Metadata: Read-only comes with it), has no webhook, and can only be installed on your account. For an organization, use `https://github.com/organizations/ORG/settings/apps/new` with the same query. Click **Create GitHub App**.

**2. Make a private key.** On the App's page, note the **App ID** near the top. Scroll to **Private keys → Generate a private key**. GitHub downloads a `.pem` file.

**3. Install it on the repos you want to share.** In the App's sidebar, choose **Install App**, then your account, then **Only select repositories**, and pick them. To share another repo later, add it here.

**4. Give the Worker the App's credentials.** In `worker/`:

```bash
npx wrangler secret put GITHUB_APP_ID                                 # type the App ID
npx wrangler secret put GITHUB_APP_PRIVATE_KEY < ~/Downloads/<app-name>.*.private-key.pem
npx wrangler secret delete GITHUB_TOKEN                               # if you used one before
npx wrangler deploy
```

Then delete the `.pem` file (or move it into your password manager), and delete the old personal token at <https://github.com/settings/personal-access-tokens>. Open `#/server` and connect: it should say the server uses a GitHub App.

If both are set, the App wins. To revoke everything at once, delete the App's private key on GitHub or suspend the installation.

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

`worker/src/index.ts` exports `handle(request, env)`, a plain `fetch`-style function. The tests in `tests/worker.test.ts` run it with an in-memory store. To try the whole flow, put `GITHUB_TOKEN=…` and `ADMIN_KEY=…` in `worker/.dev.vars` (git ignores it), run `npx wrangler dev` in `worker/`, then build Keyhole with `KEYHOLE_SERVERS=http://localhost:8787 npm run build`. Add `http://localhost:4173` to `ALLOWED_ORIGINS` and run `npm run preview`.
