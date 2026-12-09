import "./style.css";
import { renderPublicTour } from "./ui/public-tour";
import { clear } from "./dom";
import { parseHash } from "./link";
import { renderCreate } from "./ui/create";
import { renderHome } from "./ui/home";
import { renderServer } from "./ui/server";
import { renderSnapshot } from "./ui/snapshot";
import { renderPublicRepo, renderShare, resetViewer } from "./ui/viewer";

const root = document.getElementById("app")!;
let last: string | undefined;

/**
 * Only the home page asks to be indexed. Crawlers never see a URL fragment, so
 * share links can't be indexed anyway; this is a second line of defense for any
 * crawler that renders the page with a fragment attached.
 */
function setIndexable(ok: boolean) {
  let meta = document.querySelector<HTMLMetaElement>('meta[name="robots"]');
  if (ok) {
    meta?.remove();
    return;
  }
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "robots";
    document.head.append(meta);
  }
  meta.content = "noindex, nofollow";
}

function route() {
  const hash = location.hash;
  const r0 = parseHash(hash.startsWith("#/") ? hash : "");
  setIndexable(r0.kind === "home" && !hash.startsWith("#/demo") && !hash.startsWith("#/tour/"));

  if (hash === "#/demo" || hash.startsWith("#/demo/") || hash.startsWith("#/tour/")) {
    resetViewer();
    last = "tour";
    clear(root);
    void renderPublicTour(root, hash);
    window.scrollTo(0, 0);
    return;
  }

  // Plain in-page anchors (#how) scroll instead of routing.
  if (hash && !hash.startsWith("#/")) {
    document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView({ behavior: "smooth" });
    if (last !== undefined) return;
  }

  const r = r0;
  if (r.kind !== "share" && r.kind !== "repo") resetViewer(); // drop any decoded token from memory

  if (r.kind === "share") {
    if (last !== "share") clear(root);
    last = "share";
    void renderShare(root, r.payload, r.path, r.ref, r.tourNumber, r.view, r.lines);
    window.scrollTo(0, 0);
    return;
  }
  if (r.kind === "repo") {
    if (last !== "repo") clear(root);
    last = "repo";
    void renderPublicRepo(root, r.owner, r.repo, r.path, r.ref, r.view, r.lines);
    window.scrollTo(0, 0);
    return;
  }
  clear(root);
  last = r.kind;
  if (r.kind === "new") renderCreate(root);
  else if (r.kind === "server") renderServer(root);
  else if (r.kind === "snapshot") renderSnapshot(root);
  else renderHome(root);
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", route);
route();
