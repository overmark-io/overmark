import { defineConfig, devices } from "@playwright/test";
import { ci, harnessServer, instanceUrl } from "../../../packages/widget/e2e/harness-config";

// The first-run spec (dashboard design §11.3 `setup`): the harness on an empty database
// (DEMO_EMPTY=1), on its own ports so it never meets a seeded harness. SETUP_*_PORT move them.

const ports = {
  DEMO_INSTANCE_PORT: process.env.SETUP_INSTANCE_PORT ?? "3230",
  DEMO_HOST_PORT: process.env.SETUP_HOST_PORT ?? "3231",
  DEMO_FOREIGN_PORT: process.env.SETUP_FOREIGN_PORT ?? "3232",
  DEMO_WEBHOOK_PORT: process.env.SETUP_WEBHOOK_PORT ?? "3233",
};
Object.assign(process.env, ports);

export default defineConfig({
  testDir: ".",
  testMatch: /setup\.spec\.ts$/,
  workers: 1,
  retries: ci ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 7_500 },
  reporter: "list",
  outputDir: "../test-results/setup",
  use: { baseURL: instanceUrl() },
  webServer: harnessServer({ DEMO_EMPTY: "1", ...ports }, { reuse: false }),
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
