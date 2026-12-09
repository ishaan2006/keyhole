import hljs from "highlight.js/lib/common";
import { languageFor } from "../files";
import { downloadBytes, formatBytes, h } from "../dom";
import { GitHubClient, type TreeEntry } from "../github";
import { excerpt, parseTour, readTour, sourceLines, SOURCE_BYTES, TOUR_BYTES, type Tour, type TourStop, VISUAL_BYTES, visualMime } from "../tour";
import { notice, spinner } from "./common";

import { tourFigure } from "./tour-visualization";

function action(text: string, click: () => void) {
  return h("button", {type: "button", class: "btn btn-sm", onclick: click}, text);
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Index each immutable revision once, including when several stops use the same file. */
export function tourSources(client: GitHubClient) {
  const revisions = new Map<string, Promise<Map<string, TreeEntry>>>();
  async function files(commit: string) {
    let pending = revisions.get(commit);
    if (!pending) {
      pending = client.getTree(commit).then(tree => new Map(tree.entries.filter(e => e.type === "blob").map(e => [e.path, e])));
      revisions.set(commit, pending);
      pending.catch(() => revisions.delete(commit));
    }
    return pending;
  }
  async function loadBlob(commit: string, path: string, limit: number) {
    const file = (await files(commit)).get(path);
    if (!file) throw new Error(`${path} was not found at ${commit.slice(0, 7)}.`);
    const tooLarge = () => new Error(`${path} exceeds the ${formatBytes(limit)} limit.`);
    if ((file.size ?? 0) > limit) throw tooLarge();
    const bytes = await client.getBlob(file.sha);
    if (bytes.length > limit) throw tooLarge();
    return bytes;
  }
  const source = (commit: string, path: string) => loadBlob(commit, path, SOURCE_BYTES);
  const visual = (commit: string, path: string) => loadBlob(commit, path, VISUAL_BYTES);
  async function lines(commit: string, stop: TourStop) {
    return excerpt(await source(commit, stop.file), stop);
  }
  return {files, lines, source, visual};
}

export function tourReader(tour: Tour, sources: ReturnType<typeof tourSources>, fileLink?: (stop: TourStop) => string) {
  const panel = h("section", {class: "tour-reader", "aria-label": "Guided code tour"});
  const content = h("div", {class: "tour-stop", "aria-live": "polite"});
  const picker = h("select", {"aria-label": "Go to tour stop"}, ...tour.stops.map((stop, i) => h("option", {value: i}, `${i + 1}. ${stop.title}`)));
  let index = 0;
  const previous = action("Previous", () => show(index - 1));
  const next = action("Next", () => show(index + 1));
  const progress = h("span", {class: "small muted"});
  function show(i: number) {
    index = i;
    picker.value = String(i);
    previous.disabled = i === 0;
    next.disabled = i === tour.stops.length - 1;
    progress.textContent = `Stop ${i + 1} of ${tour.stops.length}`;
    const stop = tour.stops[i];
    const address = `${stop.file} · lines ${stop.start}–${stop.end}`;
    const snippet = h("div", {class: "tour-snippet"}, spinner("Loading lines"));
    content.replaceChildren(h("h3", null, stop.title), h("p", {class: "tour-note"}, stop.note));
    const visual = stop.visualization;
    if (visual) content.append(tourFigure(visual, () => sources.visual(tour.commit, visual.file)));
    content.append(h("div", {class: "tour-location"}, fileLink ? h("a", {href: fileLink(stop)}, address) : address,
      h("code", null, tour.commit.slice(0, 7))), snippet);
    sources.lines(tour.commit, stop).then(lines => {
      const numbers = lines.map((_, n) => String(stop.start + n)).join("\n");
      const code = h("code", null, lines.join("\n"));
      const lang = languageFor(stop.file);
      if (lang && hljs.getLanguage(lang)) code.innerHTML = hljs.highlight(code.textContent!, {language: lang, ignoreIllegals: true}).value;
      snippet.replaceChildren(h("div", {class: "code", tabindex: "0", "aria-label": address},
        h("pre", {class: "gutter", "aria-hidden": "true"}, numbers), h("pre", {class: "src"}, code)));
    }, error => snippet.replaceChildren(notice("error", errorMessage(error)), action("Retry", () => show(index))));
  }
  picker.onchange = () => show(Number(picker.value));
  panel.append(h("h2", null, tour.title), picker, content, h("div", {class: "tour-nav"}, progress, previous, next));
  show(0);
  return panel;
}

function input(label: string, value = "", type = "text") {
  return h("input", {type, value, "aria-label": label, min: type === "number" ? 1 : undefined});
}
function field(name: string, control: HTMLElement) {
  return h("label", {class: "field"}, h("strong", null, name), control);
}

let editorId = 0;

export function tourEditor(client: GitHubClient, defaultCommit: string, initial?: Tour, open = false) {
  let commit = initial?.commit ?? defaultCommit;
  const sources = tourSources(client);
  const title = input("Tour title", initial?.title);
  const description = input("What will readers learn? (optional)", initial?.description);
  description.maxLength = 400;
  const rows = h("div", {class: "tour-rows"});
  const status = h("div", {"aria-live": "polite"});
  const id = ++editorId;
  const fileList = h("datalist", {id: `tour-files-${id}`});
  const visualList = h("datalist", {id: `tour-visuals-${id}`});
  const revision = h("code");
  const details = h("details", {class: "tour-editor", open});
  function updateRevision() {
    const requested = commit;
    revision.textContent = commit.slice(0, 7);
    fileList.replaceChildren();
    visualList.replaceChildren();
    sources.files(commit).then(files => {
      if (requested !== commit) return;
      const paths = Array.from(files.keys());
      fileList.replaceChildren(...paths.slice(0, 4000).map(path => h("option", {value: path})));
      visualList.replaceChildren(...paths.filter(path => visualMime(path)).slice(0, 4000).map(path => h("option", {value: path})));
    }, error => { if (requested === commit) status.replaceChildren(notice("error", errorMessage(error))); });
  }
  function add(stop?: TourStop) {
    const title = input("Stop title", stop?.title);
    const file = input("File path", stop?.file);
    file.setAttribute("list", fileList.id);
    const start = input("First line", String(stop?.start ?? 1), "number");
    const end = input("Last line", String(stop?.end ?? 1), "number");
    const picker = h("div");
    let selectionRequest = 0;
    file.oninput = () => { selectionRequest++; picker.replaceChildren(); };
    const choose = action("Choose lines from file", async () => {
      const request = ++selectionRequest;
      picker.replaceChildren(spinner("Loading source"));
      try {
        const path = file.value.trim();
        const lines = sourceLines(await sources.source(commit, path), path);
        if (request !== selectionRequest) return;
        if (!lines.length) throw new Error("Choose a file with at least one source line.");
        let page = Math.floor((Math.min(lines.length, Math.max(1, start.valueAsNumber || 1)) - 1) / 80);
        let anchor: number | undefined;
        const draw = () => {
          const first = page * 80;
          const list = h("div", {class: "line-picker"});
          for (const [offset, text] of lines.slice(first, first + 80).entries()) {
            const n = first + offset + 1;
            const button = h("button", {type: "button", "aria-label": `Line ${n}: ${text}`,
              "aria-pressed": String(n >= start.valueAsNumber && n <= end.valueAsNumber)},
              h("span", {class: "line-number"}, String(n)), h("code", null, text || " "));
            button.onclick = () => {
              const from = anchor ?? n;
              start.value = String(Math.min(from, n));
              end.value = String(Math.max(from, n));
              anchor = anchor === undefined ? n : undefined;
              status.replaceChildren();
              draw();
              picker.querySelectorAll<HTMLButtonElement>(".line-picker button")[offset]?.focus();
            };
            list.append(button);
          }
          const back = action("Earlier lines", () => { page--; draw(); });
          const forward = action("Later lines", () => { page++; draw(); });
          back.disabled = first === 0;
          forward.disabled = first + 80 >= lines.length;
          picker.replaceChildren(h("p", {class: "small"}, anchor === undefined ? "Select the first line, then the last." : `First line ${anchor}. Select the other end of the range.`),
            list, h("div", {class: "actions"}, back, forward, action("Done", () => { picker.replaceChildren(); choose.focus(); })));
        };
        draw();
      } catch (error) { if (request === selectionRequest) picker.replaceChildren(notice("error", errorMessage(error))); }
    });
    const note = h("textarea", {rows: 3, "aria-label": "Note"}, stop?.note);
    const attach = h("input", {type: "checkbox", checked: Boolean(stop?.visualization)});
    const visualFile = input("Visualization file", stop?.visualization?.file);
    visualFile.setAttribute("list", visualList.id);
    const alt = input("Visualization description", stop?.visualization?.alt);
    const caption = input("Caption (optional)", stop?.visualization?.caption);
    const visualFields = h("div", {hidden: !attach.checked}, field("Visualization file", visualFile),
      h("small", {class: "muted"}, "Choose an image or self-contained HTML file at this revision, up to 10 MiB."),
      field("Visualization description", alt), field("Caption (optional)", caption));
    attach.onchange = () => { visualFields.hidden = !attach.checked; if (attach.checked) visualFile.focus(); };
    const row = h("fieldset", null, h("legend"), field("Stop title", title), field("File path", file), choose, picker,
      h("div", {class: "grid2"}, field("First line", start), field("Last line", end)), field("Note", note),
      h("label", null, attach, " Attach a visualization"), visualFields);
    const up = action("Move up", () => { if (row.previousElementSibling) rows.insertBefore(row, row.previousElementSibling); refresh(); });
    const down = action("Move down", () => { if (row.nextElementSibling) rows.insertBefore(row.nextElementSibling, row); refresh(); });
    row.append(h("div", {class: "actions stop-actions"}, up, down, action("Remove", () => { row.remove(); refresh(); })));
    rows.append(row);
    values.set(row, () => ({title: title.value, file: file.value, start: start.valueAsNumber, end: end.valueAsNumber, note: note.value,
      ...(attach.checked ? {visualization: {file: visualFile.value, alt: alt.value, ...(caption.value.trim() ? {caption: caption.value} : {})}} : {})}));
    refresh();
  }
  const values = new WeakMap<Element, () => TourStop>();
  function refresh() {
    Array.from(rows.children).forEach((row, i) => {
      row.querySelector("legend")!.textContent = `Stop ${i + 1}`;
      const [up, down] = row.querySelectorAll<HTMLButtonElement>(".stop-actions button");
      up.disabled = i === 0;
      down.disabled = i === rows.children.length - 1;
    });
    status.replaceChildren();
  }
  const importFile = h("input", {type: "file", accept: ".json,application/json"});
  importFile.onchange = async () => {
    const file = importFile.files?.[0];
    if (!file) return;
    try {
      if (file.size > TOUR_BYTES) throw new Error("Tour exceeds 256 KiB.");
      const tour = readTour(new Uint8Array(await file.arrayBuffer()));
      commit = tour.commit;
      title.value = tour.title;
      description.value = tour.description ?? "";
      rows.replaceChildren();
      tour.stops.forEach(add);
      updateRevision();
    } catch (error) { status.replaceChildren(notice("error", errorMessage(error))); }
    importFile.value = "";
  };
  async function readValidated() {
    const tour = parseTour({version: 1, title: title.value, description: description.value.trim() || undefined, commit, stops: Array.from(rows.children, row => values.get(row)!())});
    for (const stop of tour.stops) {
      await sources.lines(tour.commit, stop);
      if (stop.visualization) await sources.visual(tour.commit, stop.visualization.file);
    }
    return tour;
  }
  async function finish(download: boolean) {
    const result = h("div", null, spinner("Checking tour stops"));
    status.replaceChildren(result);
    try {
      const tour = await readValidated();
      if (!status.contains(result)) return;
      if (download) {
        const bytes = new TextEncoder().encode(JSON.stringify(tour, null, 2) + "\n");
        if (bytes.length > TOUR_BYTES) throw new Error("Shorten the tour to fit within 256 KiB.");
        downloadBytes(bytes, (tour.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "tour") + ".json", "application/json");
        result.replaceChildren(notice("ok", "Commit the downloaded JSON under .keyhole/tours/ and share the link to that file."));
      } else result.replaceChildren(tourReader(tour, sources));
    } catch (error) { result.replaceChildren(notice("error", errorMessage(error))); }
  }
  details.append(h("summary", null, initial ? "Edit this tour" : "Create a guided tour"),
    h("p", null, "Choose the lines a reader should see and explain what happens there. Source revision ", revision, "."),
    h("p", {class: "small"}, h("a", {href: "https://github.com/ishaan2006/keyhole/blob/main/docs/TOURS.md", target: "_blank", rel: "noreferrer"}, "Authoring tours with an agent")),
    field("Import tour JSON", importFile), field("Tour title", title), field("What will readers learn? (optional)", description), fileList, visualList, rows,
    h("div", {class: "actions"}, action("Add stop", () => add()), action("Preview tour", () => finish(false)), action("Download tour JSON", () => finish(true))), status);
  details.addEventListener("input", event => {
    if (!status.contains(event.target as Node)) status.replaceChildren();
  });
  details.addEventListener("toggle", () => { if (details.open) updateRevision(); });
  if (initial) initial.stops.forEach(add); else add();
  return {element: details, readValidated};
}

export async function openTourFile(client: GitHubClient, entry: TreeEntry) {
  if ((entry.size ?? 0) > TOUR_BYTES) throw new Error(`Tour exceeds ${formatBytes(TOUR_BYTES)}.`);
  return readTour(await client.getBlob(entry.sha));
}
