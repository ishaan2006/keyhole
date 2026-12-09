import { h } from "../dom";
import { visualMime, type TourVisualization } from "../tour";
import { notice, spinner } from "./common";

export function tourFigure(visual: TourVisualization, load: () => Promise<Uint8Array>) {
  const figure = h("figure", {class: "tour-figure"});
  const stage = h("div");
  const interactive = visualMime(visual.file) === "text/html";
  let attempt = 0;
  const run = h("button", {type: "button", class: "btn btn-sm"}, "Run visualization");
  const stop = h("button", {type: "button", class: "btn btn-sm"}, "Stop visualization");

  async function render() {
    const current = ++attempt;
    stage.replaceChildren(spinner("Loading visualization"));
    try {
      const bytes = await load();
      if (current !== attempt || !figure.isConnected) return;
      if (interactive) {
        const html = new TextDecoder("utf-8", {fatal: true}).decode(bytes);
        const frame = h("iframe", {title: visual.alt, sandbox: "allow-scripts", referrerpolicy: "no-referrer",
          src: import.meta.env.BASE_URL + "tour-frame.html"});
        // An opaque sandbox has no target origin. Send only the selected file,
        // once, to this specific child window.
        frame.addEventListener("load", () => {
          if (frame.isConnected) frame.contentWindow?.postMessage({html}, "*");
        }, {once: true});
        stage.replaceChildren(frame, stop);
      } else {
        const image = h("img", {alt: visual.alt});
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], {type: visualMime(visual.file)}));
        try {
          image.src = url;
          await image.decode();
          stage.replaceChildren(image);
        } finally {
          URL.revokeObjectURL(url);
        }
      }
    } catch {
      const retry = h("button", {type: "button", class: "btn btn-sm", onclick: render}, "Retry");
      stage.replaceChildren(notice("error", `Could not show ${visual.file}. Check the file at the pinned commit.`), retry);
    }
  }
  run.onclick = render;
  stop.onclick = () => { attempt++; stage.replaceChildren(run); run.focus(); };
  if (interactive) {
    figure.append(h("p", {class: "visual-description"}, visual.alt));
    stage.append(run);
  } else void render();
  figure.append(stage);
  if (visual.caption) figure.append(h("figcaption", null, visual.caption));
  return figure;
}
