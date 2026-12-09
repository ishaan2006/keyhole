import { demoTours } from "./demo-tours";
import { tourList } from "./tour-list";
import { h } from "../dom";
import { brand, REPO_URL } from "./common";
import { themeToggle } from "./theme";

export function renderHome(root: HTMLElement): void {
  document.title = "Keyhole: share a private GitHub repo with a link";
  root.append(
    h("header", { class: "topbar" }, brand(), h("nav", null, h("a", { href: REPO_URL, target: "_blank", rel: "noopener noreferrer" }, "Source")), themeToggle()),
    h(
      "main",
      { class: "page home" },
      h("section", { class: "hero" },
        h("h1", null, "Anyone with the link can view your private repo."),
        h("p", { class: "lede" },
          "Keyhole turns a read-only GitHub token into a share link, like Google Drive's “anyone with the link” setting. ",
          "Your repo stays private. Viewers don't need a GitHub account. Delete the token and the link stops working.",
        ),
        h("div", { class: "actions" },
          h("a", { href: "#/new", class: "btn btn-primary" }, "Create a share link"),
        ),
      ),
      tourList(demoTours, "Explore Keyhole’s source"),
      h("section", { class: "uses" },
        h("h2", null, "Made for"),
        h("ul", { class: "cards" },
          card("Paper reviewers", "Journals want the code. You want it private until publication."),
          card("Recruiters", "Put a class project on your resume without making the repo public."),
          card("Feedback rounds", "Reviewers always see the latest commit, whenever they get to it."),
        ),
      ),
      h("section", { id: "how", class: "how" },
        h("h2", null, "How it works"),
        h("ol", { class: "steps" },
          h("li", null, h("strong", null, "Make a token. "), "Keyhole opens GitHub's token page prefilled with read-only Contents access and an expiry. You pick the one repo."),
          h("li", null, h("strong", null, "Paste it here. "), "Keyhole checks the token in your browser and builds the link. Add a passphrase if you want a second factor."),
          h("li", null, h("strong", null, "Share the link. "), "The token rides in the part of the URL after #, which browsers never send to any server. Viewers' browsers talk straight to GitHub."),
          h("li", null, h("strong", null, "Revoke any time. "), "Delete the token on GitHub. Every link built from it dies immediately."),
        ),
      ),
      h("section", { class: "honest" },
        h("h2", null, "What to know before you share"),
        h("ul", null,
          h("li", null, "The link is the key. Anyone who gets it can read the repo until the token expires or you delete it. Use a passphrase for anything sensitive."),
          h("li", null, "The branch you pick is where viewers land, not a hard wall. A technical viewer can use the token to read every branch and the full history. To share less, use a server link limited to a branch or folder, or a snapshot of one revision."),
          h("li", null, "Issues, pull requests, settings and Actions secrets stay hidden: the token only has Contents and Metadata read access. Anything committed to the repo, including old commits, is visible."),
          h("li", null, "Keyhole needs no server, no database and no analytics. It is a static page you can host yourself. An optional server you run on your own Cloudflare account keeps the token out of links entirely."),
        ),
        h("p", null, h("a", { href: `${REPO_URL}/blob/main/SECURITY.md`, target: "_blank", rel: "noopener noreferrer" }, "Read the full threat model")),
      ),
    ),
    h("footer", { class: "foot" }, "Free and open source under the MIT license. ", h("a", { href: REPO_URL, target: "_blank", rel: "noopener noreferrer" }, "Contribute on GitHub"), "."),
  );
}

function card(title: string, body: string) {
  return h("li", { class: "card" }, h("h3", null, title), h("p", null, body));
}
