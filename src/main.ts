import "./style.css";
import { clear } from "./dom";
import { parseHash } from "./link";
import { renderCreate } from "./ui/create";
import { renderHome } from "./ui/home";
import { renderShare, resetViewer } from "./ui/viewer";

const root = document.getElementById("app")!;
let last: string | undefined;

function route() {
  const hash = location.hash;

  // Plain in-page anchors (#how) scroll instead of routing.
  if (hash && !hash.startsWith("#/")) {
    document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView({ behavior: "smooth" });
    if (last !== undefined) return;
  }

  const r = parseHash(hash.startsWith("#/") ? hash : "");
  if (r.kind !== "share") resetViewer(); // drop any decoded token from memory

  if (r.kind === "share") {
    if (last !== "share") clear(root);
    last = "share";
    void renderShare(root, r.payload, r.path, r.ref);
    window.scrollTo(0, 0);
    return;
  }
  clear(root);
  last = r.kind;
  if (r.kind === "new") renderCreate(root);
  else renderHome(root);
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", route);
route();
