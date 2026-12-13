import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalStorage, type LocalStorage } from "../storage/local";

/** Keys every driver must refuse before any I/O (traversal attempts included). */
export const BAD_KEYS = [
  "",
  "screenshots/../../etc/passwd",
  "screenshots/o/p/../a.png",
  "screenshots/o/p/a.svg",
  "screenshots/o/p/a.png/../../x",
  "/screenshots/o/p/a.png",
  "screenshots/o/p/a b.png",
  "screenshots/o/a.png",
  "screenshots/o/p/q/a.png",
  "screenshots\\o\\p\\a.png",
  "screenshots/o/p/a.png\0",
  ".overmark-probe/../x",
];

/** A local storage in a fresh temp folder, removed at process exit. */
export function tempLocalStorage(): LocalStorage {
  const dir = mkdtempSync(join(tmpdir(), "overmark-storage-"));
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  return createLocalStorage(dir);
}
