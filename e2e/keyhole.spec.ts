import { expect, test, type Page } from "@playwright/test";
import { encodeShare } from "../src/link";
import type { RepoReader } from "../src/github";
import { buildSnapshot, encodeSnapshotLink, sealSnapshot } from "../src/snapshot";
import { handle, type Env, type KVNamespace } from "../worker/src/index";
import { github, githubFetch, HEAD, OWNER, REPO } from "./fake-github";

const SERVER = "http://localhost:8787";
const GIST = "0123456789abcdef0123";
const ORIGIN = "http://localhost:4317";

// ---- fake services, installed per page ----

function memoryKV(): KVNamespace {
  const data = new Map<string, string>();
  return {
    async get(k) { return data.has(k) ? JSON.parse(data.get(k)!) : null; },
    async put(k, v) { data.set(k, v); },
    async delete(k) { data.delete(k); },
    async list({ prefix }) { return { keys: [...data.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
  };
}

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET, POST, DELETE", "Access-Control-Expose-Headers": "*" };
const IDS = { whole: "W".repeat(22), docs: "D".repeat(22), main: "M".repeat(22) };
let snapshot: { payload: string; body: string };
let scopedSnapshot: { payload: string; body: string };

/** Requests that left the page for anything other than the fakes. */
async function fakes(page: Page) {
  const outside: string[] = [];
  const env: Env = { LINKS: memoryKV(), GITHUB_TOKEN: "server-token", ADMIN_KEY: "x".repeat(32), ALLOWED_ORIGINS: ORIGIN };
  await env.LINKS.put("link:" + IDS.whole, JSON.stringify({ owner: OWNER, repo: REPO, createdAt: 1 }));
  await env.LINKS.put("link:" + IDS.docs, JSON.stringify({ owner: OWNER, repo: REPO, createdAt: 1, path: "docs" }));
  await env.LINKS.put("link:" + IDS.main, JSON.stringify({ owner: OWNER, repo: REPO, createdAt: 1, ref: "main", lockRef: true }));

  await page.route("https://api.github.com/**", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const p = new URL(req.url()).pathname;
    if (p.startsWith("/gists/")) {
      const body = p.endsWith("fedcba9876543210fedc") ? scopedSnapshot.body : snapshot.body;
      return route.fulfill({ status: 200, headers: { ...CORS, "Content-Type": "application/json" }, body });
    }
    const r = github(req.url());
    return route.fulfill({ status: r.status, headers: { ...CORS, "Content-Type": "application/json" }, body: r.body });
  });
  await page.route(`${SERVER}/**`, async (route) => {
    const req = route.request();
    const res = await handle(new Request(req.url(), { method: req.method(), headers: req.headers() }), env, (url) => githubFetch(String(url)));
    return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
  });
  page.on("request", (req) => {
    const u = new URL(req.url());
    if (!["localhost:4317", "api.github.com", "localhost:8787"].includes(u.host) && !u.protocol.startsWith("blob") && !u.protocol.startsWith("data")) outside.push(req.url());
  });
  return outside;
}

const serverLink = (id: string) => "k." + Buffer.from(JSON.stringify({ v: 1, w: SERVER, i: id })).toString("base64url");
let tokenLink: string;

test.beforeAll(async () => {
  tokenLink = await encodeShare({ owner: OWNER, repo: REPO, token: "github_pat_test", createdAt: 1 });
  const reader: RepoReader = {
    owner: OWNER, repo: REPO, meta: {},
    getRepo: async () => ({ fullName: `${OWNER}/${REPO}`, description: "A private test repository", private: true, defaultBranch: "main", htmlUrl: "https://github.com/me/secret" }),
    listBranches: async () => ["main"],
    getTree: async () => ({ entries: JSON.parse(github(`https://api.github.com/repos/${OWNER}/${REPO}/git/trees/main`).body).tree, truncated: false }),
    getLatestCommit: async () => ({ sha: HEAD, message: "Say hello by name", author: "Owner", date: "2026-11-30T12:00:00Z" }),
    getBlob: async (sha) => Uint8Array.from(atob(JSON.parse(github(`https://api.github.com/repos/${OWNER}/${REPO}/git/blobs/${sha}`).body).content), (c) => c.charCodeAt(0)),
    listCommits: async () => [],
    getCommitDiff: async () => { throw new Error("unused"); },
  };
  const { manifest, blobs } = await buildSnapshot(reader, "main", "Frozen copy");
  const { key, chunks } = await sealSnapshot(manifest, blobs);
  snapshot = {
    payload: encodeSnapshotLink({ gist: GIST, key }),
    body: JSON.stringify({ files: Object.fromEntries(chunks.map((c, i) => {
      const name = `keyhole-${String(i).padStart(3, "0")}.txt`;
      return [name, { filename: name, content: c, truncated: false }];
    })) }),
  };
  const scoped = await buildSnapshot(reader, "main", "Docs only", () => {}, "docs");
  const sealedScoped = await sealSnapshot(scoped.manifest, scoped.blobs);
  scopedSnapshot = {
    payload: encodeSnapshotLink({ gist: "fedcba9876543210fedc", key: sealedScoped.key }),
    body: JSON.stringify({ files: Object.fromEntries(sealedScoped.chunks.map((c, i) => {
      const name = `keyhole-${String(i).padStart(3, "0")}.txt`;
      return [name, { filename: name, content: c, truncated: false }];
    })) }),
  };
});

// ---- what each link type must do (desktop) ----

test.describe("viewer", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "functional checks run once, on desktop"));

  test("token link: README, outside images held back, repo images shown", async ({ page }) => {
    const outside = await fakes(page);
    await page.goto(`#/s/${tokenLink}`);
    const readme = page.locator(".readme");
    await expect(readme.getByRole("heading", { name: "Secret project" })).toBeVisible();
    await expect(readme.locator(".markdown-alert-note")).toContainText("Private for now.");
    await expect(readme.locator('img[alt="logo"]')).toHaveAttribute("src", /^blob:/);
    await expect(readme.locator(".external-images")).toContainText("1 image comes from other websites");
    await expect(readme.locator('img[alt="build"]')).not.toHaveAttribute("src", /./);
    expect(outside).toEqual([]);
    await page.route("https://img.shields.io/**", (r) => r.fulfill({ status: 200, contentType: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg'/>" }));
    await readme.getByRole("button", { name: "Show images" }).click();
    await expect(readme.locator('img[alt="build"]')).toHaveAttribute("src", /img\.shields\.io/);
  });

  test("history and a commit diff", async ({ page }) => {
    await fakes(page);
    await page.goto(`#/s/${tokenLink}`);
    await page.locator(".commit").getByRole("link", { name: "History" }).click();
    await expect(page.locator(".history li")).toHaveCount(2);
    await page.getByRole("link", { name: "Say hello by name" }).click();
    await expect(page.getByRole("heading", { name: "Say hello by name" })).toBeVisible();
    await expect(page.locator(".commit-body")).toContainText("The guide explains why.");
    await expect(page.locator(".diff-line.add").first()).toBeVisible();
    await expect(page.locator(".diff-stats")).toContainText("2 files changed");
  });

  test("file history lists only commits that touched the file", async ({ page }) => {
    await fakes(page);
    await page.goto(`#/s/${tokenLink}/@main/docs/guide.md?history`);
    await expect(page.locator(".history li")).toHaveCount(1);
  });

  test("search inside files", async ({ page }) => {
    await fakes(page);
    await page.goto(`#/s/${tokenLink}`);
    await page.getByLabel("Search inside files").first().fill("HELLO");
    await page.keyboard.press("Enter");
    await expect(page.locator(".search-hit")).toHaveCount(2);
    await expect(page.locator(".search-hit mark").first()).toHaveText(/hello/i);
    await expect(page.getByText("3 matches in 2 of 4 files.")).toBeVisible();
    await page.locator(".search-hit").getByRole("link", { name: "src/app.ts" }).click();
    await expect(page.locator(".file-body")).toContainText("export function hello");
  });

  test("Git LFS files and submodules explain themselves", async ({ page }) => {
    await fakes(page);
    await page.goto(`#/s/${tokenLink}/@main/assets/demo.mp4`);
    await expect(page.getByText(/stored with Git LFS \(50(\.0)? MB\)/)).toBeVisible();
    await expect(page.locator(".file-head")).toContainText("Git LFS");
    await page.goto(`#/s/${tokenLink}/@main/vendor/lib`);
    await expect(page.getByText(/git submodule/)).toBeVisible();
    await expect(page.getByRole("link", { name: "https://github.com/someone/lib.git" })).toHaveAttribute("href", "https://github.com/someone/lib");
  });

  test("server link: no token, nothing direct to GitHub", async ({ page }) => {
    await fakes(page);
    const direct: string[] = [];
    page.on("request", (r) => r.url().startsWith("https://api.github.com") && direct.push(r.url()));
    await page.goto(`#/s/${serverLink(IDS.whole)}`);
    await expect(page.locator(".readme")).toContainText("Secret project");
    await page.goto(`#/s/${serverLink(IDS.whole)}?history`);
    await expect(page.locator(".history li")).toHaveCount(2);
    expect(direct).toEqual([]);
  });

  test("server link limited to a folder shows only that folder", async ({ page }) => {
    await fakes(page);
    await page.goto(`#/s/${serverLink(IDS.docs)}`);
    await expect(page.locator(".scope-badge")).toHaveText("Only docs");
    await expect(page.locator(".crumbs strong")).toHaveText("docs");
    const names = await page.locator(".tree a").allTextContents();
    expect(names).toContain("guide.md");
    expect(names).not.toContain("README.md");
    expect(names).not.toContain("src");
  });

  test("server link locked to a branch has no branch picker", async ({ page }) => {
    await fakes(page);
    await page.goto(`#/s/${serverLink(IDS.main)}`);
    await expect(page.locator(".scope-badge")).toHaveText("main only");
    await expect(page.locator(".readme")).toContainText("Secret project");
    await expect(page.locator(".ref-select")).toHaveCount(0);
  });

  test("server admin page says which credential the server uses", async ({ page }) => {
    await fakes(page);
    await page.goto("#/server");
    await page.getByLabel("Admin key").fill("x".repeat(32));
    await page.getByRole("button", { name: "Connect" }).click();
    await expect(page.getByText("This server uses a personal access token")).toBeVisible();
    const create = page.getByRole("link", { name: "create one" });
    await expect(create).toHaveAttribute("href", /^https:\/\/github\.com\/settings\/apps\/new\?.*contents=read/);
    await expect(create).toHaveAttribute("href", /webhook_active=false/);
  });

  test("server page guides a new owner through setup", async ({ page }) => {
    await page.goto("#/server");
    await page.getByText("Set up your own Keyhole server").click();
    await page.getByLabel("Your GitHub username").fill("octo-cat");
    const cmd = page.locator(".cmd pre");
    await expect(cmd).toContainText("git clone https://github.com/octo-cat/keyhole.git");
    await expect(cmd).toContainText("npm run setup:server");
    await expect(page.getByRole("link", { name: "Fork it" })).toHaveAttribute("href", /\/fork$/);
  });

  test("snapshot link opens from the encrypted gist, without history", async ({ page }) => {
    await fakes(page);
    await page.goto(`#/s/${snapshot.payload}`);
    await expect(page.locator(".scope-badge")).toHaveText(`Snapshot of ${HEAD.slice(0, 7)}`);
    await expect(page.locator(".readme")).toContainText("Secret project");
    await expect(page.getByRole("link", { name: "History" })).toHaveCount(0);
    await page.goto(`#/s/${snapshot.payload}/@main/src/app.ts`);
    await expect(page.locator(".file-body")).toContainText("export function hello");
  });

  test("folder-scoped snapshot shows only that folder", async ({ page }) => {
    await fakes(page);
    await page.goto(`#/s/${scopedSnapshot.payload}`);
    await expect(page.locator(".scope-badge")).toContainText("Snapshot of");
    await expect(page.locator(".crumbs")).toContainText("docs");
    const names = await page.locator(".tree a").allTextContents();
    expect(names).toContain("guide.md");
    expect(names).not.toContain("README.md");
    expect(names).not.toContain("src");
  });

  test("line link opens file and highlights the range", async ({ page }) => {
    await fakes(page);
    await page.goto(`#/s/${tokenLink}/@main/src/app.ts?L=2-3`);
    await expect(page.locator(".file-body")).toContainText("export function hello");
    await expect(page.locator(".gutter .line-hit")).toHaveCount(2);
    await expect(page.locator(".cline.line-hit")).toHaveCount(2);
  });

  test("blank lines keep code aligned with its line numbers", async ({ page }) => {
    await fakes(page);
    await page.goto(`#/s/${tokenLink}/@main/src/app.ts`);
    await expect(page.locator(".cline .hljs-keyword").first()).toBeVisible(); // highlighting has run
    const offsets = await page.evaluate(() => {
      const lines = [...document.querySelectorAll<HTMLElement>(".cline")];
      const numbers = [...document.querySelectorAll<HTMLElement>(".gutter .ln")];
      return lines.map((l, i) => Math.round(l.getBoundingClientRect().top - numbers[i].getBoundingClientRect().top));
    });
    expect(offsets.length).toBeGreaterThan(4); // src/app.ts has a blank line 4
    expect(new Set(offsets).size).toBe(1);
  });

  test("file tree supports keyboard navigation", async ({ page }) => {
    await fakes(page);
    await page.goto(`#/s/${tokenLink}`);
    await page.getByLabel("Filter files").focus();
    await page.keyboard.press("ArrowDown");
    for (let i = 0; i < 20; i++) {
      const t = await page.evaluate(() => document.activeElement?.textContent?.trim());
      if (t === "docs") break;
      await page.keyboard.press("ArrowDown");
    }
    await page.keyboard.press("ArrowRight"); // expand docs
    for (let i = 0; i < 10; i++) {
      const t = await page.evaluate(() => document.activeElement?.textContent?.trim());
      if (t === "guide.md") break;
      await page.keyboard.press("ArrowDown");
    }
    await page.keyboard.press("Enter");
    await expect(page.locator(".file-head strong")).toContainText("guide.md");
  });
});

// ---- every page fits a phone and a desktop screen ----

test.describe("layout", () => {
  const pages = () => [
    ["home", ""],
    ["create", "#/new"],
    ["server admin", "#/server"],
    ["snapshot page", "#/snapshot"],
    ["repo root", `#/s/${tokenLink}`],
    ["code file", `#/s/${tokenLink}/@main/src/app.ts`],
    ["history", `#/s/${tokenLink}?history`],
    ["commit diff", `#/s/${tokenLink}?commit=${HEAD}`],
    ["search", `#/s/${tokenLink}?search=hello`],
    ["folder link", `#/s/${serverLink(IDS.docs)}`],
  ];

  for (let i = 0; i < 10; i++) {
    test(`page ${i + 1} doesn't scroll sideways`, async ({ page }, info) => {
      const [name, hash] = pages()[i];
      await fakes(page);
      await page.goto(hash || "./");
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(300);
      const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
      await page.screenshot({ path: test.info().outputPath(`${name.replace(/ /g, "-")}-${info.project.name}.png`), fullPage: true });
      expect(scroll, `${name} is ${scroll}px wide in a ${width}px window`).toBeLessThanOrEqual(width);
      // On phones the content follows the file list directly, with no stretched gap between them.
      const gap = await page.evaluate(() => {
        const side = document.querySelector(".sidebar");
        const first = document.querySelector(".content > *");
        return side && first ? first.getBoundingClientRect().top - side.getBoundingClientRect().bottom : 0;
      });
      expect(gap, `${name}: gap under the file list`).toBeLessThan(60);
    });
  }
});
