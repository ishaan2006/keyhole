import { copyText, formatBytes, h } from "../dom";
import { GitHubClient } from "../github";
import { shareHash } from "../link";
import { buildSnapshot, encodeSnapshotLink, MAX_SNAPSHOT_BYTES, sealSnapshot, uploadSnapshot } from "../snapshot";
import { brand, notice, spinner } from "./common";
import { field, parseRepoInput } from "./create";
import { themeToggle } from "./theme";

function snapshotTokenUrl(owner: string, repo: string): string {
  const q = new URLSearchParams({
    name: `Keyhole snapshot: ${repo}`.slice(0, 40),
    description: `Makes Keyhole snapshot links of ${owner}/${repo}. Can be deleted once the snapshot is made.`,
    target_name: owner,
    expires_in: "7",
    contents: "read",
    gists: "write",
  });
  return `https://github.com/settings/personal-access-tokens/new?${q}`;
}

/** Owner page for snapshot links: a frozen, encrypted copy in a secret gist. Neither a token nor a server is involved afterwards. */
export function renderSnapshot(root: HTMLElement): void {
  document.title = "Snapshot link · Keyhole";
  const repoInput = h("input", { id: "snap-repo", type: "text", placeholder: "owner/repo", autocomplete: "off", spellcheck: "false" });
  const refInput = h("input", { id: "snap-ref", type: "text", placeholder: "Default branch", autocomplete: "off", spellcheck: "false" });
  const pathInput = h("input", { id: "snap-path", type: "text", placeholder: "Whole repository", autocomplete: "off", spellcheck: "false" });
  const labelInput = h("input", { id: "snap-label", type: "text", maxlength: "120", placeholder: "e.g. Code for the hiring team" });
  const tokenInput = h("input", { id: "snap-token", type: "password", autocomplete: "off", spellcheck: "false", placeholder: "github_pat_..." });
  const gistInput = h("input", { id: "snap-gist", type: "password", autocomplete: "off", spellcheck: "false", placeholder: "Only if the first token can't create gists" });
  const tokenLink = h("a", { target: "_blank", rel: "noopener noreferrer", href: "https://github.com/settings/personal-access-tokens/new" }, "Make a token for this");
  const makeBtn = h("button", { type: "button", class: "btn btn-primary" }, "Make snapshot link");
  const out = h("div", { "aria-live": "polite" });

  repoInput.addEventListener("input", () => {
    const p = parseRepoInput(repoInput.value);
    if (p) tokenLink.href = snapshotTokenUrl(p.owner, p.repo);
  });

  makeBtn.addEventListener("click", async () => {
    const parsed = parseRepoInput(repoInput.value);
    const token = tokenInput.value.trim();
    if (!parsed) return void out.replaceChildren(notice("error", "Enter the repository as owner/repo."));
    if (!token) return void out.replaceChildren(notice("error", "Paste a token that can read the repository."));
    makeBtn.disabled = true;
    const status = h("p", { class: "muted" });
    out.replaceChildren(spinner("Reading the repository"), status);
    try {
      const client = new GitHubClient(token, parsed.owner, parsed.repo);
      const ref = refInput.value.trim() || (await client.getRepo()).defaultBranch;
      const { manifest, blobs } = await buildSnapshot(client, ref, labelInput.value.trim() || undefined, (done, total) => {
        status.textContent = `${done} of ${total} files`;
      }, pathInput.value);
      status.textContent = "Encrypting";
      const { key, chunks } = await sealSnapshot(manifest, blobs);
      status.textContent = `Uploading ${formatBytes(chunks.reduce((n, c) => n + c.length, 0))} of ciphertext`;
      const gist = await uploadSnapshot(gistInput.value.trim() || token, chunks, `Keyhole snapshot (encrypted). Delete this gist to revoke its link.`);
      const url = location.origin + location.pathname + shareHash(encodeSnapshotLink({ gist: gist.id, key }));
      const link = h("input", { type: "text", readonly: true, value: url, class: "link-out", "aria-label": "Snapshot link" });
      const copy = h("button", { type: "button", class: "btn" }, "Copy");
      copy.addEventListener("click", async () => {
        copy.textContent = (await copyText(url)) ? "Copied" : "Copy failed";
        setTimeout(() => (copy.textContent = "Copy"), 2000);
      });
      out.replaceChildren(
        notice("ok", `Snapshot of ${manifest.repoInfo.fullName}${manifest.path ? ` (${manifest.path})` : ""} at ${manifest.commit.sha.slice(0, 7)} made. The link holds no token, and GitHub stores only ciphertext.`),
        h("div", { class: "link-row" }, link, copy, h("a", { href: url, target: "_blank", rel: "noopener", class: "btn" }, "Open")),
        h("p", { class: "muted small" }, "To revoke the link, delete ", h("a", { href: gist.url, target: "_blank", rel: "noopener noreferrer" }, "its gist"),
          ". You can now delete the token too: the snapshot doesn't need it."),
      );
    } catch (e) {
      out.replaceChildren(notice("error", e instanceof Error ? e.message : String(e)));
    } finally {
      makeBtn.disabled = false;
      tokenInput.value = "";
      gistInput.value = "";
    }
  });

  root.append(
    h("header", { class: "topbar" }, brand(), themeToggle()),
    h("main", { class: "page create" },
      h("h1", null, "Make a snapshot link"),
      h("p", { class: "lede" }, "A frozen copy of one revision, encrypted in this browser and stored as a secret gist. The link carries the key and no token, and it keeps working without a server or a token."),
      notice("info", "Anyone with the link can read the snapshot. It never updates, so later pushes don't reach it. The token is used once, here, and is not saved."),
      h("section", { class: "step" },
        h("h2", null, h("span", { class: "num" }, "1"), "Pick the revision"),
        h("div", { class: "grid2" }, field("Repository", repoInput), field("Branch, tag or commit (optional)", refInput)),
        field("Folder or file (optional)", pathInput, "Leave empty for the whole repository. Set a folder or file to share only that part."),
        field("Title for viewers (optional)", labelInput),
      ),
      h("section", { class: "step" },
        h("h2", null, h("span", { class: "num" }, "2"), "Token"),
        field("GitHub token", tokenInput, "Needs Contents: Read on the repository and Gists: Read and write on your account. Used only in this tab."),
        h("p", { class: "small" }, tokenLink),
        field("Separate gist token (optional)", gistInput),
      ),
      h("section", { class: "step" },
        h("h2", null, h("span", { class: "num" }, "3"), "Make the link"),
        h("p", { class: "muted small" }, `Snapshots hold up to ${MAX_SNAPSHOT_BYTES / 1048576} MB of files and have no commit history. For more, use a Keyhole server link.`),
        h("div", { class: "actions" }, makeBtn), out,
      ),
    ),
  );
}
