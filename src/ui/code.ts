import { h } from "../dom";
import { shareHash } from "../link";
import { loadHighlighter } from "./highlight";

export interface LineLink {
  payload: string;
  path: string;
  ref?: string;
}

function splitHighlightedLines(html: string, count: number): string[] {
  const parts = html.split("\n");
  if (parts.length > count && parts[parts.length - 1] === "") parts.pop();
  const open: string[] = [];
  const out = parts.map((line) => {
    const prefix = open.join("");
    const tagRe = /<span\b[^>]*>|<\/span>/g;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(line))) {
      if (m[0][1] === "/") open.pop();
      else open.push(m[0]);
    }
    return prefix + line + "</span>".repeat(open.length);
  });
  while (out.length < count) out.push("");
  return out.slice(0, count);
}

export function codeBlock(
  text: string,
  lang: string | undefined,
  opts: { range?: { start: number; end: number }; link?: LineLink; start?: number } = {},
): HTMLElement {
  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  const start = opts.start ?? 1;
  const code = h("code", { class: "hljs" });
  const gutter = h("pre", { class: "gutter", "aria-label": "Line numbers" }, ...lines.map((_, i) => {
    const n = start + i;
    const hit = opts.range && n >= opts.range.start && n <= opts.range.end;
    const label = String(n);
    return opts.link
      ? h("a", { href: shareHash(opts.link.payload, opts.link.path, opts.link.ref, undefined, { start: n, end: n }), class: `ln${hit ? " line-hit" : ""}`, id: `L${n}` }, label)
      : h("span", { class: `ln${hit ? " line-hit" : ""}` }, label);
  }));
  const setLines = (html: string[] | null) => {
    code.replaceChildren(...lines.map((line, i) => {
      const n = start + i;
      const hit = opts.range && n >= opts.range.start && n <= opts.range.end;
      const span = h("span", { class: `cline${hit ? " line-hit" : ""}`, "data-line": String(n) });
      if (html) {
        span.innerHTML = html[i] ?? "";
        // An empty line would collapse to zero height and pull every later line off its number.
        if (!span.textContent) span.append(" ");
      } else span.textContent = line || " ";
      return span;
    }));
  };
  setLines(null);
  if (opts.link) {
    let anchor: number | undefined;
    const lineNum = (t: EventTarget | null) => {
      const a = (t as HTMLElement | null)?.closest?.("a.ln");
      return a ? Number(a.textContent) : undefined;
    };
    const paint = (a: number, b: number) => {
      const [lo, hi] = [Math.min(a, b), Math.max(a, b)];
      gutter.querySelectorAll<HTMLElement>(".ln").forEach((el) => el.classList.toggle("line-hit", +(el.textContent || 0) >= lo && +(el.textContent || 0) <= hi));
      code.querySelectorAll<HTMLElement>(".cline").forEach((el) => { const n = +(el.dataset.line || 0); el.classList.toggle("line-hit", n >= lo && n <= hi); });
    };
    gutter.addEventListener("pointerdown", (e) => {
      const n = lineNum(e.target); if (n === undefined) return;
      anchor = n; paint(n, n); (gutter as HTMLElement).setPointerCapture?.((e as PointerEvent).pointerId); e.preventDefault();
    });
    gutter.addEventListener("pointermove", (e) => {
      if (anchor === undefined) return; const n = lineNum(e.target); if (n !== undefined) paint(anchor, n);
    });
    gutter.addEventListener("pointerup", (e) => {
      if (anchor === undefined) return; const n = lineNum(e.target) ?? anchor; const a = anchor; anchor = undefined;
      location.hash = shareHash(opts.link!.payload, opts.link!.path, opts.link!.ref, undefined, { start: Math.min(a, n), end: Math.max(a, n) });
    });
  }
  if (lang) {
    void (async () => {
      try {
        const hljs = await loadHighlighter();
        if (!hljs.getLanguage(lang) || !code.isConnected) return;
        const html = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
        setLines(splitHighlightedLines(html, lines.length));
        code.classList.add("hljs");
      } catch { /* keep plain text */ }
    })();
  }
  return h("div", { class: "code" }, gutter, h("pre", { class: "src" }, code));
}
