#!/usr/bin/env node
// Guided setup for a Keyhole server: `npm run setup:server`.
// Safe to run again: it skips what's already done, so it also updates and repairs a server.
// No secret is printed, written to disk, or passed on a command line.
import { spawn, spawnSync } from "node:child_process";
import { createSign, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import {
  createAppFromManifest, originOf, pagesSite, parseGitHubRemote, parseKvId, parseWorkerUrl, tomlStatus, updateToml,
} from "./setup-lib.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WORKER = join(ROOT, "worker");
const TOML = join(WORKER, "wrangler.toml");
const argv = new Set(process.argv.slice(2));
const CHECK = argv.has("--check");
const WIN = process.platform === "win32";

if (argv.has("--help") || argv.has("-h")) {
  console.log(`Set up, update or check your Keyhole server.

  npm run setup:server                 set up, or finish what's missing
  npm run setup:server -- --check      only report what's done and what isn't
  npm run setup:server -- --new-admin-key   replace the admin key
  npm run setup:server -- --new-app    create a new GitHub App and switch to it

Guide: docs/SERVER.md`);
  process.exit(0);
}

const tty = process.stdout.isTTY;
const paint = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = paint(1), dim = paint(2), green = paint(32), yellow = paint(33), red = paint(31);
const ok = (m) => console.log(`  ${green("✓")} ${m}`);
const todo = (m) => console.log(`  ${yellow("•")} ${m}`);
const note = (m) => console.log(`    ${dim(m)}`);
let stepNo = 0;
const step = (title) => console.log(`\n${bold(`${++stepNo}. ${title}`)}`);
class Stop extends Error {}
const stop = (m) => { throw new Stop(m); };

// One reader per question, closed right after, so Wrangler gets the keyboard to itself when it asks something.
async function prompt(text) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return await rl.question(text); } finally { rl.close(); }
}
async function ask(question, fallback) {
  const a = (await prompt(`  ${question}${fallback ? dim(` [${fallback}]`) : ""}: `)).trim();
  return a || fallback || "";
}
async function yes(question, dflt = true) {
  const a = (await prompt(`  ${question} ${dim(dflt ? "[Y/n]" : "[y/N]")} `)).trim().toLowerCase();
  return a ? a.startsWith("y") : dflt;
}
const pause = (m) => prompt(`  ${m} ${dim("(press Enter)")} `);

// ---- running tools ----------------------------------------------------------------------------

const npx = WIN ? "npx.cmd" : "npx";
/** Run wrangler quietly; secrets go in through stdin, never as arguments. */
function wrangler(args, input) {
  const r = spawnSync(npx, ["--yes", "wrangler", ...args], { cwd: WORKER, input, encoding: "utf8", shell: WIN, env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}
/** Run wrangler in the foreground (it may ask questions), keeping a copy of what it prints. */
function wranglerLive(args) {
  return new Promise((resolve) => {
    let out = "";
    const p = spawn(npx, ["--yes", "wrangler", ...args], { cwd: WORKER, stdio: ["inherit", "pipe", "inherit"], shell: WIN });
    p.stdout.on("data", (d) => { out += d; process.stdout.write(d); });
    p.on("close", (code) => resolve({ ok: code === 0, out }));
  });
}
function tool(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8", shell: false });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), missing: r.error?.code === "ENOENT" };
}
function openUrl(url) {
  console.log(`    ${dim("Opening")} ${url}`);
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : WIN ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => note("Open that address in your browser.")).unref();
}
function copyToClipboard(text) {
  const tries = process.platform === "darwin" ? [["pbcopy", []]] : WIN ? [["clip", []]] : [["wl-copy", []], ["xclip", ["-selection", "clipboard"]], ["xsel", ["--clipboard", "--input"]]];
  return tries.some(([cmd, args]) => spawnSync(cmd, args, { input: text }).status === 0);
}
function secretNames() {
  const r = wrangler(["secret", "list", "--format", "json"]);
  if (!r.ok) return undefined; // the Worker doesn't exist yet
  try { return new Set(JSON.parse(r.out.slice(r.out.indexOf("["))).map((s) => s.name)); } catch { return undefined; }
}
function putSecret(name, value) {
  const r = wrangler(["secret", "put", name], value);
  if (!r.ok) stop(`Couldn't save ${name}:\n${r.out.trim()}`);
}

/** A 10-minute JWT for the new App, to check where it's installed. */
function appJwt(id, pem) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iat: now - 60, exp: now + 540, iss: id })}`;
  return `${body}.${createSign("RSA-SHA256").update(body).sign(pem).toString("base64url")}`;
}
async function installedRepos(id, pem) {
  const gh = (path, auth) => fetch(`https://api.github.com${path}`, { headers: { Accept: "application/vnd.github+json", "User-Agent": "keyhole-setup", Authorization: `Bearer ${auth}` } });
  const installs = await (await gh("/app/installations", appJwt(id, pem))).json();
  if (!Array.isArray(installs) || !installs.length) return [];
  const names = [];
  for (const inst of installs) {
    const tok = await (await fetch(`https://api.github.com/app/installations/${inst.id}/access_tokens`, { method: "POST", headers: { Accept: "application/vnd.github+json", "User-Agent": "keyhole-setup", Authorization: `Bearer ${appJwt(id, pem)}` } })).json();
    if (!tok.token) continue;
    const list = await (await gh("/installation/repositories?per_page=100", tok.token)).json();
    names.push(...(list.repositories ?? []).map((r) => r.full_name));
  }
  return names;
}

// ---- the steps --------------------------------------------------------------------------------

async function main() {
  console.log(bold(CHECK ? "Keyhole server check" : "Keyhole server setup"));
  console.log(dim(CHECK ? "Nothing will be changed." : "About 5 minutes. Run it again any time: it skips what's done."));
  if (Number(process.versions.node.split(".")[0]) < 22) stop(`Node 22 or newer is needed (you have ${process.versions.node}).`);

  // 1. Which Keyhole site the server is for.
  step("Your Keyhole site");
  const remote = parseGitHubRemote(tool("git", ["-C", ROOT, "remote", "get-url", "origin"]).out);
  const guess = remote && pagesSite(remote.owner, remote.repo).url;
  let siteUrl = CHECK ? guess : await ask("Address of your Keyhole site", guess);
  if (!siteUrl) stop("Keyhole needs the address of your Keyhole site, for example https://you.github.io/keyhole/.");
  if (!siteUrl.endsWith("/")) siteUrl += "/";
  let origin;
  try { origin = originOf(siteUrl); } catch (e) { stop(e.message); }
  ok(`${siteUrl}${remote ? dim(`  (from ${remote.owner}/${remote.repo})`) : ""}`);

  // 2. Cloudflare account.
  step("Cloudflare account");
  const who = wrangler(["whoami"]);
  if (who.ok && !/not authenticated|not logged in/i.test(who.out)) ok("Signed in");
  else if (CHECK) todo("Not signed in. Run the setup without --check to sign in.");
  else {
    note("A browser window opens to sign in (a free account is enough).");
    if (!(await wranglerLive(["login"])).ok) stop("Cloudflare sign-in didn't finish. Run the setup again.");
    ok("Signed in");
  }

  // 3. wrangler.toml: link storage and the allowed site.
  step("Worker settings (worker/wrangler.toml)");
  const toml = readFileSync(TOML, "utf8");
  const status = tomlStatus(toml);
  let kvId = status.kvId;
  if (kvId) ok("Link storage (KV) is set");
  else if (CHECK) todo("Link storage (KV) isn't set yet");
  else {
    const list = wrangler(["kv", "namespace", "list"]);
    let existing;
    try { existing = JSON.parse(list.out.slice(list.out.indexOf("["))).find((n) => n.title === "LINKS" || n.title.endsWith("-LINKS")); } catch { /* none */ }
    if (existing && (await yes(`Use your existing link storage "${existing.title}"?`))) kvId = existing.id;
    else {
      const made = wrangler(["kv", "namespace", "create", "LINKS"]);
      kvId = parseKvId(made.out);
      if (!made.ok || !kvId) stop(`Couldn't create link storage:\n${made.out.trim()}`);
    }
    ok("Link storage (KV) created");
  }
  if (status.origins.includes(origin)) ok(`Allows ${origin}`);
  else if (CHECK) todo(`ALLOWED_ORIGINS doesn't include ${origin}`);
  if (!CHECK) {
    const next = updateToml(toml, { kvId, origin });
    if (next !== toml) {
      writeFileSync(TOML, next);
      if (!status.origins.includes(origin)) ok(`Allows ${origin}`);
      note("Saved. These two values aren't secret; you can commit them to your fork.");
    }
  }

  // 4. Deploy, which also creates the Worker the first time.
  step("Deploy the Worker");
  let workerUrl;
  if (CHECK) {
    const secrets = secretNames();
    secrets ? ok("The Worker exists") : todo("The Worker isn't deployed yet");
  } else {
    note("If Wrangler asks you to register a workers.dev subdomain, answer yes and pick any name.");
    const r = await wranglerLive(["deploy"]);
    if (!r.ok) stop("The deploy failed; the message above says why. Fix it and run the setup again.");
    workerUrl = parseWorkerUrl(r.out) ?? (await ask("Paste the https://….workers.dev address Wrangler printed"));
    ok(`Deployed: ${workerUrl}`);
  }

  const secrets = secretNames() ?? new Set();

  // 5. Admin key.
  step("Admin key");
  let adminKey;
  if (secrets.has("ADMIN_KEY") && !argv.has("--new-admin-key")) ok("Set (to replace it: npm run setup:server -- --new-admin-key)");
  else if (CHECK) todo("No admin key yet");
  else {
    adminKey = randomBytes(32).toString("base64url");
    putSecret("ADMIN_KEY", adminKey);
    ok(secrets.has("ADMIN_KEY") ? "Replaced. The old key no longer works." : "Created");
    if (copyToClipboard(adminKey)) {
      note("It's on your clipboard. Paste it into your password manager now; Keyhole can't show it again.");
      await pause("Saved it?");
      copyToClipboard(" ");
    } else if (await yes("No clipboard tool found. Print the key here so you can save it?", false)) {
      console.log(`\n    ${adminKey}\n`);
      await pause("Saved it? Then clear your terminal.");
    } else note("Run the setup again with --new-admin-key when you can save it.");
  }

  // 6. GitHub credential.
  step("GitHub access");
  const hasApp = secrets.has("GITHUB_APP_ID") && secrets.has("GITHUB_APP_PRIVATE_KEY");
  if (hasApp && !argv.has("--new-app")) ok("Uses a GitHub App (one-hour tokens, one repository each)");
  else if (CHECK) todo(secrets.has("GITHUB_TOKEN") ? "Uses a personal token. Run the setup to switch to a GitHub App." : "No GitHub access yet");
  else if (await yes("Create a GitHub App for the server? (recommended)")) {
    const orgAns = await ask("Create it under an organization? Type its name, or press Enter for your own account", "");
    note("Your browser opens GitHub with the App filled in. Click Create GitHub App.");
    const app = await createAppFromManifest({ owner: remote?.owner ?? "server", siteUrl, org: orgAns || undefined, open: async (u) => openUrl(u) });
    putSecret("GITHUB_APP_ID", app.id);
    putSecret("GITHUB_APP_PRIVATE_KEY", app.pem);
    ok(`Created ${app.slug} and gave its key to the Worker (it was never saved on this computer)`);
    note("Now choose which repositories it may read: pick \"Only select repositories\".");
    openUrl(`${app.htmlUrl}/installations/new`);
    await pause("Installed it?");
    try {
      const repos = await installedRepos(app.id, app.pem);
      repos.length ? ok(`Can read: ${repos.join(", ")}`) : todo(`Not installed anywhere yet. Install it from ${app.htmlUrl}/installations/new`);
    } catch { note(`Couldn't check the installation. Check it at ${app.htmlUrl}/installations/new`); }
  } else if (!secrets.has("GITHUB_TOKEN")) {
    note("Create a fine-grained token with Contents: Read-only for the repos you'll share, then paste it at Wrangler's prompt.");
    openUrl("https://github.com/settings/personal-access-tokens/new");
    if (!(await wranglerLive(["secret", "put", "GITHUB_TOKEN"])).ok) stop("Saving the token failed. Run the setup again.");
    ok("Uses a personal token");
  } else ok("Keeps using the personal token");

  const nowSecrets = CHECK ? secrets : (secretNames() ?? secrets);
  if (nowSecrets.has("GITHUB_TOKEN") && nowSecrets.has("GITHUB_APP_ID")) {
    if (CHECK) todo("An old personal token is still stored; the App is used instead. Run the setup to remove it.");
    else if (await yes("The App replaces your old personal token. Remove the token from the server?")) {
      await wranglerLive(["secret", "delete", "GITHUB_TOKEN"]);
      note("Also delete it on GitHub so it can't be used anywhere:");
      openUrl("https://github.com/settings/personal-access-tokens");
    }
  }

  // 7. The site's build has to know the server's address.
  step("Connect your site to the server");
  const repoName = remote && `${remote.owner}/${remote.repo}`;
  const ghOk = remote && tool("gh", ["auth", "status"]).ok;
  let current;
  if (ghOk) {
    const vars = tool("gh", ["variable", "list", "--repo", repoName, "--json", "name,value"]);
    try { current = JSON.parse(vars.out).find((v) => v.name === "KEYHOLE_SERVER_URL")?.value; } catch { /* no access */ }
    if (!workerUrl) workerUrl = current;
  }
  if (!workerUrl) todo("Deploy first to learn the Worker's address.");
  else if (current === workerUrl) ok(`${repoName} builds with KEYHOLE_SERVER_URL=${workerUrl}`);
  else if (CHECK) todo(`Set the repository variable KEYHOLE_SERVER_URL to ${workerUrl}`);
  else if (ghOk && (await yes(`Set KEYHOLE_SERVER_URL on ${repoName} and redeploy the site?`))) {
    if (!tool("gh", ["variable", "set", "KEYHOLE_SERVER_URL", "--repo", repoName, "--body", workerUrl]).ok) stop("Couldn't set the variable. Set it by hand (see docs/SERVER.md, step 3).");
    const pages = spawnSync("gh", ["api", `repos/${repoName}/pages`], { encoding: "utf8" });
    if (pages.status !== 0 && (await yes("GitHub Pages isn't on for this repository yet. Turn it on (deploying from GitHub Actions)?"))) {
      tool("gh", ["api", "-X", "POST", `repos/${repoName}/pages`, "-f", "build_type=workflow"]);
    }
    tool("gh", ["workflow", "run", "deploy.yml", "--repo", repoName, "--ref", "main"]).ok
      ? ok("Variable set; the site is rebuilding (about 2 minutes)")
      : todo("Variable set. Push to main or re-run the Test and deploy workflow to rebuild the site.");
  } else {
    todo(`Add a repository variable KEYHOLE_SERVER_URL = ${workerUrl}, then re-run the Test and deploy workflow.`);
    if (repoName) openUrl(`https://github.com/${repoName}/settings/variables/actions/new`);
  }

  // 8. Is it answering?
  step("Check the server");
  if (!workerUrl) todo("Skipped: no Worker address yet.");
  else {
    let res;
    for (let i = 0; i < 12; i++) {
      res = await fetch(`${workerUrl}/admin/status`, { headers: adminKey ? { Authorization: `Bearer ${adminKey}` } : {} }).catch(() => undefined);
      if (res && res.status !== 404) break;
      if (i === 0) note("Waiting for the new address to come online…");
      await new Promise((r) => setTimeout(r, 5000));
    }
    if (!res) todo("Not reachable yet. A new workers.dev address can take a few minutes; run --check later.");
    else if (res.status === 401) ok("Online");
    else if (res.ok) {
      const { auth } = await res.json();
      auth === "app" ? ok("Online, using the GitHub App") : auth === "token" ? ok("Online, using a personal token") : todo("Online, but it has no GitHub access yet");
    } else todo(`Answered ${res.status}. Run the setup again, or see Troubleshooting in docs/SERVER.md.`);
  }

  console.log(`\n${bold(CHECK ? "Done." : "All set.")} Create links at ${siteUrl}#/server with your admin key.`);
  if (!CHECK && (await yes("Open that page now?"))) openUrl(`${siteUrl}#/server`);
}

main()
  .catch((e) => {
    console.error(`\n${red("Stopped:")} ${e instanceof Stop ? e.message : e?.stack ?? e}`);
    process.exitCode = 1;
  });
