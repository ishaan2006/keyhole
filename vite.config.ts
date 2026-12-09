/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from "vite";

/**
 * Strict Content Security Policy, added to production builds only (Vite's dev
 * server needs inline scripts for hot reload). The important line is
 * connect-src: the page can only ever send the token to api.github.com.
 * gist.githubusercontent.com serves large snapshot chunks (ciphertext only, read without a token).
 */
/**
 * Keyhole servers this copy may talk to (docs/SERVER.md), comma-separated.
 * Each origin is added to connect-src, so the page still can't send data anywhere else.
 */
const SERVERS = (process.env.KEYHOLE_SERVERS ?? "")
  .split(",")
  .map((s) => s.trim().replace(/\/+$/, ""))
  .filter(Boolean);
for (const s of SERVERS) {
  const u = new URL(s);
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) throw new Error(`KEYHOLE_SERVERS: ${s} must use https`);
}

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob: data: https:",
  ["connect-src https://api.github.com https://gist.githubusercontent.com", ...new Set(SERVERS.map((s) => new URL(s).origin))].join(" "),
  "frame-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

function csp(): Plugin {
  return {
    name: "keyhole-csp",
    apply: "build",
    transformIndexHtml: (html) =>
      html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
  };
}

// GitHub Pages serves project sites from /<repo>/. The deploy workflow sets
// KEYHOLE_BASE to that path; locally and on custom domains it stays "/".
const BASE = process.env.KEYHOLE_BASE ?? "/";
// "owner/repo" of the copy being built, so forks link to themselves.
const REPO = process.env.KEYHOLE_REPO ?? "ishaan2006/keyhole";

/**
 * Absolute URL of the deployed site, for link-preview tags (og:image must be absolute).
 * Defaults to the GitHub Pages address of REPO; set KEYHOLE_SITE_URL for a custom domain.
 */
function siteUrl(): string {
  const explicit = process.env.KEYHOLE_SITE_URL?.trim();
  if (explicit) return explicit.replace(/\/*$/, "/");
  const [owner, name] = REPO.split("/");
  const path = BASE === "/" ? `/${name}/` : BASE.replace(/\/*$/, "/");
  return `https://${owner.toLowerCase()}.github.io${path}`;
}

function socialTags(): Plugin {
  const site = siteUrl();
  return {
    name: "keyhole-social-tags",
    transformIndexHtml: (html) => html.replaceAll("__KEYHOLE_SITE__", site),
  };
}

export default defineConfig({
  base: BASE,
  define: {
    __KEYHOLE_REPO__: JSON.stringify(REPO),
    __KEYHOLE_SERVERS__: JSON.stringify(SERVERS),
  },
  plugins: [csp(), socialTags()],
  build: {
    target: "es2022",
    sourcemap: true,
  },
  test: {
    environment: "node",
    testTimeout: 20_000,
  },
});
