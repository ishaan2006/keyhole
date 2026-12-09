import { defineConfig } from "@playwright/test";

// Browser tests run against a production build (with its Content Security Policy) and a fake
// GitHub (e2e/fake-github.ts). They use the installed Google Chrome, so no browser download is needed.
const PORT = 4317;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: { baseURL: `http://localhost:${PORT}/`, channel: "chrome", colorScheme: "dark" },
  projects: [
    { name: "desktop", use: { viewport: { width: 1280, height: 860 } } },
    { name: "mobile", use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } },
  ],
  webServer: {
    command: `vite build --outDir dist-e2e --emptyOutDir --logLevel warn && vite preview --outDir dist-e2e --port ${PORT} --strictPort`,
    env: { KEYHOLE_SERVERS: "http://localhost:8787", KEYHOLE_BASE: "/", KEYHOLE_REPO: "me/keyhole" },
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
