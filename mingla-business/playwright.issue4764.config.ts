import { defineConfig, devices } from "@playwright/test";

// #4764 — the redesigned Host sign-in at every size, light and dark, on the
// REAL `expo export -p web` that Web Build Check's "Build web bundle" step
// writes to ./dist (override with DIST_4764). Served with SPA fallback by
// playwright/issue4764/static-server.mjs; Supabase auth is answered in-test
// and every other origin is aborted, so nothing leaves the machine.
const port = Number(process.env.PORT_4764 ?? 43764);

export default defineConfig({
  testDir: "./playwright/issue4764",
  testMatch: /sign-in-sweep\.spec\.ts$/,
  globalSetup: "./playwright/issue4764/globalSetup.mjs",
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  workers: 3,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  webServer: {
    command: "node playwright/issue4764/static-server.mjs",
    url: `http://127.0.0.1:${port}/health`,
    reuseExistingServer: false,
    env: { DIST_4764: process.env.DIST_4764 ?? "", PORT_4764: String(port) },
  },
  use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${port}`, headless: true },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${port}` } }],
});
