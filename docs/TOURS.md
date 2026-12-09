# Guided code tours

A tour walks a reader through one code path at an exact Git commit. The browser editor and agent workflow use the same JSON. Each stop displays its note and the selected source lines. Readers can move in either direction, jump to any stop or open the full file.

[Try Keyhole’s source tour](https://ishaan2006.github.io/keyhole/#/demo) · [Example manifest](../.keyhole/tours/1-three-kinds-of-link.json) · [JSON Schema](../public/tour.schema.json)

## Create one in the browser

In **Create a share link**, check your repository token, choose the branch and select **Add guided tours to the opening page**. Choose a file, enter its first and last line numbers, and explain what the reader should notice. Add or reorder stops and preview the tour. Give each tour a title and a short description of what readers will learn. Select **Add another tour** to create or import a different walkthrough. **Create link** includes the menu in the usual share link, with optional passphrase protection. Readers pick a tour on the opening page and can use **All tours** to choose another. Each tour reads its own pinned revision. The token still grants repository-wide read access.

You can also import an agent’s JSON or download your draft to continue later. Downloads contain the tour title, commit and stops. Keep credentials out of titles and notes. Draft edits live in the tab until you download them or create a link.

## Attach a visualization

Commit your image or standalone HTML file alongside the code. In a stop, select **Attach a visualization**, choose the file, and describe what it shows. Add a caption if readers need more context. **Preview tour** displays images immediately. Readers choose **Run visualization** to start an interactive HTML file and **Stop visualization** to close it.

Agents can add the same optional object to a stop. For example, given an author-supplied file:

```json
{
  "title": "Schedule queued jobs",
  "file": "src/queue.ts",
  "start": 12,
  "end": 18,
  "note": "A waiting job starts when a worker becomes available.",
  "visualization": {
    "file": "docs/queue-timeline.html",
    "alt": "Arrival and completion times for jobs on two workers",
    "caption": "Move the concurrency slider to see which jobs wait."
  }
}
```

Use SVG, PNG, JPEG, GIF, WebP, AVIF, BMP, ICO, or self-contained UTF-8 HTML, up to 10 MiB per file. Bundle JavaScript, styles, fonts and data in the HTML. The sandbox supports inline scripts and embedded assets. External libraries, API calls and repository-relative dependencies must be bundled before sharing. Files are read from the tour’s pinned commit using the same access as the source code.

## Give this to your coding agent

> Write a Keyhole guided tour for a new contributor. Follow one real request from entry point to visible result. Read the files at a full commit SHA and choose three to five short, meaningful excerpts. Give each stop a descriptive title and explain what decision the code makes, why it matters, and how it leads to the next stop. Use exact repository-relative paths and inclusive, 1-based line numbers. When the author supplies a visualization, reference its existing file and add a description. Check every excerpt and asset path against the pinned revision. For each topic, give the tour a distinct title and an optional `description` of up to 400 characters for the opening page. Save version 1 JSON under .keyhole/tours/ and validate it with Keyhole’s tour checker. Return the file and validation result.

A manifest needs no credentials. An editor or coding agent can use the published schema with the optional JSON property `"$schema": "https://ishaan2006.github.io/keyhole/tour.schema.json"`. Source text stays in Git. Example notes live in the sample manifest above.

With Node 22.13+ and a checkout of Keyhole, validate any repository locally, without installing packages:

```sh
node --experimental-strip-types /path/to/keyhole/scripts/check-tour.mjs .keyhole/tours/onboarding.json .
```

In Keyhole itself, use `npm run tour:check -- .keyhole/tours/1-three-kinds-of-link.json`. A successful check exits zero. Failures name the invalid field or stop. The checker reads Git objects at the pinned commit, including when the working tree has since changed.

## Share a tour file

Commit a manifest under `.keyhole/tours/<name>.json`. The repository opening page lists each manifest under **Choose a tour**, using its title, description and stop count. Older manifests show the first few stop titles as a summary. A link to that file opens the tour. In private repositories, use the regular Keyhole share flow and set the starting file to the manifest path.

For public repositories, anyone can construct a credential-free link:

```text
https://ishaan2006.github.io/keyhole/#/tour/OWNER/REPO/MANIFEST_COMMIT/FILENAME.json
```

Omit `/FILENAME.json` to share the menu of all tours in that revision. The menu also shows the repository's top-level README below the tour list. Use the full SHA of the commit containing the manifest in the URL. Inside the manifest, pin the earlier source commit you inspected. URL-encode the filename if needed. Public tours read GitHub anonymously and share its unauthenticated API rate limit. Private tours use the repository token in the share link.
