type Highlighter = typeof import("highlight.js/lib/common").default;

let loading: Promise<Highlighter> | undefined;

/** highlight.js is the largest dependency, so it loads on first use instead of with the page. */
export function loadHighlighter(): Promise<Highlighter> {
  loading ??= import("highlight.js/lib/common").then((m) => m.default);
  loading.catch(() => (loading = undefined));
  return loading;
}

/** Show plain text right away, then add colours once the highlighter has loaded. */
export function highlightInto(code: HTMLElement, lang: string | undefined): void {
  if (!lang) return;
  const text = code.textContent ?? "";
  loadHighlighter().then((hljs) => {
    if (!hljs.getLanguage(lang) || code.textContent !== text) return;
    code.innerHTML = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
    code.classList.add("hljs");
  }, () => {});
}
