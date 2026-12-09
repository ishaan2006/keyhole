// Pieces of `npm run setup:server` that don't touch the terminal, so tests can cover them.
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";

export const KV_PLACEHOLDER = "REPLACE_WITH_YOUR_KV_NAMESPACE_ID";
export const ORIGIN_PLACEHOLDER = "https://YOUR-GITHUB-USERNAME.github.io";

/** "owner/repo" from a GitHub remote URL (https or ssh), or undefined. */
export function parseGitHubRemote(url) {
  const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? { owner: m[1], repo: m[2] } : undefined;
}

/** Where GitHub Pages serves owner/repo. */
export function pagesSite(owner, repo) {
  const origin = `https://${owner.toLowerCase()}.github.io`;
  const isUserSite = repo.toLowerCase() === `${owner.toLowerCase()}.github.io`;
  return { origin, url: isUserSite ? `${origin}/` : `${origin}/${repo}/` };
}

/** The origin part of a site URL, refusing anything that isn't a plain https (or localhost) site. */
export function originOf(siteUrl) {
  const u = new URL(siteUrl);
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) throw new Error(`${siteUrl} must use https`);
  return u.origin;
}

/** What still needs doing in wrangler.toml. */
export function tomlStatus(toml) {
  const kv = /\bid\s*=\s*"([^"]*)"/.exec(toml)?.[1];
  const origins = /ALLOWED_ORIGINS\s*=\s*"([^"]*)"/.exec(toml)?.[1] ?? "";
  return {
    kvId: kv && kv !== KV_PLACEHOLDER ? kv : undefined,
    origins: origins.split(",").map((s) => s.trim()).filter((s) => s && s !== ORIGIN_PLACEHOLDER),
  };
}

/** wrangler.toml with the KV id and the site's origin filled in. Other origins already listed are kept. */
export function updateToml(toml, { kvId, origin }) {
  let out = toml;
  if (kvId) {
    if (!/^[0-9a-f]{32}$/.test(kvId)) throw new Error(`Unexpected KV namespace id: ${kvId}`);
    out = out.replace(/(\[\[kv_namespaces\]\][^[]*?\bid\s*=\s*")[^"]*(")/, `$1${kvId}$2`);
  }
  if (origin) {
    const { origins } = tomlStatus(out);
    const next = origins.includes(origin) ? origins : [...origins, origin];
    out = out.replace(/(ALLOWED_ORIGINS\s*=\s*")[^"]*(")/, `$1${next.join(",")}$2`);
  }
  return out;
}

/** The id Wrangler printed after creating a KV namespace. */
export function parseKvId(output) {
  return /\bid\s*=\s*"([0-9a-f]{32})"/.exec(output)?.[1] ?? /"id":\s*"([0-9a-f]{32})"/.exec(output)?.[1];
}

/** The workers.dev URL Wrangler printed after deploying. */
export function parseWorkerUrl(output) {
  return /https:\/\/[\w.-]+\.workers\.dev\b/.exec(output)?.[0];
}

/** A GitHub App that can only read repository contents, has no webhook and is private to its owner. */
export function appManifest({ owner, siteUrl, redirectUrl }) {
  return {
    name: `Keyhole ${owner}`.slice(0, 34),
    url: siteUrl,
    description: "Serves read-only Keyhole links. Each token it uses lasts an hour and reads one repository.",
    public: false,
    default_permissions: { contents: "read", metadata: "read" },
    default_events: [],
    hook_attributes: { url: siteUrl, active: false },
    redirect_url: redirectUrl,
  };
}

const esc = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (title, body) =>
  `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><meta name="referrer" content="no-referrer">` +
  `<body style="font:16px/1.5 system-ui,sans-serif;max-width:40em;margin:4em auto;padding:0 1em">${body}</body>`;

/**
 * Create a GitHub App through GitHub's manifest flow and return its id, slug and private key.
 * A one-off server on 127.0.0.1 hands the browser a form that posts the manifest to GitHub;
 * GitHub sends the browser back with a one-time code, which is exchanged for the App's key.
 * The key goes straight to the caller and is never written to disk.
 */
export async function createAppFromManifest({ owner, siteUrl, org, open, fetchImpl = fetch, timeoutMs = 15 * 60_000 }) {
  const state = randomBytes(16).toString("hex");
  let settle;
  const done = new Promise((resolve, reject) => (settle = { resolve, reject }));
  done.catch(() => {}); // it can fail while the browser step is still running; it's awaited below
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (status, html) => res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(html);
    if (url.pathname === "/") {
      const redirectUrl = `http://127.0.0.1:${server.address().port}/callback`;
      const manifest = JSON.stringify(appManifest({ owner, siteUrl, redirectUrl }));
      const action = `https://github.com/${org ? `organizations/${encodeURIComponent(org)}/` : ""}settings/apps/new?state=${state}`;
      return send(200, page("Create the Keyhole GitHub App",
        `<h1>Create the Keyhole GitHub App</h1><p>GitHub will show the App's name, which you can change, and its only permission: <b>Contents: Read-only</b>.</p>` +
        `<form id="f" method="post" action="${esc(action)}"><input type="hidden" name="manifest" value="${esc(manifest)}"><button>Continue to GitHub</button></form>` +
        `<script>document.getElementById("f").submit()</script>`));
    }
    if (url.pathname === "/callback") {
      const code = url.searchParams.get("code");
      if (url.searchParams.get("state") !== state || !code || !/^[\w-]+$/.test(code)) return send(400, page("Keyhole setup", "<p>This link doesn't match the running setup. Go back to the terminal.</p>"));
      try {
        const r = await fetchImpl(`https://api.github.com/app-manifests/${code}/conversions`, {
          method: "POST",
          headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "keyhole-setup" },
        });
        const app = await r.json();
        if (!r.ok || !app.id || !app.pem) throw new Error(`GitHub returned ${r.status}: ${app.message ?? "no App details"}`);
        send(200, page("Keyhole setup", `<h1>App created</h1><p><b>${esc(app.name ?? app.slug)}</b> is ready. Go back to the terminal to finish.</p>`));
        settle.resolve({ id: String(app.id), slug: app.slug, pem: app.pem, htmlUrl: app.html_url ?? `https://github.com/apps/${app.slug}` });
      } catch (e) {
        send(502, page("Keyhole setup", "<p>Creating the App failed. Go back to the terminal for details.</p>"));
        settle.reject(e);
      }
      return;
    }
    send(404, page("Keyhole setup", "<p>Not found.</p>"));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const timer = setTimeout(() => settle.reject(new Error("Timed out waiting for GitHub. Run the setup again.")), timeoutMs);
  try {
    await open(`http://127.0.0.1:${server.address().port}/`);
    return await done;
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections?.();
  }
}
