import { h } from "../dom";
import type { RepoReader, TreeEntry } from "../github";
import { isTourPath, type Tour } from "../tour";
import { openTourFile } from "./tours";

export interface TourChoice {
  tour: Tour;
  href: string;
}

function item({tour, href}: TourChoice) {
  const topics = tour.description ?? tour.stops.slice(0, 3).map(stop => stop.title).join(" → ");
  return h("li", null, h("a", {href}, h("strong", null, tour.title),
    h("span", {class: "small muted"}, `${tour.stops.length} ${tour.stops.length === 1 ? "stop" : "stops"}`)),
    h("p", null, topics));
}

export function tourList(choices: TourChoice[], title = "Choose a tour") {
  return h("section", {class: "tour-list"}, h("h2", null, title),
    h("ul", null, ...choices.map(item)));
}

export function repoTourList(client: RepoReader, entries: Iterable<TreeEntry>, href: (path: string) => string, embedded: TourChoice[] = [], ref?: string) {
  const files = Array.from(entries).filter(entry => entry.type === "blob" && isTourPath(entry.path));
  if (!files.length && !embedded.length) return undefined;
  const section = tourList(embedded);
  const list = section.querySelector("ul")!;
  let shown = 0;
  const more = h("button", {class: "btn btn-sm", type: "button"}, "Show more tours");
  async function showBatch() {
    more.disabled = true;
    const batch = files.slice(shown, shown + 8);
    shown += batch.length;
    more.hidden = shown >= files.length;
    await Promise.all(batch.map(async entry => {
      const link = href(entry.path);
      const row = h("li", null, h("a", {href: link}, entry.path.split("/").pop()!));
      list.append(row);
      try {
        const tour = await openTourFile(client, entry, ref);
        row.replaceWith(item({tour, href: link}));
      } catch {
        row.append(h("p", null, "Tour details unavailable."));
      }
    }));
    more.disabled = false;
  }
  more.onclick = showBatch;
  section.append(more);
  void showBatch();
  return section;
}
