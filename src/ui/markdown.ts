import DOMPurify from "dompurify";
import { marked } from "marked";
import { h } from "../dom";
import { imageMime, resolveRepoLink } from "../files";
import { highlightInto } from "./highlight";
import type { TreeEntry } from "../github";

/** How a rendered document reaches the repository it came from. */
export interface MarkdownContext {
  /** Link for a repo-relative path mentioned in the document. */
  link(path: string): string;
  entry(path: string): TreeEntry | undefined;
  load(sha: string): Promise<Uint8Array>;
  /** Creates a URL for image bytes. The caller is responsible for revoking it. */
  objectUrl(bytes: Uint8Array, type: string): string;
}

/** Attributes that make the browser fetch something by themselves. */
const FETCHING = ["src", "srcset", "poster", "href", "xlink:href", "background"];
const EXTERNAL = /^\s*(?:https?:)?\/\//i;
const PARKED = "data-keyhole-";

/** Once a viewer allows outside images, keep allowing them until the tab closes. Held in memory only. */
let externalAllowed = false;

/**
 * Sanitize, and park every fetching attribute before the HTML reaches the live page. DOMPurify
 * parses in an inert document, so nothing loads until we choose: repository images load through
 * `ctx`, and images from other websites wait for the viewer's consent, because loading them
 * tells those sites the viewer's IP address (GitHub hides it with an image proxy; Keyhole can't).
 */
function sanitize(html: string): string {
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    for (const attr of FETCHING) {
      if (attr === "href" && node.tagName !== "image" && node.tagName !== "use") continue;
      const value = node.getAttribute(attr);
      if (value === null) continue;
      if (attr === "src" || EXTERNAL.test(value)) {
        node.setAttribute(PARKED + attr.replace(":", "-"), value);
        node.removeAttribute(attr);
      }
    }
  });
  try {
    return DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form", "input", "button"], FORBID_ATTR: ["style"] });
  } finally {
    DOMPurify.removeHook("afterSanitizeAttributes");
  }
}

function restoreExternal(el: HTMLElement): void {
  for (const attr of FETCHING) {
    const parked = PARKED + attr.replace(":", "-");
    for (const node of el.querySelectorAll(`[${CSS.escape(parked)}]`)) {
      const value = node.getAttribute(parked)!;
      node.removeAttribute(parked);
      if (EXTERNAL.test(value)) node.setAttribute(attr, value);
    }
  }
}

/** Render repository Markdown safely: sanitized HTML, repo-relative links and images resolved through `ctx`. */
export function renderMarkdown(text: string, fromPath: string, ctx: MarkdownContext): HTMLElement {
  const el = h("div", { class: "markdown" });
  const html = marked.parse(text, { gfm: true, async: false }) as string;
  el.innerHTML = sanitize(html);

  for (const a of el.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const href = a.getAttribute("href")!;
    const target = resolveRepoLink(fromPath, href);
    if (target !== undefined) {
      a.setAttribute("href", ctx.link(target));
    } else if (!href.startsWith("#")) {
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    }
  }
  for (const img of el.querySelectorAll<HTMLImageElement>(`img[${PARKED}src]`)) {
    img.referrerPolicy = "no-referrer";
    img.loading = "lazy";
    const src = img.getAttribute(PARKED + "src")!;
    if (EXTERNAL.test(src)) continue;
    img.removeAttribute(PARKED + "src");
    const target = resolveRepoLink(fromPath, src);
    if (target === undefined) continue;
    const entry = ctx.entry(target);
    if (!entry || entry.type !== "blob") continue;
    ctx.load(entry.sha).then(
      (b) => (img.src = ctx.objectUrl(b, imageMime(target) ?? "application/octet-stream")),
      () => {},
    );
  }
  for (const quote of el.querySelectorAll("blockquote")) alertBox(quote);
  for (const c of el.querySelectorAll<HTMLElement>("pre code")) {
    const m = /language-([\w-]+)/.exec(c.className);
    if (m) highlightInto(c, m[1]);
  }
  for (const node of el.querySelectorAll<HTMLElement>("img, source, video, image")) node.setAttribute("referrerpolicy", "no-referrer");
  // Count what comes from elsewhere; drop parked repo-relative sources other than images (Keyhole can't serve them).
  const external = new Set<Element>();
  for (const attr of FETCHING) {
    const parked = PARKED + attr.replace(":", "-");
    for (const node of el.querySelectorAll(`[${CSS.escape(parked)}]`)) {
      if (EXTERNAL.test(node.getAttribute(parked)!)) external.add(node.closest("picture") ?? node);
      else node.removeAttribute(parked);
    }
  }
  const outside = external.size;
  if (outside && externalAllowed) restoreExternal(el);
  else if (outside) {
    const show = h("button", { type: "button", class: "btn btn-sm" }, "Show images");
    const bar = h("div", { class: "external-images" },
      h("span", null, `${outside} ${outside === 1 ? "image comes" : "images come"} from other websites. Loading ${outside === 1 ? "it" : "them"} lets those sites see your IP address.`), show);
    show.addEventListener("click", () => {
      externalAllowed = true;
      restoreExternal(el);
      bar.remove();
    });
    el.prepend(bar);
  }
  return el;
}

const ALERTS: Record<string, string> = { note: "Note", tip: "Tip", important: "Important", warning: "Warning", caution: "Caution" };

/** GitHub's `> [!NOTE]` syntax: turn a matching blockquote into a labelled callout. Runs after sanitizing and edits text only. */
function alertBox(quote: HTMLQuoteElement) {
  const first = quote.firstElementChild;
  const text = first?.tagName === "P" ? first.firstChild : null;
  if (!first || !text || text.nodeType !== Node.TEXT_NODE) return;
  const m = /^\s*\[!(note|tip|important|warning|caution)\][ \t]*(?:\r?\n)?/i.exec(text.textContent ?? "");
  if (!m) return;
  const kind = m[1].toLowerCase();
  text.textContent = (text.textContent ?? "").slice(m[0].length);
  if (!first.textContent?.trim() && !first.querySelector("img")) first.remove();
  quote.classList.add("markdown-alert", `markdown-alert-${kind}`);
  quote.prepend(h("p", { class: "markdown-alert-title" }, ALERTS[kind]));
}
