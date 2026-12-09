import { h } from "../dom";
import { findReadme, isMarkdown, MAX_PREVIEW_BYTES } from "../files";
import { GitHubClient, type TreeEntry } from "../github";
import type { Tour } from "../tour";
import { brand, notice, REPO, spinner } from "./common";
import { demoTours } from "./demo-tours";
import { renderMarkdown } from "./markdown";
import { repoTourList } from "./tour-list";
import { openTourFile, tourReader, tourSources } from "./tours";
import { themeToggle } from "./theme";

const imageUrls: string[] = [];

/** The repository's top-level README, shown under the tour list like GitHub's repository page. */
async function readmeSection(client: GitHubClient, owner: string, repo: string, commit: string, files: Map<string, TreeEntry>) {
  const readme = findReadme([...files.values()].filter(entry => !entry.path.includes("/")));
  if (!readme || (readme.size ?? 0) > MAX_PREVIEW_BYTES) return undefined;
  const box = h("article", {class: "readme"}, h("div", {class: "file-head"}, h("strong", null, readme.path)), spinner("Loading README"));
  try {
    const text = new TextDecoder().decode(await client.getBlob(readme.sha));
    box.lastChild?.remove();
    box.append(isMarkdown(readme.path)
      ? renderMarkdown(text, readme.path, {
        link: path => `https://github.com/${owner}/${repo}/blob/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`,
        entry: path => files.get(path),
        load: sha => client.getBlob(sha),
        objectUrl: (bytes, type) => {
          const url = URL.createObjectURL(new Blob([bytes as BlobPart], {type}));
          imageUrls.push(url);
          return url;
        },
      })
      : h("pre", {class: "src"}, text));
  } catch {
    return undefined;
  }
  return box;
}

export async function renderPublicTour(root: HTMLElement, hash: string) {
  const main = h("main", {class: "page"}, spinner("Opening tour"));
  root.append(h("header", {class: "topbar"}, brand(), themeToggle()), main);
  document.title = "Guided tours · Keyhole";
  while (imageUrls.length) URL.revokeObjectURL(imageUrls.pop()!);
  try {
    const demo = hash === "#/demo" || hash.startsWith("#/demo/");
    const match = /^#\/tour\/([\w-]+)\/([\w.-]+)\/([0-9a-f]{40})(?:\/([^/]+))?$/.exec(hash);
    if (!demo && !match) throw new Error("This tour link needs an owner, repository and full commit SHA.");
    const [ownDemo, ownRepo] = REPO.split("/");
    const owner = match?.[1] ?? ownDemo;
    const repo = match?.[2] ?? ownRepo;
    const client = new GitHubClient(undefined, owner, repo);
    const sources = tourSources(client);
    let tour: Tour;
    let back = "#/";
    if (match) {
      back = `#/tour/${owner}/${repo}/${match[3]}`;
      const files = await sources.files(match[3]);
      if (!match[4]) {
        main.replaceChildren(repoTourList(client, files.values(), path => back + "/" + encodeURIComponent(path.split("/").pop()!))
          ?? notice("info", "This revision has no guided tours."));
        const readme = await readmeSection(client, owner, repo, match[3], files);
        if (readme && main.isConnected) main.append(readme);
        return;
      }
      const name = decodeURIComponent(match[4]);
      if (!/^[^/\\]+\.json$/.test(name)) throw new Error("Invalid tour filename.");
      const entry = files.get(".keyhole/tours/" + name);
      if (!entry) throw new Error("The tour file is missing at this revision.");
      tour = await openTourFile(client, entry);
    } else {
      const href = hash === "#/demo" ? "#/demo/1-three-kinds-of-link.json" : hash;
      const choice = demoTours.find(item => item.href === href);
      if (!choice) throw new Error("This demo tour could not be found.");
      tour = choice.tour;
    }
    if (!main.isConnected) return;
    document.title = tour.title + " · Keyhole";
    main.replaceChildren(h("a", {href: back}, "All tours"), tourReader(tour, sources, stop => `https://github.com/${owner}/${repo}/blob/${tour.commit}/${stop.file.split("/").map(encodeURIComponent).join("/")}#L${stop.start}-L${stop.end}`));
  } catch (error) {
    main.replaceChildren(notice("error", error instanceof Error ? error.message : String(error)), h("a", {href: "#/"}, "Home"));
  }
}
