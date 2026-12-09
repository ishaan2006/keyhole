import example from "../../.keyhole/tours/how-keyhole-works.json";
import { h } from "../dom";
import { GitHubClient } from "../github";
import { parseTour } from "../tour";
import { brand, notice, spinner } from "./common";
import { openTourFile, tourReader, tourSources } from "./tours";

export async function renderPublicTour(root: HTMLElement, hash: string) {
  const main = h("main", {class: "page"}, spinner("Opening tour"));
  root.append(h("header", {class: "topbar"}, brand()), main);
  document.title = "Guided tour · Keyhole";
  try {
    let owner = "ishaan2006", repo = "keyhole";
    let tour = parseTour(example);
    const match = /^#\/tour\/([\w-]+)\/([\w.-]+)\/([0-9a-f]{40})\/([^/]+)$/.exec(hash);
    if (hash !== "#/demo" && !match) throw new Error("This public tour link needs an owner, repository, commit and tour filename.");
    if (match) [,owner,repo] = match;
    const client = new GitHubClient(undefined, owner, repo);
    const sources = tourSources(client);
    if (match) {
      const name = decodeURIComponent(match[4]);
      if (!/^[^/\\]+\.json$/.test(name)) throw new Error("Invalid tour filename.");
      const entry = (await sources.files(match[3])).get(".keyhole/tours/" + name);
      if (!entry) throw new Error("The tour file is missing at this revision.");
      tour = await openTourFile(client, entry);
    }
    if (!main.isConnected) return;
    document.title = tour.title + " · Keyhole";
    main.replaceChildren(tourReader(tour, sources, stop => `https://github.com/${owner}/${repo}/blob/${tour.commit}/${stop.file.split("/").map(encodeURIComponent).join("/")}#L${stop.start}-L${stop.end}`));
  } catch (error) {
    main.replaceChildren(notice("error", error instanceof Error ? error.message : String(error)));
  }
}
