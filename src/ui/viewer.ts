import { zipSync } from "fflate";
import { clear, downloadBytes, formatBytes, h, relativeTime } from "../dom";
import {
  findReadme,
  imageMime,
  isMarkdown,
  isPdf,
  isSafeArchivePath,
  languageFor,
  listDir,
  looksBinary,
  MAX_PREVIEW_BYTES,
} from "../files";
import { COMMITS_PER_PAGE, GitHubClient, GitHubError, type CommitDiff, type CommitInfo, type RepoInfo, type RepoReader, type TreeEntry } from "../github";
import { decodeServerShare, decodeShare, isEncrypted, isServerLink, LinkError, shareHash, WrongPassphraseError, type Share, type ShareView } from "../link";
import { brand, logo, notice, SERVERS, spinner } from "./common";
import { renderMarkdown } from "./markdown";
import { decodeSnapshotLink, downloadSnapshot, isSnapshotLink, openSnapshot, SnapshotReader } from "../snapshot";
import { highlightInto } from "./highlight";

import { repoTourList } from "./tour-list";
import { isTourPath } from "../tour";
import { openTourFile, tourEditor, tourReader, tourSources } from "./tours";

interface Session {
  payload: string;
  share: Share;
  client: RepoReader;
  /** What a Keyhole server limits this link to. The server enforces it; the viewer only shows it. */
  scope?: LinkScope;
  repo: RepoInfo;
  ref: string;
  branches?: string[];
  tree: TreeEntry[];
  truncated: boolean;
  byPath: Map<string, TreeEntry>;
  commit?: CommitInfo;
  expanded: Set<string>;
}

let session: Session | undefined;
const blobUrls: string[] = [];

function revokeBlobUrls() {
  while (blobUrls.length) URL.revokeObjectURL(blobUrls.pop()!);
}

function blobUrl(bytes: Uint8Array, type: string): string {
  const u = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  blobUrls.push(u);
  return u;
}

/** Entry point for `#/s/<payload>/<path>`. */
export async function renderShare(root: HTMLElement, payload: string, path: string, routeRef?: string, tourNumber?: number, view?: ShareView): Promise<void> {
  if (session?.payload === payload) {
    if (routeRef && routeRef !== session.ref) session = await loadRef(session, routeRef);
    renderShell(root, session, path, tourNumber, view);
    return;
  }
  session = undefined;
  document.title = "Shared repository · Keyhole";

  let share: Share;
  let client: RepoReader | undefined;
  let scope: LinkScope | undefined;
  try {
    if (isServerLink(payload)) ({ share, client, scope } = await openServerLink(payload));
    else if (isSnapshotLink(payload)) ({ share, client, scope } = await openSnapshotLink(root, payload));
    else share = isEncrypted(payload) ? await askPassphrase(root, payload) : await decodeShare(payload);
  } catch (e) {
    return fatal(root, e instanceof Error ? e.message : String(e));
  }

  clear(root);
  root.append(h("header", { class: "topbar" }, brand()), h("main", { class: "page" }, spinner(`Opening ${share.owner}/${share.repo}`)));

  try {
    client ??= new GitHubClient(share.token, share.owner, share.repo);
    const repo = await client.getRepo();
    const ref = routeRef || share.ref || repo.defaultBranch;
    session = await loadRef({ payload, share, client, scope, repo, ref, tree: [], truncated: false, byPath: new Map(), expanded: new Set() }, ref);
    // A folder or file link opens on what it shares.
    if (!path && !view && tourNumber === undefined && scope?.path && session.byPath.has(scope.path)) path = scope.path;
    renderShell(root, session, path, tourNumber, view);
  } catch (e) {
    fatal(root, e instanceof Error ? e.message : String(e), share);
  }
}

/** A `z.` link: the encrypted copy lives in a secret gist, and the key never leaves the URL fragment. */
async function openSnapshotLink(root: HTMLElement, payload: string): Promise<{ share: Share; client: RepoReader; scope: LinkScope }> {
  const link = decodeSnapshotLink(payload);
  clear(root);
  root.append(h("header", { class: "topbar" }, brand()), h("main", { class: "page" }, spinner("Downloading and decrypting the snapshot")));
  const { manifest, blobs } = await openSnapshot(await downloadSnapshot(link.gist), link.key);
  const share: Share = { owner: manifest.owner, repo: manifest.repo, token: "", ref: manifest.ref, label: manifest.label, createdAt: manifest.createdAt };
  return { share, client: new SnapshotReader(manifest, blobs), scope: { snapshot: manifest.commit.sha } };
}

interface LinkScope {
  path?: string;
  branch?: string;
  /** Commit a snapshot froze. */
  snapshot?: string;
}

/** A `k.` link holds no token: the owner's Keyhole server adds it when it forwards each request to GitHub. */
async function openServerLink(payload: string): Promise<{ share: Share; client: RepoReader; scope: LinkScope }> {
  const { server, id } = decodeServerShare(payload);
  if (!SERVERS.includes(server)) {
    throw new LinkError(`This copy of Keyhole isn't set up to use the server ${new URL(server).host}. Open the link on the Keyhole site it was made with.`);
  }
  const base = `${server}/l/${id}`;
  let res: Response;
  try {
    res = await fetch(`${base}/info`, { credentials: "omit", referrerPolicy: "no-referrer" });
  } catch {
    throw new LinkError("Could not reach the owner's Keyhole server. Check your connection and try again.");
  }
  if (res.status === 401) throw new LinkError("This link has expired or been revoked by its owner.");
  if (!res.ok) throw new LinkError(`The owner's Keyhole server returned an error (${res.status}).`);
  const info = (await res.json()) as { owner?: unknown; repo?: unknown; ref?: unknown; lockRef?: unknown; path?: unknown; label?: unknown; createdAt?: unknown; expiresAt?: unknown };
  if (typeof info.owner !== "string" || typeof info.repo !== "string") throw new LinkError("The owner's Keyhole server sent an unexpected reply.");
  const share: Share = {
    owner: info.owner,
    repo: info.repo,
    token: "",
    ref: typeof info.ref === "string" ? info.ref : undefined,
    label: typeof info.label === "string" ? info.label : undefined,
    createdAt: typeof info.createdAt === "number" ? info.createdAt : 0,
    expiresAt: typeof info.expiresAt === "number" ? info.expiresAt : undefined,
  };
  const scope: LinkScope = {
    path: typeof info.path === "string" && info.path ? info.path : undefined,
    branch: info.lockRef === true && share.ref ? share.ref : undefined,
  };
  return { share, client: new GitHubClient(undefined, share.owner, share.repo, undefined, base), scope };
}

async function loadRef(s: Session, ref: string): Promise<Session> {
  const [{ entries, truncated }, commit] = await Promise.all([
    s.client.getTree(ref),
    s.client.getLatestCommit(ref).catch(() => undefined),
  ]);
  return { ...s, ref, tree: entries, truncated, commit, byPath: new Map(entries.map((e) => [e.path, e])), expanded: new Set() };
}

function askPassphrase(root: HTMLElement, payload: string): Promise<Share> {
  return new Promise((resolve) => {
    clear(root);
    const input = h("input", { type: "password", id: "pp", autocomplete: "current-password", required: true });
    const err = h("div", { "aria-live": "polite" });
    const btn = h("button", { type: "submit", class: "btn btn-primary" }, "Unlock");
    const form = h(
      "form",
      { class: "unlock" },
      logo(40),
      h("h1", null, "This link is passphrase-protected"),
      h("p", { class: "muted" }, "Whoever sent you the link should have sent the passphrase separately."),
      h("label", { for: "pp" }, "Passphrase"),
      input,
      err,
      btn,
    );
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      clear(err);
      btn.disabled = true;
      btn.textContent = "Unlocking…";
      try {
        resolve(await decodeShare(payload, input.value));
      } catch (e) {
        err.append(notice("error", e instanceof WrongPassphraseError ? "That passphrase didn't work." : e instanceof Error ? e.message : String(e)));
        input.select();
      } finally {
        btn.disabled = false;
        btn.textContent = "Unlock";
      }
    });
    root.append(h("header", { class: "topbar" }, brand()), h("main", { class: "page narrow" }, form));
    input.focus();
  });
}

function fatal(root: HTMLElement, message: string, share?: Share) {
  clear(root);
  const expired = share?.expiresAt && share.expiresAt < Date.now() / 1000;
  root.append(
    h("header", { class: "topbar" }, brand()),
    h(
      "main",
      { class: "page narrow" },
      h("h1", null, "Can't open this link"),
      notice("error", message),
      expired ? h("p", { class: "muted" }, `This link expired ${relativeTime(share!.expiresAt!)}. Ask the owner for a new one.`) : null,
      h("p", { class: "muted" }, "If you were sent this link, ask the owner for a new one."),
    ),
  );
}

// ---------------------------------------------------------------------------
// Shell: top bar, file tree, content pane

function renderShell(root: HTMLElement, s: Session, path: string, tourNumber?: number, view?: ShareView) {
  revokeBlobUrls();
  clear(root);
  const title = s.share.label || s.repo.fullName;
  document.title = `${title} · Keyhole`;

  const content = h("section", { class: "content", "aria-live": "polite" });
  const sidebar = renderSidebar(s, path);

  root.append(renderTopbar(root, s, title, path), h("div", { class: "layout" }, sidebar, content));
  if (tourNumber !== undefined) {
    const tour = s.share.tours?.[tourNumber - 1];
    content.append(h("a", {href: shareHash(s.payload)}, "All tours"));
    content.append(tour ? tourReader(tour, tourSources(s.client), stop => shareHash(s.payload, stop.file, tour.commit))
      : notice("warn", "This tour is missing from the share link."));
    return;
  }
  const page = view?.kind === "history" ? renderHistory(content, s, path)
    : view?.kind === "commit" ? renderCommit(content, s, view.sha)
    : renderPath(content, s, path);
  page.catch((e) => {
    clear(content);
    content.append(notice("error", e instanceof Error ? e.message : String(e)));
  });
}

function renderTopbar(root: HTMLElement, s: Session, title: string, path: string) {
  const zipBtn = h("button", { type: "button", class: "btn btn-sm" }, "Download ZIP");
  zipBtn.addEventListener("click", () => downloadZip(s, zipBtn));

  let refControl: HTMLElement = h("span", { class: "badge", title: s.ref }, /^[0-9a-f]{40}$/.test(s.ref) ? s.ref.slice(0, 7) : s.ref);
  if (s.branches && s.branches.length > 1) refControl = branchSelect(root, s, path);
  else {
    // Load branches lazily so the first paint is one request cheaper.
    s.client.listBranches().then((b) => {
      s.branches = b;
      if (b.length > 1 && refControl.isConnected) refControl.replaceWith(branchSelect(root, s, path));
    }, () => {});
  }

  const exp = s.client.meta.expiresAt ?? s.share.expiresAt;
  return h(
    "header",
    { class: "topbar viewer-top" },
    brand(),
    h("div", { class: "repo-title" },
      h("a", { href: shareHash(s.payload, "", s.ref), class: "repo-name" }, title),
      s.share.label ? h("span", { class: "muted small" }, s.repo.fullName) : null,
    ),
    refControl,
    scopeBadge(s.scope),
    h("div", { class: "spacer" }),
    exp ? h("span", { class: "muted small exp", title: new Date(exp * 1000).toLocaleString() }, `Link expires ${relativeTime(exp)}`) : null,
    zipBtn,
  );
}

function scopeBadge(scope?: LinkScope) {
  if (scope?.snapshot) return h("span", { class: "scope-badge", title: "A frozen, encrypted copy. It doesn't change when the repository does." }, `Snapshot of ${scope.snapshot.slice(0, 7)}`);
  if (!scope?.path && !scope?.branch) return null;
  const parts = [scope.path ? `Only ${scope.path}` : "", scope.branch ? `${scope.branch} only` : ""].filter(Boolean);
  return h("span", { class: "scope-badge", title: "The owner's Keyhole server limits this link to this part of the repository." }, parts.join(" · "));
}

function branchSelect(root: HTMLElement, s: Session, path: string) {
  const sel = h("select", { class: "ref-select", "aria-label": "Branch" }, ...s.branches!.map((b) => h("option", { value: b, selected: b === s.ref }, b)));
  if (!s.branches!.includes(s.ref)) {
    sel.prepend(h("option", {value: s.ref}, s.ref.slice(0, 7)));
    sel.value = s.ref;
  }
  sel.addEventListener("change", async () => {
    sel.disabled = true;
    try {
      session = await loadRef(s, sel.value);
      session.branches = s.branches;
      const keep = session.byPath.has(path) ? path : "";
      location.hash = shareHash(s.payload, keep, sel.value);
    } catch (e) {
      alertInline(root, e);
      sel.disabled = false;
    }
  });
  return sel;
}

function alertInline(root: HTMLElement, e: unknown) {
  root.querySelector(".content")?.prepend(notice("error", e instanceof Error ? e.message : String(e)));
}

function renderSidebar(s: Session, current: string) {
  // Expand ancestors of the current path.
  const parts = current.split("/");
  for (let i = 1; i < parts.length; i++) s.expanded.add(parts.slice(0, i).join("/"));
  if (s.byPath.get(current)?.type === "tree") s.expanded.add(current);

  const filter = h("input", { type: "search", placeholder: "Go to file", "aria-label": "Filter files", class: "filter" });
  const treeEl = h("nav", { class: "tree", "aria-label": "Files" });

  const draw = () => {
    clear(treeEl);
    const q = filter.value.trim().toLowerCase();
    if (q) {
      const hits = s.tree.filter((e) => e.type === "blob" && e.path.toLowerCase().includes(q)).slice(0, 200);
      treeEl.append(
        hits.length
          ? h("ul", null, ...hits.map((e) => h("li", null, fileLink(s, e.path, e.path, current))))
          : h("p", { class: "muted small pad" }, "No matching files."),
      );
    } else {
      treeEl.append(buildLevel(s, "", current, draw));
    }
  };
  filter.addEventListener("input", draw);
  filter.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") (treeEl.querySelector("a") as HTMLAnchorElement | null)?.click();
  });
  draw();

  return h(
    "aside",
    { class: "sidebar" },
    filter,
    treeEl,
    s.truncated ? notice("warn", "This repo is very large, so GitHub returned only part of the file list.") : null,
  );
}

function buildLevel(s: Session, dir: string, current: string, redraw: () => void): HTMLUListElement {
  const { dirs, files } = listDir(s.tree, dir);
  const ul = h("ul", null);
  for (const d of dirs) {
    const full = dir ? `${dir}/${d}` : d;
    const open = s.expanded.has(full);
    const toggle = h("button", { type: "button", class: `twisty${open ? " open" : ""}`, "aria-label": open ? `Collapse ${d}` : `Expand ${d}`, "aria-expanded": String(open) });
    toggle.addEventListener("click", () => {
      if (s.expanded.has(full)) s.expanded.delete(full);
      else s.expanded.add(full);
      redraw();
    });
    const li = h("li", { class: "dir" }, h("div", { class: "row" }, toggle, fileLink(s, full, d, current, true)));
    if (open) li.append(buildLevel(s, full, current, redraw));
    ul.append(li);
  }
  for (const f of files) {
    const name = f.path.slice(dir ? dir.length + 1 : 0);
    ul.append(h("li", { class: "file" }, h("div", { class: "row" }, h("span", { class: "twisty-pad" }), fileLink(s, f.path, name, current))));
  }
  return ul;
}

function fileLink(s: Session, path: string, label: string, current: string, isDir = false) {
  return h("a", { href: shareHash(s.payload, path, s.ref), class: `${isDir ? "is-dir" : "is-file"}${path === current ? " active" : ""}`, title: path }, label);
}

// ---------------------------------------------------------------------------
// Content pane

async function renderPath(el: HTMLElement, s: Session, path: string) {
  el.append(breadcrumbs(s, path));
  const entry = path ? s.byPath.get(path) : undefined;
  if (path && !entry) {
    el.append(notice("warn", `${path} isn't on ${s.ref}.`));
    return;
  }
  if (!entry || entry.type === "tree") return renderDir(el, s, path);
  if (entry.type === "commit") {
    el.append(notice("info", "This is a git submodule, which points to another repository. Keyhole can't open it with this link."));
    return;
  }
  if (isTourPath(path)) {
    const tour = await openTourFile(s.client, entry, s.ref);
    el.append(h("a", {href: shareHash(s.payload, "", s.ref)}, "All tours"), tourReader(tour, tourSources(s.client), stop => shareHash(s.payload, stop.file, tour.commit)), tourEditor(s.client, tour.commit, tour).element);
    return;
  }
  return renderFile(el, s, entry);
}

function breadcrumbs(s: Session, path: string) {
  const nav = h("nav", { class: "crumbs", "aria-label": "Breadcrumb" }, h("a", { href: shareHash(s.payload, "", s.ref) }, s.repo.fullName.split("/")[1]));
  const parts = path.split("/").filter(Boolean);
  parts.forEach((p, i) => {
    nav.append(h("span", { class: "sep" }, "/"));
    const sub = parts.slice(0, i + 1).join("/");
    nav.append(i === parts.length - 1 ? h("strong", null, p) : h("a", { href: shareHash(s.payload, sub, s.ref) }, p));
  });
  return nav;
}

async function renderDir(el: HTMLElement, s: Session, dir: string) {
  if (!dir) {
    if (s.share.tour) {
      const tour = s.share.tour;
      el.append(tourReader(tour, tourSources(s.client), stop => shareHash(s.payload, stop.file, tour.commit)));
    }
    const menu = repoTourList(s.client, s.tree, path => shareHash(s.payload, path, s.commit?.sha ?? s.ref),
      s.share.tours?.map((tour, i) => ({tour, href: shareHash(s.payload) + "?tour=" + (i + 1)})), s.ref);
    if (menu) el.append(menu);
    if (s.commit) el.append(tourEditor(s.client, s.commit.sha).element);
  }
  if (!dir && s.repo.description) el.append(h("p", { class: "repo-desc" }, s.repo.description));
  if (!dir && s.commit) {
    el.append(
      h("div", { class: "commit" },
        h("strong", null, s.commit.author), " ", h("span", null, s.commit.message),
        h("span", { class: "spacer" }),
        s.client.hasHistory === false ? h("code", null, s.commit.sha.slice(0, 7))
          : h("a", { href: shareHash(s.payload, "", s.ref, { kind: "commit", sha: s.commit.sha }) }, h("code", null, s.commit.sha.slice(0, 7))), " · ",
        relativeTime(Date.parse(s.commit.date) / 1000),
        ...(s.client.hasHistory === false ? [] : [" · ", h("a", { href: shareHash(s.payload, dir, s.ref, { kind: "history" }) }, "History")]),
      ),
    );
  }
  const { dirs, files } = listDir(s.tree, dir);
  const prefix = dir ? `${dir}/` : "";
  const rows: HTMLElement[] = [];
  if (dir) {
    const up = dir.split("/").slice(0, -1).join("/");
    rows.push(h("tr", null, h("td", { colspan: "2" }, h("a", { href: shareHash(s.payload, up, s.ref), class: "is-dir" }, ".."))));
  }
  for (const d of dirs) rows.push(h("tr", null, h("td", null, h("a", { href: shareHash(s.payload, prefix + d, s.ref), class: "is-dir" }, d)), h("td", null)));
  for (const f of files) {
    rows.push(
      h("tr", null,
        h("td", null, h("a", { href: shareHash(s.payload, f.path, s.ref), class: "is-file" }, f.path.slice(prefix.length))),
        h("td", { class: "size" }, f.size !== undefined ? formatBytes(f.size) : ""),
      ),
    );
  }
  el.append(h("table", { class: "listing" }, h("tbody", null, ...rows)));
  if (!dirs.length && !files.length) el.append(h("p", { class: "muted" }, "This folder is empty."));

  const readme = findReadme(files);
  if (readme) {
    const box = h("article", { class: "readme" }, h("div", { class: "file-head" }, h("strong", null, readme.path.slice(prefix.length))), spinner());
    el.append(box);
    const bytes = await s.client.getBlob(readme.sha, s.ref);
    box.lastChild?.remove();
    const text = new TextDecoder().decode(bytes);
    box.append(isMarkdown(readme.path) ? markdown(s, readme.path, text) : codeBlock(text, undefined));
  }
}

async function renderFile(el: HTMLElement, s: Session, f: TreeEntry) {
  const name = f.path.split("/").pop()!;
  const dl = h("button", { type: "button", class: "btn btn-sm" }, "Download");
  const history = s.client.hasHistory === false ? null : h("a", { href: shareHash(s.payload, f.path, s.ref, { kind: "history" }), class: "btn btn-sm" }, "History");
  const head = h("div", { class: "file-head" }, h("strong", null, name), f.size !== undefined ? h("span", { class: "muted" }, formatBytes(f.size)) : null, h("span", { class: "spacer" }), history, dl);
  const body = h("div", { class: "file-body" }, spinner());
  el.append(h("article", { class: "file-view" }, head, body));

  if (f.size !== undefined && f.size > 100 * 1024 * 1024) {
    clear(body);
    body.append(notice("info", "This file is over 100 MB, which GitHub's API can't serve."));
    dl.remove();
    return;
  }

  const bytes = await s.client.getBlob(f.sha, s.ref);
  dl.addEventListener("click", () => downloadBytes(bytes, name));
  clear(body);

  const img = imageMime(f.path);
  if (img) {
    body.append(h("div", { class: "image-view" }, h("img", { src: blobUrl(bytes, img), alt: name })));
    return;
  }
  if (isPdf(f.path)) {
    body.append(h("iframe", { class: "pdf-view", src: blobUrl(bytes, "application/pdf"), title: name }));
    return;
  }
  if (looksBinary(bytes)) {
    body.append(h("p", { class: "muted pad" }, "Binary file. Use Download to get it."));
    return;
  }
  if (bytes.length > MAX_PREVIEW_BYTES) {
    body.append(h("p", { class: "muted pad" }, `This file is ${formatBytes(bytes.length)}, too large to preview. Use Download to get it.`));
    return;
  }
  const text = new TextDecoder().decode(bytes);
  if (isMarkdown(f.path)) {
    const view = markdown(s, f.path, text);
    const src = codeBlock(text, "markdown");
    src.hidden = true;
    const toggle = h("button", { type: "button", class: "btn btn-sm" }, "Source");
    toggle.addEventListener("click", () => {
      src.hidden = !src.hidden;
      view.hidden = !src.hidden;
      toggle.textContent = src.hidden ? "Source" : "Preview";
    });
    head.insertBefore(toggle, dl);
    body.append(view, src);
    return;
  }
  body.append(codeBlock(text, languageFor(f.path)));
}

function codeBlock(text: string, lang: string | undefined) {
  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  const code = h("code", { class: "hljs" }, text);
  highlightInto(code, lang);
  const gutter = h("pre", { class: "gutter", "aria-hidden": "true" }, lines.map((_, i) => String(i + 1)).join("\n"));
  return h("div", { class: "code" }, gutter, h("pre", { class: "src" }, code));
}

function markdown(s: Session, fromPath: string, text: string) {
  return renderMarkdown(text, fromPath, {
    link: (target) => shareHash(s.payload, target, s.ref),
    entry: (path) => s.byPath.get(path),
    load: (sha) => s.client.getBlob(sha, s.ref),
    objectUrl: blobUrl,
  });
}

// ---------------------------------------------------------------------------
// History and diffs

async function renderHistory(el: HTMLElement, s: Session, path: string) {
  el.append(breadcrumbs(s, path), h("h2", { class: "page-title" }, `History of ${path || s.repo.fullName.split("/")[1]}`, h("span", { class: "muted small" }, ` on ${shortRef(s.ref)}`)));
  const list = h("ol", { class: "history" });
  const more = h("button", { type: "button", class: "btn btn-sm" }, "Show older commits");
  const status = h("div", null, spinner("Loading commits"));
  el.append(list, status);
  let page = 1;
  async function load() {
    more.disabled = true;
    try {
      const commits = await s.client.listCommits(s.ref, path, page++);
      status.replaceChildren();
      for (const c of commits) list.append(historyItem(s, c));
      if (!list.children.length) status.append(h("p", { class: "muted" }, "No commits found."));
      if (commits.length === COMMITS_PER_PAGE) status.append(more);
    } catch (e) {
      status.replaceChildren(notice("error", e instanceof Error ? e.message : String(e)));
    } finally {
      more.disabled = false;
    }
  }
  more.addEventListener("click", load);
  await load();
}

function historyItem(s: Session, c: CommitInfo) {
  return h("li", null,
    h("a", { href: shareHash(s.payload, "", s.ref, { kind: "commit", sha: c.sha }), class: "history-msg" }, c.message || "(no message)"),
    h("div", { class: "muted small" }, c.author, " · ", relativeTime(Date.parse(c.date) / 1000), " · ", h("code", null, c.sha.slice(0, 7))),
  );
}

const shortRef = (ref: string) => (/^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 7) : ref);
const MAX_DIFF_LINES = 3000;

async function renderCommit(el: HTMLElement, s: Session, sha: string) {
  el.append(breadcrumbs(s, ""), spinner("Loading commit"));
  let c: CommitDiff;
  try {
    c = await s.client.getCommitDiff(sha);
  } finally {
    el.lastChild?.remove();
  }
  const [title, ...body] = c.fullMessage.split("\n");
  el.append(
    h("div", { class: "commit-view" },
      h("h2", { class: "page-title" }, title || "(no message)"),
      body.join("\n").trim() ? h("pre", { class: "commit-body" }, body.join("\n").trim()) : null,
      h("div", { class: "muted small" },
        c.author, " committed ", relativeTime(Date.parse(c.date) / 1000), " · ", h("code", null, c.sha.slice(0, 7)),
        ...c.parents.slice(0, 2).flatMap((p) => [" · parent ", h("a", { href: shareHash(s.payload, "", s.ref, { kind: "commit", sha: p }) }, h("code", null, p.slice(0, 7)))]),
        " · ", h("a", { href: shareHash(s.payload, "", c.sha) }, "Browse files at this commit"),
      ),
      h("p", { class: "diff-stats" }, `${c.files.length} ${c.files.length === 1 ? "file" : "files"} changed, `,
        h("span", { class: "add" }, `+${c.additions}`), " ", h("span", { class: "del" }, `−${c.deletions}`)),
    ),
  );
  if (c.files.length >= 300) el.append(notice("info", "GitHub returns at most 300 changed files per commit, so this list may be incomplete."));
  for (const f of c.files) el.append(diffFile(s, c.sha, f));
}

function diffFile(s: Session, sha: string, f: CommitDiff["files"][number]) {
  const name = f.previousPath && f.previousPath !== f.path ? `${f.previousPath} → ${f.path}` : f.path;
  const head = h("div", { class: "file-head" },
    f.status === "removed" ? h("strong", null, name) : h("a", { href: shareHash(s.payload, f.path, sha) }, h("strong", null, name)),
    h("span", { class: "muted small" }, f.status), h("span", { class: "spacer" }),
    h("span", { class: "add small" }, `+${f.additions}`), " ", h("span", { class: "del small" }, `−${f.deletions}`));
  const box = h("article", { class: "file-view diff-file" }, head);
  if (!f.patch) {
    box.append(h("p", { class: "muted diff-note" }, f.additions + f.deletions ? "This diff is too large or binary to show here." : "No content changes."));
    return box;
  }
  const lines = f.patch.split("\n");
  const pre = h("pre", { class: "diff" });
  for (const line of lines.slice(0, MAX_DIFF_LINES)) {
    const kind = line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "ctx";
    pre.append(h("span", { class: `diff-line ${kind}` }, line + "\n"));
  }
  box.append(pre);
  if (lines.length > MAX_DIFF_LINES) box.append(h("p", { class: "muted diff-note" }, `Showing the first ${MAX_DIFF_LINES} lines of this diff.`));
  return box;
}

// ---------------------------------------------------------------------------
// ZIP download, built in the browser from blobs (one API request per file).

const ZIP_CONFIRM_FILES = 300;
const ZIP_MAX_FILES = 3000;

async function downloadZip(s: Session, btn: HTMLButtonElement) {
  // Skip any path that could escape the folder when the archive is extracted.
  const files = s.tree.filter((e) => e.type === "blob" && isSafeArchivePath(e.path));
  if (files.length > ZIP_MAX_FILES) {
    btn.textContent = `Too many files (${files.length})`;
    btn.disabled = true;
    return;
  }
  if (files.length > ZIP_CONFIRM_FILES && btn.dataset.confirm !== "1") {
    btn.dataset.confirm = "1";
    btn.textContent = `${files.length} files. Click again`;
    btn.title = "Each file is one GitHub API request, out of this link's 5,000 per hour.";
    return;
  }
  btn.disabled = true;
  const root = `${s.repo.fullName.split("/")[1]}-${s.ref.replace(/[^\w.-]+/g, "-")}/`;
  const out: Record<string, Uint8Array> = {};
  let done = 0;
  const queue = [...files];
  try {
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        for (let f = queue.shift(); f; f = queue.shift()) {
          out[root + f.path] = await s.client.getBlob(f.sha, s.ref);
          btn.textContent = `Zipping ${++done}/${files.length}`;
        }
      }),
    );
    downloadBytes(zipSync(out, { level: 6 }), root.slice(0, -1) + ".zip", "application/zip");
    btn.textContent = "Download ZIP";
  } catch (e) {
    btn.textContent = e instanceof GitHubError && e.kind === "rate-limit" ? "Rate limited" : "ZIP failed";
    btn.title = e instanceof Error ? e.message : String(e);
  } finally {
    btn.disabled = false;
    delete btn.dataset.confirm;
  }
}

export function resetViewer() {
  session = undefined;
  revokeBlobUrls();
}

