import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3100);

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  // needs DATABASE_URL and REDIS_URL in the environment and the migrations applied
  webServer: [
    { command: `npx next build && npx next start -H 127.0.0.1 -p ${PORT}`, url: `http://127.0.0.1:${PORT}/api/health`, timeout: 240_000, reuseExistingServer: !process.env.CI },
    { command: "npm run worker", wait: { stdout: /worker started/ }, timeout: 60_000, reuseExistingServer: false },
  ],
});
