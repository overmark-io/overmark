import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { firefox, type PlaywrightTestConfig } from "@playwright/test";

// The demo harness as Playwright's web server, shared by the widget's and the dashboard's
// browser tests (dashboard design §11.3): a throwaway database, the built instance and the host
// pages on two origins, with a graceful shutdown that drops the database.

export const ci = Boolean(process.env.CI);
/** The host pages' origin (DEMO_HOST_PORT, default 3200). Read when called. */
export const hostUrl = () => `http://127.0.0.1:${process.env.DEMO_HOST_PORT ?? 3200}`;
/** The instance's origin (DEMO_INSTANCE_PORT, default 3210). Read when called. */
export const instanceUrl = () => `http://localhost:${process.env.DEMO_INSTANCE_PORT ?? 3210}`;

/**
 * Locally, the bundled Firefox may not start at all (on macOS 27.2.1, Playwright 1.65.1's
 * firefox-1572 exits with "Could not find profile folder" for any profile directory). Then the
 * firefox project is left out with a printed reason instead of failing every test. CI always
 * runs it.
 */
function firefoxProblem(): string | null {
  if (ci) return null;
  const dir = mkdtempSync(join(tmpdir(), "om-ff-probe-"));
  try {
    const r = spawnSync(
      firefox.executablePath(),
      [
        "-no-remote",
        "-headless",
        "-profile",
        dir,
        "-screenshot",
        join(dir, "x.png"),
        "about:blank",
      ],
      { encoding: "utf8", timeout: 30_000 },
    );
    if (r.error) return r.error.message;
    if (r.status !== 0)
      return (r.stderr || r.stdout || `exit ${r.status}`).trim().split("\n").pop() ?? null;
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Probed once in the main process; workers re-read the config and inherit the answer. */
export function firefoxSkipped(label: string): string | null {
  process.env.OM_FIREFOX_PROBLEM ??= firefoxProblem() ?? "";
  const problem = process.env.OM_FIREFOX_PROBLEM || null;
  if (problem && process.env.TEST_WORKER_INDEX === undefined) {
    console.warn(
      `\n[${label}] SKIPPING the firefox project: the bundled Firefox does not start on this machine (${problem}). It runs in CI.\n`,
    );
  }
  return problem;
}

/** The harness as `webServer`; `env` adds variables such as DEMO_EMPTY. */
export function harnessServer(
  env: Record<string, string> = {},
  options: { reuse?: boolean } = {},
): NonNullable<PlaywrightTestConfig["webServer"]> {
  return {
    command: `node ${resolve(import.meta.dirname, "../demo/start.ts")}`,
    cwd: resolve(import.meta.dirname, ".."),
    url: `${hostUrl()}/__demo/ready`,
    reuseExistingServer: options.reuse ?? !ci,
    timeout: 180_000,
    stdout: "ignore",
    stderr: "pipe",
    env,
    // Time for demo/start.ts to stop the instance and drop its database (else it is left behind).
    gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
  };
}
