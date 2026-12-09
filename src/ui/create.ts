import { clear, copyText, h, relativeTime } from "../dom";
import { GitHubClient, GitHubError } from "../github";
import { encodeShare, shareHash, tokenKind, tokenTemplateUrl, type Share } from "../link";
import { tourEditor } from "./tours";
import { brand, notice, spinner } from "./common";
import { themeToggle } from "./theme";

/** Accepts "owner/repo", "github.com/owner/repo" or a full GitHub URL. */
export function parseRepoInput(raw: string): { owner: string; repo: string } | undefined {
  const s = raw.trim().replace(/\.git$/, "").replace(/\/+$/, "");
  const m =
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)/.exec(s) ??
    /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(s);
  return m ? { owner: m[1], repo: m[2] } : undefined;
}

export function renderCreate(root: HTMLElement): void {
  document.title = "Create a share link · Keyhole";

  const repoInput = h("input", {
    id: "repo",
    type: "text",
    placeholder: "owner/repo",
    autocomplete: "off",
    spellcheck: "false",
    required: true,
  });
  const daysSelect = h(
    "select",
    { id: "days" },
    ...[7, 14, 30, 60, 90, 180, 366].map((d) => h("option", { value: String(d), selected: d === 30 }, `${d} days`)),
  );
  const tokenLink = h("a", { class: "btn", target: "_blank", rel: "noopener noreferrer", "aria-disabled": "true" }, "Open GitHub token page");
  const tokenInput = h("input", {
    id: "token",
    type: "password",
    placeholder: "github_pat_…",
    autocomplete: "off",
    spellcheck: "false",
  });
  const checkBtn = h("button", { type: "button", class: "btn btn-primary" }, "Check token");
  const checkOut = h("div", { class: "check-out", "aria-live": "polite" });
  const step3 = h("section", { class: "step", hidden: true });
  const result = h("section", { class: "step result", hidden: true });

  const syncTokenLink = () => {
    const parsed = parseRepoInput(repoInput.value);
    if (parsed) {
      tokenLink.href = tokenTemplateUrl(parsed.owner, parsed.repo, Number(daysSelect.value));
      tokenLink.removeAttribute("aria-disabled");
    } else {
      tokenLink.removeAttribute("href");
      tokenLink.setAttribute("aria-disabled", "true");
    }
  };
  repoInput.addEventListener("input", syncTokenLink);
  daysSelect.addEventListener("change", syncTokenLink);

  let verified: { client: GitHubClient; share: Omit<Share, "label"> } | undefined;

  checkBtn.addEventListener("click", async () => {
    clear(checkOut);
    step3.hidden = true;
    result.hidden = true;
    verified = undefined;

    const parsed = parseRepoInput(repoInput.value);
    if (!parsed) {
      checkOut.append(notice("error", "Enter the repo as owner/repo first."));
      repoInput.focus();
      return;
    }
    const token = tokenInput.value.trim();
    const kind = tokenKind(token);
    if (kind === "classic") {
      checkOut.append(
        notice("error",
          h("strong", null, "That's a classic token, so Keyhole won't use it. "),
          "Classic tokens can open every repo you have access to, and anyone with your link would get the same access. Make a fine-grained token with the button above instead.",
        ),
      );
      return;
    }
    if (kind !== "fine-grained") {
      checkOut.append(notice("error", "That doesn't look like a fine-grained token. They start with github_pat_."));
      return;
    }

    checkOut.append(spinner("Checking with GitHub"));
    checkBtn.disabled = true;
    try {
      const client = new GitHubClient(token, parsed.owner, parsed.repo);
      const repo = await client.getRepo();
      const [branches, others] = await Promise.all([client.listBranches(), client.otherVisibleRepos()]);
      clear(checkOut);

      const msgs: HTMLElement[] = [
        notice("ok", h("strong", null, repo.fullName), repo.private ? " is private and the token can read it." : " can be read with this token."),
      ];
      if (!repo.private) {
        msgs.push(notice("info", "This repo is public, so anyone can already see it. Keyhole still works, but you don't need it."));
      }
      if (others && others.length > 0) {
        msgs.push(
          notice("warn",
            h("strong", null, "This token can also read other private repos: "),
            others.slice(0, 5).join(", ") + (others.length > 5 ? `, and ${others.length - 5} more` : "") + ". ",
            "Anyone with the link could read them too. On GitHub, edit the token and choose “Only select repositories”.",
          ),
        );
      }
      const exp = client.meta.expiresAt;
      if (exp) {
        msgs.push(notice("info", `The token, and the link, stop working ${relativeTime(exp)} (${new Date(exp * 1000).toLocaleDateString()}).`));
      } else {
        // GitHub may not expose the expiry header to browsers (CORS), so a
        // missing value is not proof that the token never expires.
        msgs.push(notice("info", "Keyhole couldn't read this token's expiry from GitHub. The link stops working when the token does, so check the date on GitHub's token page."));
      }
      checkOut.append(...msgs);

      verified = {
        client,
        share: {
          owner: parsed.owner,
          repo: parsed.repo,
          token,
          ref: repo.defaultBranch,
          createdAt: Math.floor(Date.now() / 1000),
          expiresAt: exp,
        },
      };
      renderStep3(branches, repo.defaultBranch);
    } catch (e) {
      clear(checkOut);
      const msg =
        e instanceof GitHubError && e.kind === "auth"
          ? "GitHub rejected that token. It may be mistyped, expired or deleted."
          : e instanceof GitHubError && e.kind === "not-found"
            ? `The token can't see ${parsed.owner}/${parsed.repo}. Check the spelling, and that you picked this repo under “Only select repositories”. Org repos may need an admin to approve the token.`
            : e instanceof Error
              ? e.message
              : String(e);
      checkOut.append(notice("error", msg));
    } finally {
      checkBtn.disabled = false;
    }
  });

  function renderStep3(branches: string[], defaultBranch: string) {
    clear(step3);
    const refSelect = h(
      "select",
      { id: "ref" },
      ...branches.map((b) => h("option", { value: b, selected: b === defaultBranch }, b === defaultBranch ? `${b} (default)` : b)),
    );
    const labelInput = h("input", { id: "label", type: "text", maxlength: "80", placeholder: "e.g. Code for NeurIPS reviewers" });
    const pathInput = h("input", { id: "share-path", type: "text", placeholder: "Optional file or folder path, e.g. src" });
    const passInput = h("input", { id: "pass", type: "password", autocomplete: "new-password", placeholder: "Leave blank for no passphrase" });
    const makeBtn = h("button", { type: "button", class: "btn btn-primary" }, "Create link");

    const include = h("input", {type: "checkbox"});
    const editorHost = h("div");
    const makeStatus = h("div", {"aria-live": "polite"});
    const client = verified!.client;
    const editors = new Map<HTMLElement, ReturnType<typeof tourEditor>>();
    const drafts = h("div");
    let revision = "";
    function numberTours() {
      Array.from(drafts.children).forEach((draft, i) => {
        draft.querySelector("summary")!.textContent = `Tour ${i + 1}`;
      });
    }
    function addTour() {
      const editor = tourEditor(client, revision, undefined, true);
      const wrapper = h("section", {class: "tour-draft"});
      const remove = h("button", {type: "button", class: "btn btn-sm"}, "Remove tour");
      remove.onclick = () => { editors.delete(wrapper); wrapper.remove(); numberTours(); };
      wrapper.append(editor.element, remove);
      editors.set(wrapper, editor);
      drafts.append(wrapper);
      numberTours();
    }
    const addAnother = h("button", {type: "button", class: "btn", onclick: addTour}, "Add another tour");
    let attempt = 0;
    include.onchange = async () => {
      const request = ++attempt;
      pathInput.disabled = include.checked;
      refSelect.disabled = include.checked;
      editorHost.hidden = !include.checked;
      if (!include.checked || revision) return;
      editorHost.replaceChildren(spinner("Finding source revision"));
      try {
        const head = await client.getLatestCommit(refSelect.value);
        if (request !== attempt) return;
        revision = head.sha;
        addTour();
        editorHost.replaceChildren(drafts, addAnother);
      } catch (error) {
        if (request !== attempt) return;
        editorHost.replaceChildren(notice("error", error instanceof Error ? error.message : String(error)));
      }
    };
    refSelect.onchange = () => { revision = ""; editors.clear(); drafts.replaceChildren(); editorHost.replaceChildren(); };

    makeBtn.addEventListener("click", async () => {
      if (!verified) return;
      makeBtn.disabled = true;
      makeBtn.textContent = passInput.value ? "Encrypting…" : "Creating…";
      makeStatus.replaceChildren();
      result.hidden = true;
      try {
        if (include.checked && !revision) throw new Error("Wait for the tour editor to load, or turn off the tour to share the repository.");
        if (include.checked && !editors.size) throw new Error("Add a tour or turn off the tour menu.");
        const tours = include.checked ? await Promise.all(Array.from(editors.values(), editor => editor.readValidated())) : undefined;
        const share: Share = { ...verified.share, tours, ref: tours ? revision : refSelect.value, label: labelInput.value.trim() || undefined };
        const payload = await encodeShare(share, passInput.value || undefined);
        const path = tours ? "" : pathInput.value.trim().replace(/^\/+|\/+$/g, "");
        const url = `${location.origin}${location.pathname}${shareHash(payload, path)}`;
        if (tours && url.length > 16000) throw new Error("These tours are too long to embed in one link. Download each tour JSON, commit them under .keyhole/tours/, then share the repository root.");
        renderResult(url, Boolean(passInput.value), share, path);
      } catch (error) {
        makeStatus.replaceChildren(notice("error", error instanceof Error ? error.message : String(error)));
      } finally {
        makeBtn.disabled = false;
        makeBtn.textContent = "Create link";
      }
    });

    step3.append(
      h("h2", null, h("span", { class: "num" }, "3"), "Set up the link"),
      h("div", { class: "grid2" },
        field("Open on branch", refSelect, "Viewers land here and can switch branches. This is not a security boundary."),
        field("Title for viewers (optional)", labelInput),
      ),
      field("Start at file or folder (optional)", pathInput, "This controls where the viewer opens. The token still grants access to the entire repository. To share only a folder or file, use a Keyhole server link."),
      h("label", {class: "tour-opt"}, include, " Add guided tours to the opening page"), editorHost,
      field("Passphrase (optional)", passInput, "Encrypts the token inside the link. Send the passphrase separately, e.g. by text. There is no way to recover it."),
      h("div", { class: "actions" }, makeBtn), makeStatus,
    );
    step3.hidden = false;
  }

  function renderResult(url: string, encrypted: boolean, share: Share, path: string) {
    clear(result);
    const out = h("input", { type: "text", readonly: true, value: url, class: "link-out", "aria-label": "Share link" });
    out.addEventListener("focus", () => out.select());
    const copyBtn = h("button", { type: "button", class: "btn btn-primary" }, "Copy link");
    copyBtn.addEventListener("click", async () => {
      copyBtn.textContent = (await copyText(url)) ? "Copied" : "Press Ctrl+C";
      if (copyBtn.textContent === "Press Ctrl+C") out.select();
      setTimeout(() => (copyBtn.textContent = "Copy link"), 2000);
    });
    result.append(
      h("h2", null, "Your link"),
      h("p", { class: "muted" }, `Repository: ${share.owner}/${share.repo} · Opens on ${share.ref}${path ? ` · Starts at ${path}` : ""} · ${share.expiresAt ? `Expires ${new Date(share.expiresAt * 1000).toLocaleDateString()}` : "Expiry not reported by GitHub; check the token settings."}`),
      notice("warn", "This link grants access to the whole repository, including other branches and commit history. The starting file or folder is only a navigation preference."),
      h("div", { class: "link-row" }, out, copyBtn, h("a", { href: url, target: "_blank", rel: "noopener", class: "btn" }, "Open")),
      ...(encrypted ? [notice("info", "Viewers will be asked for the passphrase. Share it through a different channel than the link.")] : []),
      h("p", { class: "muted" },
        "To revoke, delete the token at ",
        h("a", { href: "https://github.com/settings/personal-access-tokens", target: "_blank", rel: "noopener noreferrer" }, "github.com/settings/personal-access-tokens"),
        ". Keyhole never stored it anywhere, so this page forgets it as soon as you close the tab.",
      ),
    );
    result.hidden = false;
    result.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  root.append(
    h("header", { class: "topbar" }, brand(), themeToggle()),
    h(
      "main",
      { class: "page create" },
      h("h1", null, "Create a share link"),
      h("p", { class: "lede" }, "Everything on this page runs in your browser. Your token goes only to api.github.com."),
      notice("info", "This link will contain a read-only token that a technical viewer can extract. To keep the token out of the link, ",
        h("a", { href: "#/server" }, "share through your own Keyhole server"), " or ", h("a", { href: "#/snapshot" }, "make an encrypted snapshot link"), "."),
      h("section", { class: "step" },
        h("h2", null, h("span", { class: "num" }, "1"), "Pick the repo"),
        field("Repository", repoInput),
      ),
      h("section", { class: "step" },
        h("h2", null, h("span", { class: "num" }, "2"), "Make a read-only token"),
        h("div", { class: "grid2 align-end" }, field("Link lifetime", daysSelect), h("div", { class: "field" }, tokenLink)),
        h("ol", { class: "mini-steps" },
          h("li", null, "Under ", h("em", null, "Repository access"), ", choose ", h("strong", null, "Only select repositories"), " and pick this repo."),
          h("li", null, h("em", null, "Contents: Read-only"), " is already filled in. Don't add other permissions."),
          h("li", null, "Click ", h("strong", null, "Generate token"), ", copy it, and paste it below."),
        ),
        field("Token", tokenInput),
        h("div", { class: "actions" }, checkBtn),
        checkOut,
      ),
      step3,
      result,
    ),
  );
  repoInput.focus();
}

export function field(label: string, control: HTMLElement, hint?: string): HTMLDivElement {
  const id = control.id || undefined;
  return h("div", { class: "field" }, h("label", { for: id }, label), control, hint ? h("small", null, hint) : null);
}
