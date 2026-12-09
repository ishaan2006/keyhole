import committedToml from "../worker/wrangler.toml?raw";
import { describe, expect, it } from "vitest";
import {
  appManifest, createAppFromManifest, KV_PLACEHOLDER, originOf, pagesSite, parseGitHubRemote, parseKvId, parseWorkerUrl, tomlStatus, updateToml,
} from "../scripts/setup-lib.mjs";

const TEMPLATE = `name = "keyhole-server"
[[kv_namespaces]]
binding = "LINKS"
id = "${KV_PLACEHOLDER}"

[vars]
ALLOWED_ORIGINS = "https://YOUR-GITHUB-USERNAME.github.io"
LINK_REQUESTS_PER_HOUR = "1500"

[[ratelimits]]
name = "LINK_LIMITER"
namespace_id = "1001"
`;
const KV = "4fc7a8575d0c45f5a6ad7ef4ad90cd2c";

describe("setup: finding the site", () => {
  it("reads GitHub remotes in every common form", () => {
    for (const url of ["https://github.com/me/keyhole.git", "https://github.com/me/keyhole", "git@github.com:me/keyhole.git", "ssh://git@github.com/me/keyhole"]) {
      expect(parseGitHubRemote(url)).toEqual({ owner: "me", repo: "keyhole" });
    }
    expect(parseGitHubRemote("https://gitlab.com/me/keyhole.git")).toBeUndefined();
  });

  it("knows where GitHub Pages serves a fork", () => {
    expect(pagesSite("Me", "keyhole")).toEqual({ origin: "https://me.github.io", url: "https://me.github.io/keyhole/" });
    expect(pagesSite("me", "Me.github.io").url).toBe("https://me.github.io/");
  });

  it("only accepts https sites (or localhost)", () => {
    expect(originOf("https://me.github.io/keyhole/")).toBe("https://me.github.io");
    expect(originOf("http://localhost:4173/")).toBe("http://localhost:4173");
    expect(() => originOf("http://me.example/")).toThrow(/https/);
  });
});

describe("setup: wrangler.toml", () => {
  it("fills in the template's KV id and site origin", () => {
    expect(tomlStatus(TEMPLATE)).toEqual({ kvId: undefined, origins: [] });
    const done = updateToml(TEMPLATE, { kvId: KV, origin: "https://me.github.io" });
    expect(tomlStatus(done)).toEqual({ kvId: KV, origins: ["https://me.github.io"] });
    expect(done).toContain('namespace_id = "1001"'); // the rate limiter's id is left alone
    expect(updateToml(done, { kvId: KV, origin: "https://me.github.io" })).toBe(done);
  });

  it("keeps origins that are already allowed", () => {
    const one = updateToml(TEMPLATE, { origin: "https://me.github.io" });
    expect(tomlStatus(updateToml(one, { origin: "http://localhost:4173" })).origins).toEqual(["https://me.github.io", "http://localhost:4173"]);
  });

  it("works on the committed template and refuses odd ids", () => {
    expect(tomlStatus(updateToml(committedToml, { kvId: KV, origin: "https://me.github.io" })).kvId).toBe(KV);
    expect(() => updateToml(TEMPLATE, { kvId: '"; evil = "' })).toThrow(/KV namespace id/);
  });

  it("reads what Wrangler prints", () => {
    expect(parseKvId(`[[kv_namespaces]]\nbinding = "LINKS"\nid = "${KV}"\n`)).toBe(KV);
    expect(parseWorkerUrl("Uploaded keyhole-server\n  https://keyhole-server.me.workers.dev\nCurrent Version ID: x")).toBe("https://keyhole-server.me.workers.dev");
  });
});

describe("setup: creating the GitHub App", () => {
  it("asks for nothing but read access to contents, with no webhook", () => {
    const m = appManifest({ owner: "a-rather-long-organization-name-here", siteUrl: "https://me.github.io/keyhole/", redirectUrl: "http://127.0.0.1:1/callback" });
    expect(m.default_permissions).toEqual({ contents: "read", metadata: "read" });
    expect(m.default_events).toEqual([]);
    expect(m.hook_attributes.active).toBe(false);
    expect(m.public).toBe(false);
    expect(m.name.length).toBeLessThanOrEqual(34);
  });

  const unescape = (s: string) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));

  /** Plays the browser: loads the local page, then follows GitHub's redirect back with a code. */
  function browser(callback: (redirect: URL, state: string) => string) {
    const seen: { action?: string } = {};
    const open = async (url: string) => {
      const html = await (await fetch(url)).text();
      seen.action = unescape(/action="([^"]+)"/.exec(html)![1]);
      const manifest = JSON.parse(unescape(/name="manifest" value="([^"]+)"/.exec(html)![1]));
      const state = new URL(seen.action).searchParams.get("state")!;
      const bad = await fetch(`${manifest.redirect_url}?code=abc&state=wrong`);
      expect(bad.status).toBe(400);
      await fetch(callback(new URL(manifest.redirect_url), state));
    };
    return { open, seen };
  }

  it("exchanges GitHub's one-time code for the App's id and key", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method} ${url}`);
      return new Response(JSON.stringify({ id: 42, slug: "keyhole-me", pem: "-----BEGIN RSA PRIVATE KEY-----", html_url: "https://github.com/apps/keyhole-me" }), { status: 201 });
    }) as typeof fetch;
    const { open, seen } = browser((r, state) => `${r}?code=c0de&state=${state}`);
    const app = await createAppFromManifest({ owner: "me", siteUrl: "https://me.github.io/keyhole/", open, fetchImpl });
    expect(app).toEqual({ id: "42", slug: "keyhole-me", pem: "-----BEGIN RSA PRIVATE KEY-----", htmlUrl: "https://github.com/apps/keyhole-me" });
    expect(seen.action).toMatch(/^https:\/\/github\.com\/settings\/apps\/new\?state=[0-9a-f]{32}$/);
    expect(calls).toEqual(["POST https://api.github.com/app-manifests/c0de/conversions"]);
  });

  it("creates it under an organization when asked, and reports GitHub's refusal", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ message: "Not Found" }), { status: 404 })) as unknown as typeof fetch;
    const { open, seen } = browser((r, state) => `${r}?code=c0de&state=${state}`);
    await expect(createAppFromManifest({ owner: "me", siteUrl: "https://me.github.io/keyhole/", org: "my-org", open, fetchImpl })).rejects.toThrow(/GitHub returned 404/);
    expect(seen.action).toMatch(/^https:\/\/github\.com\/organizations\/my-org\/settings\/apps\/new\?state=/);
  });
});
