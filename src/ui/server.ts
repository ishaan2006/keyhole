import { copyText, h, relativeTime } from "../dom";
import { encodeServerShare, normalizeServerUrl, shareHash } from "../link";
import { brand, notice, REPO, REPO_URL, SERVERS, spinner } from "./common";
import { field, parseRepoInput } from "./create";
import { themeToggle } from "./theme";

interface ServerLink {
  id: string;
  owner: string;
  repo: string;
  ref?: string;
  lockRef?: boolean;
  path?: string;
  label?: string;
  createdAt: number;
  expiresAt?: number;
  views?: number;
}

class ServerError extends Error {}

/** Step-by-step setup of a new server, built around `npm run setup:server`. */
function setupGuide(open: boolean, docs: HTMLElement): HTMLDetailsElement {
  const user = h("input", { id: "setup-user", type: "text", autocomplete: "off", spellcheck: "false", placeholder: "your-username" });
  const repoName = REPO.split("/")[1] ?? "keyhole";
  const commands = () => {
    const who = user.value.trim().replace(/[^\w-]/g, "") || "YOUR-USERNAME";
    return `git clone https://github.com/${who}/${repoName}.git\ncd ${repoName}\nnpm install\nnpm run setup:server`;
  };
  const code = h("code", null, commands());
  const copy = h("button", { type: "button", class: "btn copy-cmd" }, "Copy");
  copy.addEventListener("click", async () => {
    copy.textContent = (await copyText(commands())) ? "Copied" : "Select and copy";
    setTimeout(() => (copy.textContent = "Copy"), 2000);
  });
  user.addEventListener("input", () => (code.textContent = commands()));
  const ext = (href: string, text: string) => h("a", { href, target: "_blank", rel: "noopener noreferrer" }, text);
  const details = h("details", { class: "setup-guide" },
    h("summary", null, open ? "Set up your Keyhole server" : "Set up your own Keyhole server"),
    h("p", { class: "muted small" }, "You need Git, ", ext("https://nodejs.org/", "Node 22 or newer"), " and a free ", ext("https://dash.cloudflare.com/sign-up", "Cloudflare account"), ". With the ", ext("https://cli.github.com/", "GitHub CLI"), " signed in, the setup also connects your site for you."),
    h("ol", { class: "steps" },
      h("li", null, h("strong", null, "Get your own copy of Keyhole. "), ext(`${REPO_URL}/fork`, "Fork it"), ", then in your fork open ", h("strong", null, "Settings → Pages"), " and set ", h("strong", null, "Source"), " to ", h("strong", null, "GitHub Actions"), ". Your copy goes live at ", h("code", null, "https://<you>.github.io/" + repoName + "/"), "."),
      h("li", null, h("strong", null, "Run the setup in a terminal. "),
        field("Your GitHub username", user),
        h("div", { class: "cmd" }, h("pre", null, code), copy)),
      h("li", null, h("strong", null, "Answer its questions. "), "It opens your browser twice: once to sign in to Cloudflare, and once to create a GitHub App that can only read the repositories you pick. The App's key goes straight to your server; it's never shown or saved on your computer. It finishes by copying your new admin key to the clipboard, for your password manager."),
      h("li", null, h("strong", null, "Open ", h("code", null, "#/server"), " on your copy"), " and connect with the admin key."),
    ),
    h("p", { class: "muted small" }, "Run ", h("code", null, "npm run setup:server -- --check"), " any time to see what's set up, or run the setup again to finish or repair it. Prefer doing it by hand? ", docs, "."),
  );
  details.open = open;
  return details;
}

/** GitHub's App registration form, pre-filled with the only permission Keyhole needs (docs/SERVER.md). */
function newAppUrl(): string {
  const q = new URLSearchParams({
    name: `Keyhole ${REPO.split("/")[0]}`.slice(0, 34),
    description: "Serves read-only Keyhole links",
    url: location.origin + location.pathname,
    public: "false",
    webhook_active: "false",
    contents: "read",
  });
  return `https://github.com/settings/apps/new?${q}`;
}

/** Owner page for a Keyhole server: links hold only an ID, and the GitHub credential stays on the server. */
export function renderServer(root: HTMLElement): void {
  document.title = "Share through your server · Keyhole";
  const docs = h("a", { href: `${REPO_URL}/blob/main/docs/SERVER.md`, target: "_blank", rel: "noopener noreferrer" }, "Follow the manual guide");

  const main = h("main", { class: "page create" },
    h("h1", null, "Share without the token in the link"),
    h("p", { class: "lede" }, "Your Keyhole server keeps the GitHub credential. Each link carries only a random ID, so viewers never see a token, and you can revoke one link without breaking the others."),
  );
  root.append(h("header", { class: "topbar" }, brand(), themeToggle()), main);

  if (!SERVERS.length) {
    main.append(notice("info", "This copy of Keyhole isn't connected to a server yet. Set one up below (about 5 minutes), or ", h("a", { href: "#/new" }, "create a regular share link"), " instead."),
      setupGuide(true, docs));
    return;
  }

  const serverSelect = h("select", { id: "server" }, ...SERVERS.map((s) => h("option", { value: s }, s)));
  const keyInput = h("input", { id: "admin-key", type: "password", autocomplete: "off", spellcheck: "false", placeholder: "Your server's ADMIN_KEY" });
  const connectBtn = h("button", { type: "button", class: "btn btn-primary" }, "Connect");
  const connectOut = h("div", { "aria-live": "polite" });
  const manage = h("div", { hidden: true });

  let server = "";
  let adminKey = ""; // held in memory only, like share tokens

  async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(server + path, {
        method,
        headers: { Authorization: `Bearer ${adminKey}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
    } catch {
      throw new ServerError("Could not reach the server. Check the URL, and that its ALLOWED_ORIGINS includes " + location.origin + ".");
    }
    if (res.status === 204) return undefined as T;
    const data = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) throw new ServerError(data.message ?? `The server returned an error (${res.status}).`);
    return data as T;
  }

  const linkUrl = (id: string) => `${location.origin}${location.pathname}${shareHash(encodeServerShare({ server, id }))}`;

  function copyButton(url: string, label = "Copy link") {
    const btn = h("button", { type: "button", class: "btn btn-sm" }, label);
    btn.addEventListener("click", async () => {
      btn.textContent = (await copyText(url)) ? "Copied" : "Copy failed";
      setTimeout(() => (btn.textContent = label), 2000);
    });
    return btn;
  }

  // ---- create ----
  const repoInput = h("input", { id: "srv-repo", type: "text", placeholder: "owner/repo", autocomplete: "off", spellcheck: "false" });
  const refInput = h("input", { id: "srv-ref", type: "text", placeholder: "Default branch", autocomplete: "off", spellcheck: "false" });
  const labelInput = h("input", { id: "srv-label", type: "text", maxlength: "120", placeholder: "e.g. For the hiring team" });
  const pathInput = h("input", { id: "srv-path", type: "text", placeholder: "Whole repository", autocomplete: "off", spellcheck: "false" });
  const lockInput = h("input", { id: "srv-lock", type: "checkbox" });
  const daysSelect = h("select", { id: "srv-days" },
    ...[7, 30, 90, 366].map((d) => h("option", { value: String(d), selected: d === 30 }, `${d} days`)),
    h("option", { value: "" }, "Never (revoke by hand)"));
  const createBtn = h("button", { type: "button", class: "btn btn-primary" }, "Create link");
  const createOut = h("div", { "aria-live": "polite" });

  createBtn.addEventListener("click", async () => {
    const parsed = parseRepoInput(repoInput.value);
    if (!parsed) {
      createOut.replaceChildren(notice("error", "Enter the repository as owner/repo."));
      return;
    }
    createBtn.disabled = true;
    createOut.replaceChildren(spinner("Checking that the server can read this repository"));
    try {
      const link = await api<ServerLink>("POST", "/admin/links", {
        owner: parsed.owner,
        repo: parsed.repo,
        ...(refInput.value.trim() ? { ref: refInput.value.trim() } : {}),
        ...(labelInput.value.trim() ? { label: labelInput.value.trim() } : {}),
        ...(pathInput.value.trim().replace(/^\/+|\/+$/g, "") ? { path: pathInput.value.trim().replace(/^\/+|\/+$/g, "") } : {}),
        ...(lockInput.checked ? { lockRef: true } : {}),
        ...(daysSelect.value ? { expiresInDays: Number(daysSelect.value) } : {}),
      });
      const url = linkUrl(link.id);
      const out = h("input", { type: "text", readonly: true, value: url, class: "link-out", "aria-label": "Share link" });
      out.addEventListener("focus", () => out.select());
      createOut.replaceChildren(
        notice("ok", "Link created. It contains no token. Anyone with it can read this repository until it expires or you revoke it below."),
        h("div", { class: "link-row" }, out, copyButton(url), h("a", { href: url, target: "_blank", rel: "noopener", class: "btn" }, "Open")),
      );
      await refresh();
    } catch (e) {
      createOut.replaceChildren(notice("error", e instanceof Error ? e.message : String(e)));
    } finally {
      createBtn.disabled = false;
    }
  });

  // ---- list and revoke ----
  const listHost = h("div");
  async function refresh() {
    listHost.replaceChildren(spinner("Loading links"));
    try {
      const { links } = await api<{ links: ServerLink[] }>("GET", "/admin/links");
      if (!links.length) {
        listHost.replaceChildren(h("p", { class: "muted" }, "No active links."));
        return;
      }
      listHost.replaceChildren(h("table", { class: "listing server-links" }, h("tbody", null, ...links.map(row))));
    } catch (e) {
      listHost.replaceChildren(notice("error", e instanceof Error ? e.message : String(e)));
    }
  }
  function row(link: ServerLink) {
    const revoke = h("button", { type: "button", class: "btn btn-sm" }, "Revoke");
    revoke.addEventListener("click", async () => {
      if (revoke.dataset.confirm !== "1") {
        revoke.dataset.confirm = "1";
        revoke.textContent = "Click again to revoke";
        setTimeout(() => { delete revoke.dataset.confirm; revoke.textContent = "Revoke"; }, 4000);
        return;
      }
      revoke.disabled = true;
      try {
        await api("DELETE", `/admin/links/${link.id}`);
        await refresh();
      } catch (e) {
        revoke.replaceWith(notice("error", e instanceof Error ? e.message : String(e)));
      }
    });
    return h("tr", null,
      h("td", null, h("strong", null, link.label ?? `${link.owner}/${link.repo}`),
        h("div", { class: "muted small" }, [
          `${link.owner}/${link.repo}`,
          link.ref ? (link.lockRef ? `${link.ref} only` : link.ref) : "",
          link.path ? `only ${link.path}` : "",
          `made ${relativeTime(link.createdAt)}`,
          link.expiresAt ? `expires ${relativeTime(link.expiresAt)}` : "no expiry",
          `${link.views ?? 0} ${link.views === 1 ? "view" : "views"}`,
        ].filter(Boolean).join(" · "))),
      h("td", { class: "size" }, copyButton(linkUrl(link.id)), " ", revoke),
    );
  }

  connectBtn.addEventListener("click", async () => {
    try {
      server = normalizeServerUrl(serverSelect.value);
    } catch (e) {
      connectOut.replaceChildren(notice("error", e instanceof Error ? e.message : String(e)));
      return;
    }
    adminKey = keyInput.value;
    connectBtn.disabled = true;
    connectOut.replaceChildren(spinner("Connecting"));
    try {
      await api("GET", "/admin/links");
      // Older servers don't have /admin/status; treat that as a personal token.
      const { auth } = await api<{ auth: "app" | "token" | "none" }>("GET", "/admin/status").catch(() => ({ auth: "token" as const }));
      const guide = h("span", null,
        h("a", { href: `${REPO_URL}/blob/main/docs/SERVER.md#switch-from-a-personal-token-to-a-github-app`, target: "_blank", rel: "noopener noreferrer" }, "switch to a GitHub App"),
        " (", h("a", { href: newAppUrl(), target: "_blank", rel: "noopener noreferrer" }, "create one"), ")");
      connectOut.replaceChildren(
        notice("ok", `Connected to ${new URL(server).host}.`),
        auth === "app" ? h("p", { class: "muted small" }, "This server uses a GitHub App: each request gets a token that lasts an hour and can only read that one repository.")
          : auth === "token" ? notice("info", "This server uses a personal access token, which lasts until it expires. For tokens that expire after an hour and reach one repository each, ", guide, ".")
          : notice("warn", "This server has no GitHub credential, so it can only share public repositories. To share private ones, ", guide, "."),
      );
      manage.hidden = false;
      await refresh();
    } catch (e) {
      manage.hidden = true;
      connectOut.replaceChildren(notice("error", e instanceof Error ? e.message : String(e)));
    } finally {
      connectBtn.disabled = false;
    }
  });

  manage.append(
    h("section", { class: "step" },
      h("h2", null, h("span", { class: "num" }, "2"), "Create a link"),
      h("div", { class: "grid2" }, field("Repository", repoInput), field("Open on branch (optional)", refInput)),
      h("div", { class: "grid2" }, field("Title for viewers (optional)", labelInput), field("Expires after", daysSelect)),
      field("Limit to a folder or file (optional)", pathInput, "The server serves nothing outside it: other files, their history and their diffs stay hidden."),
      h("label", { class: "tour-opt" }, lockInput, " Lock to this branch: viewers can't open other branches, only this one and its history"),
      h("div", { class: "actions" }, createBtn), createOut,
    ),
    h("section", { class: "step" },
      h("h2", null, h("span", { class: "num" }, "3"), "Your links"),
      h("p", { class: "muted small" }, "Revoking a link stops it immediately and leaves your other links working."),
      listHost,
    ),
  );

  main.append(
    h("section", { class: "step" },
      h("h2", null, h("span", { class: "num" }, "1"), "Connect to your server"),
      h("div", { class: "grid2" }, field("Server", serverSelect), field("Admin key", keyInput, "Stays in this tab's memory and is sent only to your server.")),
      h("div", { class: "actions" }, connectBtn), connectOut,
    ),
    manage,
    setupGuide(false, docs),
  );
  keyInput.addEventListener("keydown", (e) => { if (e.key === "Enter") connectBtn.click(); });
  keyInput.focus();
}
