/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from "vite";

/**
 * Strict Content Security Policy, added to production builds only (Vite's dev
 * server needs inline scripts for hot reload). The important line is
 * connect-src: the page can only ever send the token to api.github.com.
 */
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob: data: https:",
  "connect-src https://api.github.com",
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
export default defineConfig({
  base: process.env.KEYHOLE_BASE ?? "/",
  // "owner/repo" of the copy being built, so forks link to themselves.
  define: {__KEYHOLE_REPO__: JSON.stringify(process.env.KEYHOLE_REPO ?? "ishaan2006/keyhole")},
  plugins: [csp()],
  build: {
    target: "es2022",
    sourcemap: true,
  },
  test: {
    environment: "node",
    testTimeout: 20_000,
  },
});
