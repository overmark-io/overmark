import type { StorageConfig } from "../config";
import type { Logger } from "../logger";
import { createLocalStorage, isMountPoint } from "./local";
import { createOffStorage } from "./off";
import { createS3Storage, type S3Options } from "./s3";
import type { Storage, StorageState } from "./types";
import { StorageError } from "./types";

export type { Storage, StorageState, StoredObject } from "./types";
export { StorageError, StorageKeyError, StorageOffError } from "./types";

/** The driver of `config.storage` (screenshots design §1.1). */
export function createStorage(config: StorageConfig, options: { s3?: S3Options } = {}): Storage {
  switch (config.driver) {
    case "local":
      return createLocalStorage(config.dir);
    case "s3":
      return createS3Storage(config, options.s3);
    case "off":
      return createOffStorage();
  }
}

/** Production on Linux with STORAGE_DIR not a mount point: files go with the container (§1.3). */
export async function volumeWarning(
  config: StorageConfig,
  nodeEnv: string,
): Promise<string | null> {
  if (config.driver !== "local" || nodeEnv !== "production") return null;
  if ((await isMountPoint(config.dir)) !== false) return null;
  return `STORAGE_DIR (${config.dir}) is not a mounted volume: screenshots are lost when the container is recreated. Mount a volume there (both compose files do).`;
}

export interface StorageMonitor {
  /** The storage to hand to the app: a failed put or get schedules a re-check. */
  storage: Storage;
  stop(): void;
}

export interface MonitorOptions {
  /** Regular re-check; default 5 minutes. */
  intervalMs?: number;
  /** Re-check this long after a failed put/get, at most once per this period; default 30 s. */
  failureCheckMs?: number;
}

function describe(s: StorageState): string {
  return s.state === "ok" ? "ok" : s.state === "off" ? "off" : `error: ${s.error}`;
}

/**
 * Re-checks storage every 5 minutes and 30 s after a failed put or get, logging state changes
 * only (§1.6). The first state logged is the one of the boot check, done by the caller.
 */
export function startStorageMonitor(
  inner: Storage,
  logger: Logger,
  options: MonitorOptions = {},
): StorageMonitor {
  const intervalMs = options.intervalMs ?? 5 * 60_000;
  const failureCheckMs = options.failureCheckMs ?? 30_000;
  let previous = describe(inner.state());
  let stopped = false;
  let pending: NodeJS.Timeout | undefined;

  const check = async () => {
    if (stopped || inner.driver === "off") return;
    const next = await inner
      .check()
      .catch(
        (): StorageState => ({ ...inner.state(), state: "error", error: "storage check failed" }),
      );
    const now = describe(next);
    if (now === previous) return;
    if (next.state === "ok") logger.info({ driver: next.driver }, "storage check: ok again");
    else
      logger.error(
        { driver: next.driver, err: next.error },
        `storage check failed: ${next.error}; screenshots are off until it works`,
      );
    previous = now;
  };

  const interval = setInterval(() => void check(), intervalMs);
  interval.unref();

  const failed = (error: unknown) => {
    if (!(error instanceof StorageError) || pending || stopped) return;
    pending = setTimeout(() => {
      pending = undefined;
      void check();
    }, failureCheckMs);
    pending.unref();
  };

  // Spread first: driver extras (the local driver's `sweepTemp`, used by the GC) stay reachable.
  const storage: Storage = {
    ...inner,
    put: (key, body, type) =>
      inner.put(key, body, type).catch((error: unknown) => {
        failed(error);
        throw error;
      }),
    get: (key) =>
      inner.get(key).catch((error: unknown) => {
        failed(error);
        throw error;
      }),
  };

  return {
    storage,
    stop() {
      stopped = true;
      clearInterval(interval);
      clearTimeout(pending);
    },
  };
}
