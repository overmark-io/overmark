import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { startStorageMonitor } from ".";
import type { Storage, StorageState } from "./types";
import { StorageError } from "./types";

// Screenshots design §1.6: re-check every 5 minutes and 30 s after a failed put or get, at most
// once per 30 s; log state changes only.

function fakeStorage(states: StorageState["state"][]) {
  let i = 0;
  let current: StorageState = {
    driver: "s3",
    state: "ok",
    location: "b at h",
    checkedAt: null,
    error: null,
  };
  const s: Storage & { checks: number; failPut: boolean } = {
    driver: "s3",
    checks: 0,
    failPut: false,
    put: async () => {
      if (s.failPut) throw new StorageError("s3 PUT 403 AccessDenied");
    },
    get: async () => null,
    delete: async () => {},
    check: async () => {
      s.checks++;
      const state = states[Math.min(i++, states.length - 1)] ?? "ok";
      current = { ...current, state, error: state === "error" ? "s3 PUT 403 AccessDenied" : null };
      return current;
    },
    state: () => current,
  };
  return s;
}

describe("storage monitor", () => {
  it("re-checks on its interval and logs only changes", async () => {
    const lines: { level: number; msg: string }[] = [];
    const logger = pino({ level: "info" }, { write: (l: string) => lines.push(JSON.parse(l)) });
    const inner = fakeStorage(["error", "error", "ok", "ok"]);
    const m = startStorageMonitor(inner, logger, { intervalMs: 20 });
    await new Promise((r) => setTimeout(r, 110));
    m.stop();
    expect(inner.checks).toBeGreaterThanOrEqual(4);
    const msgs = lines.map((l) => l.msg);
    expect(msgs.filter((m) => m.startsWith("storage check failed"))).toHaveLength(1);
    expect(msgs.filter((m) => m === "storage check: ok again")).toHaveLength(1);
    expect(lines.find((l) => l.msg.startsWith("storage check failed"))?.level).toBe(50);
  });

  it("a failed put schedules one re-check after the failure delay", async () => {
    const inner = fakeStorage(["error"]);
    const m = startStorageMonitor(inner, pino({ level: "silent" }), {
      intervalMs: 60_000,
      failureCheckMs: 30,
    });
    inner.failPut = true;
    for (let i = 0; i < 3; i++) {
      await expect(m.storage.put("k", new Uint8Array(), "image/png")).rejects.toThrow(StorageError);
    }
    expect(inner.checks).toBe(0);
    await new Promise((r) => setTimeout(r, 80));
    expect(inner.checks).toBe(1);
    expect(m.storage.state().state).toBe("error");
    m.stop();
  });
});

it("keeps driver extras such as the local driver's sweepTemp", async () => {
  const { tempLocalStorage } = await import("../test/storage");
  const local = tempLocalStorage();
  const m = startStorageMonitor(local, pino({ level: "silent" }));
  expect("sweepTemp" in m.storage).toBe(true);
  expect(await (m.storage as typeof local).sweepTemp()).toBe(0);
  m.stop();
});
