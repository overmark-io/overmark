import { defineConfig, devices } from "@playwright/test";
import {
  ci,
  firefoxSkipped,
  harnessServer,
  instanceUrl,
} from "../../../packages/widget/e2e/harness-config";

// Dashboard browser tests (dashboard design §11.3) on the widget's demo harness: the built
// instance serves the SPA, mail is captured. Chromium runs every spec; WebKit and Firefox the
// specs tagged @cross; @responsive specs also run at tablet and phone widths on Chromium.
// `setup.spec.ts` needs an empty database and runs from setup.config.ts.

const ffProblem = firefoxSkipped("dashboard e2e");

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.ts$/,
  testIgnore: /setup\.spec\.ts$/,
  fullyParallel: true,
  workers: 4,
  retries: ci ? 1 : 0,
  // Ends a slow CI run before the job's timeout-minutes (18) cancels it, so the summary and the
  // HTML report of what failed are still written (CI run 47945246736 lost both).
  globalTimeout: ci ? 14 * 60_000 : 0,
  timeout: 45_000,
  expect: { timeout: 7_500 },
  reporter: ci
    ? [["list"], ["html", { open: "never", outputFolder: "../playwright-report" }]]
    : "list",
  outputDir: "../test-results",
  use: {
    baseURL: instanceUrl(),
    trace: ci ? "on-first-retry" : "off",
    actionTimeout: 10_000,
  },
  webServer: harnessServer(),
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
    {
      name: "chromium-tablet",
      use: { ...devices["Desktop Chrome"], viewport: { width: 820, height: 1180 }, hasTouch: true },
      grep: /@responsive/,
    },
    {
      name: "chromium-phone",
      use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } },
      grep: /@responsive/,
    },
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"] },
      grep: /@cross/,
      // On the CI runner (2 vCPUs) four WebKit pages at once drew a frame only every 2–7 s
      // (CI run 44741916968: screencast gaps in the traces, nothing animating on the page), so
      // Playwright's frame-based "stable" check and Radix's exit animations stalled for seconds.
      // At most two WebKit workers there; the other slots take Chromium or Firefox jobs.
      ...(ci ? { workers: 2 } : {}),
    },
    ...(ffProblem
      ? []
      : [{ name: "firefox", use: { ...devices["Desktop Firefox"] }, grep: /@cross/ }]),
  ],
});
