import { h } from "../dom";

const SVG = "http://www.w3.org/2000/svg";

/** Keyhole mark: a circle over a tapered slot. */
export function logo(size = 22): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("logo");
  const bg = document.createElementNS(SVG, "rect");
  bg.setAttribute("x", "1");
  bg.setAttribute("y", "1");
  bg.setAttribute("width", "22");
  bg.setAttribute("height", "22");
  bg.setAttribute("rx", "6");
  bg.classList.add("logo-bg");
  const hole = document.createElementNS(SVG, "path");
  hole.setAttribute("d", "M12 5.5a3.5 3.5 0 0 0-1.9 6.44L9 18.5h6l-1.1-6.56A3.5 3.5 0 0 0 12 5.5Z");
  hole.classList.add("logo-hole");
  svg.append(bg, hole);
  return svg;
}

export function brand(): HTMLAnchorElement {
  return h("a", { href: "#/", class: "brand" }, logo(), h("span", null, "Keyhole"));
}

export function notice(kind: "info" | "warn" | "error" | "ok", ...children: (Node | string)[]): HTMLDivElement {
  return h("div", { class: `notice notice-${kind}`, role: kind === "error" ? "alert" : "status" }, ...children);
}

export function spinner(label = "Loading"): HTMLDivElement {
  return h("div", { class: "loading", role: "status" }, h("span", { class: "spin" }), label);
}

/** "owner/repo" of this deployment; the deploy workflow sets it, so forks point at themselves. */
export const REPO = typeof __KEYHOLE_REPO__ === "string" ? __KEYHOLE_REPO__ : "ishaan2006/keyhole";
export const REPO_URL = "https://github.com/" + REPO;
/** Keyhole servers this build may call (docs/SERVER.md); empty when none is configured. */
export const SERVERS: string[] = typeof __KEYHOLE_SERVERS__ === "undefined" ? [] : __KEYHOLE_SERVERS__;
