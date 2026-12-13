import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { assertKey } from "./keys";
import type { Storage, StorageState, StoredObject } from "./types";
import { StorageError } from "./types";

// The local disk driver (screenshots design §1.3): one folder, atomic writes through a temp file
// and `rename`, reads streamed. The folder is a named volume in both compose files.

/** Temp files older than this are leftovers of a crash. */
const TMP_MAX_AGE_MS = 60 * 60_000;

/** A safe one-line reason: the errno code, never a path outside the root. */
function reason(op: string, error: unknown): string {
  const code = (error as { code?: unknown }).code;
  return `local ${op} ${typeof code === "string" ? code : (error as Error)?.name || "error"}`;
}

export interface LocalStorage extends Storage {
  readonly driver: "local";
  readonly root: string;
  /** Removes `*.tmp` files under `screenshots/` older than an hour (at most `max`). */
  sweepTemp(now?: number, max?: number): Promise<number>;
}

export function createLocalStorage(dir: string): LocalStorage {
  const root = resolve(dir);
  let last: StorageState = {
    driver: "local",
    state: "error",
    location: root,
    checkedAt: null,
    error: "not checked yet",
  };

  /** The file of `key`; throws unless it stays under the root (defence on top of the key). */
  const pathOf = (key: string): string => {
    assertKey(key);
    const path = resolve(join(root, key));
    if (!path.startsWith(root + sep)) throw new StorageError("local key outside the root");
    return path;
  };

  const storage: LocalStorage = {
    driver: "local",
    root,
    async put(key, body) {
      const path = pathOf(key);
      const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
      try {
        await mkdir(resolve(path, ".."), { recursive: true, mode: 0o750 });
        await writeFile(tmp, body, { mode: 0o640 });
        await rename(tmp, path);
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => {});
        throw new StorageError(reason("put", error), { cause: error });
      }
    },
    async get(key): Promise<StoredObject | null> {
      const path = pathOf(key);
      try {
        const info = await stat(path);
        if (!info.isFile()) return null;
        const stream = createReadStream(path);
        return {
          body: Readable.toWeb(stream) as ReadableStream<Uint8Array>,
          size: info.size,
        };
      } catch (error) {
        if ((error as { code?: string }).code === "ENOENT") return null;
        throw new StorageError(reason("get", error), { cause: error });
      }
    },
    async delete(key) {
      const path = pathOf(key);
      try {
        await unlink(path);
      } catch (error) {
        if ((error as { code?: string }).code === "ENOENT") return;
        throw new StorageError(reason("delete", error), { cause: error });
      }
    },
    async check() {
      const key = `.overmark-probe/${randomBytes(16).toString("hex")}`;
      const path = pathOf(key);
      const probe = randomBytes(16);
      let error: string | null = null;
      try {
        await mkdir(resolve(path, ".."), { recursive: true, mode: 0o750 });
        await writeFile(path, probe, { mode: 0o640 });
        const back = await readFile(path);
        if (!back.equals(probe)) error = "local check read back different bytes";
      } catch (e) {
        error = reason("check", e);
      } finally {
        await rm(path, { force: true }).catch(() => {});
      }
      last = {
        driver: "local",
        state: error ? "error" : "ok",
        location: root,
        checkedAt: new Date().toISOString(),
        error,
      };
      return last;
    },
    state: () => last,
    async sweepTemp(now = Date.now(), max = 1000) {
      const base = join(root, "screenshots");
      let removed = 0;
      const walk = async (dir: string): Promise<void> => {
        if (removed >= max) return;
        const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
          if (removed >= max) return;
          const path = join(dir, entry.name);
          if (entry.isDirectory()) await walk(path);
          else if (entry.isFile() && entry.name.endsWith(".tmp")) {
            const info = await stat(path).catch(() => null);
            if (
              info &&
              now - info.mtimeMs > TMP_MAX_AGE_MS &&
              !relative(root, path).startsWith("..")
            ) {
              await unlink(path).catch(() => {});
              removed++;
            }
          }
        }
      };
      await walk(base);
      return removed;
    },
  };
  return storage;
}

/**
 * Whether `dir` is a mount point, from /proc/self/mountinfo (Linux only; elsewhere null). Used
 * to warn in production when STORAGE_DIR is not a volume (§1.3).
 */
export async function isMountPoint(dir: string): Promise<boolean | null> {
  if (process.platform !== "linux") return null;
  try {
    const info = await readFile("/proc/self/mountinfo", "utf8");
    const target = resolve(dir);
    return info.split("\n").some((line) => {
      const mount = line.split(" ")[4];
      return mount !== undefined && mount.replace(/\\040/g, " ") === target;
    });
  } catch {
    return null;
  }
}
