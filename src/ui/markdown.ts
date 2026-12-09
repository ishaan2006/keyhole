import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import { marked } from "marked";
import { h } from "../dom";
import { imageMime, resolveRepoLink } from "../files";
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

/** Render repository Markdown safely: sanitized HTML, repo-relative links and images resolved through `ctx`. */
export function renderMarkdown(text: string, fromPath: string, ctx: MarkdownContext): HTMLElement {
  const el = h("div", { class: "markdown" });
  const html = marked.parse(text, { gfm: true, async: false }) as string;
  el.innerHTML = DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form", "input", "button"], FORBID_ATTR: ["style"] });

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
  for (const img of el.querySelectorAll<HTMLImageElement>("img[src]")) {
    img.referrerPolicy = "no-referrer";
    img.loading = "lazy";
    const target = resolveRepoLink(fromPath, img.getAttribute("src")!);
    if (target === undefined) continue;
    const entry = ctx.entry(target);
    img.removeAttribute("src");
    if (!entry || entry.type !== "blob") continue;
    ctx.load(entry.sha).then(
      (b) => (img.src = ctx.objectUrl(b, imageMime(target) ?? "application/octet-stream")),
      () => {},
    );
  }
  for (const quote of el.querySelectorAll("blockquote")) alertBox(quote);
  for (const c of el.querySelectorAll<HTMLElement>("pre code")) {
    const m = /language-([\w-]+)/.exec(c.className);
    if (m && hljs.getLanguage(m[1])) {
      c.innerHTML = hljs.highlight(c.textContent ?? "", { language: m[1], ignoreIllegals: true }).value;
      c.classList.add("hljs");
    }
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
