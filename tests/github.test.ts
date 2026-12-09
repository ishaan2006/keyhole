import { describe, expect, it } from "vitest";
import { GitHubClient } from "../src/github";

const ok = () => new Response(JSON.stringify({ full_name: "me/r", description: null, private: true, default_branch: "main", html_url: "x" }));
const busy = (after: string) => new Response("{}", { status: 429, headers: { "Retry-After": after } });

describe("GitHubClient on a Keyhole server", () => {
  it("waits and retries when the server throttles a link", async () => {
    const replies = [busy("2"), busy("1"), ok()];
    const waits: number[] = [];
    const c = new GitHubClient(undefined, "me", "r", (async () => replies.shift()!) as typeof fetch, "https://srv.example/l/x", async (ms) => void waits.push(ms));
    expect((await c.getRepo()).fullName).toBe("me/r");
    expect(waits).toEqual([2000, 1000]);
  });

  it("gives up with a clear message after three waits or a long pause", async () => {
    const c = new GitHubClient(undefined, "me", "r", (async () => busy("1")) as typeof fetch, "https://srv.example/l/x", async () => {});
    await expect(c.getRepo()).rejects.toThrow(/used heavily/);
    const long = new GitHubClient(undefined, "me", "r", (async () => busy("1800")) as typeof fetch, "https://srv.example/l/x", async () => { throw new Error("should not wait"); });
    await expect(long.getRepo()).rejects.toThrow(/about 30 min/);
  });

  it("sends the revision with blob requests only to a Keyhole server", async () => {
    const urls: string[] = [];
    const f = (async (u: string) => (urls.push(u), new Response(JSON.stringify({ content: "", encoding: "base64" })))) as typeof fetch;
    await new GitHubClient(undefined, "me", "r", f, "https://srv.example/l/x").getBlob("a".repeat(40), "main");
    await new GitHubClient("t", "me", "r", f).getBlob("b".repeat(40), "main");
    expect(urls[0]).toMatch(/\?ref=main$/);
    expect(urls[1]).not.toContain("?ref");
  });
});
