const SVG = "http://www.w3.org/2000/svg";

type Theme = "auto" | "light" | "dark";
const ORDER: Theme[] = ["auto", "light", "dark"];
const NAME: Record<Theme, string> = { auto: "Auto (matches your device)", light: "Light", dark: "Dark" };

/**
 * Held in memory only, like everything else in Keyhole: nothing is written to storage,
 * so each visit starts on Auto. The choice lasts until the tab is reloaded or closed.
 */
let current: Theme = "auto";

function icon(theme: Theme): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = (d: string, fill = false) => {
    const p = document.createElementNS(SVG, "path");
    p.setAttribute("d", d);
    if (fill) p.setAttribute("fill", "currentColor");
    svg.append(p);
  };
  if (theme === "light") {
    const sun = document.createElementNS(SVG, "circle");
    sun.setAttribute("cx", "12");
    sun.setAttribute("cy", "12");
    sun.setAttribute("r", "4");
    svg.append(sun);
    path("M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4");
  } else if (theme === "dark") {
    path("M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a6.5 6.5 0 0 0 11 11Z");
  } else {
    const ring = document.createElementNS(SVG, "circle");
    ring.setAttribute("cx", "12");
    ring.setAttribute("cy", "12");
    ring.setAttribute("r", "8.5");
    svg.append(ring);
    path("M12 3.5a8.5 8.5 0 0 0 0 17Z", true);
  }
  return svg;
}

function apply(theme: Theme) {
  current = theme;
  if (theme === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

/** A button in the top bar that cycles Auto → Light → Dark. */
export function themeToggle(): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "theme-toggle";
  const render = () => {
    const next = ORDER[(ORDER.indexOf(current) + 1) % ORDER.length];
    button.replaceChildren(icon(current));
    button.title = `Theme: ${NAME[current]}. Switch to ${NAME[next].split(" ")[0]}.`;
    button.setAttribute("aria-label", button.title);
  };
  button.addEventListener("click", () => {
    apply(ORDER[(ORDER.indexOf(current) + 1) % ORDER.length]);
    render();
  });
  render();
  return button;
}
