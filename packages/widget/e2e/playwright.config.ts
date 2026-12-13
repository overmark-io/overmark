import { defineConfig, devices } from "@playwright/test";
import { ci, firefoxSkipped, harnessServer, hostUrl } from "./harness-config";

// Widget browser tests (widget design §11.3). The demo harness is the web server: a throwaway
// database, the built instance and the host pages on two origins. Chromium runs every spec;
// WebKit and Firefox the specs tagged @cross.

const ffProblem = firefoxSkipped("widget e2e");

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.ts$/,
  fullyParallel: true,
  workers: 4,
  retries: ci ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 7_500 },
  reporter: ci
    ? [["list"], ["html", { open: "never", outputFolder: "../playwright-report" }]]
    : "list",
  outputDir: "../test-results",
  use: {
    baseURL: hostUrl(),
    trace: ci ? "on-first-retry" : "off",
    actionTimeout: 10_000,
  },
  webServer: harnessServer(),
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] }, grep: /@cross/ },
    ...(ffProblem
      ? []
      : [{ name: "firefox", use: { ...devices["Desktop Firefox"] }, grep: /@cross/ }]),
  ],
});
