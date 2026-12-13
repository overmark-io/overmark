import type { ScreenshotType } from "@overmark/shared";
import { StorageKeyError } from "./types";

// Storage keys (screenshots design §1.2): `screenshots/<org>/<project>/<attachment>.<ext>`, and
// logos (notifications design §6.1): `logos/<org>/<logoId>.<ext>`. The org and project prefixes
// let an operator clean up by prefix. Keys never appear in responses.

export const KEY_PATTERN = /^screenshots(\/[A-Za-z0-9_-]{1,64}){3}\.(webp|png|jpg)$/;

export const LOGO_KEY_PATTERN = /^logos(\/[A-Za-z0-9_-]{1,64}){2}\.(webp|png|jpg)$/;

/** The probe object `check()` writes; the only other key a driver accepts. */
export const PROBE_PATTERN = /^\.overmark-probe\/[0-9a-f]{32}$/;

const EXTENSIONS: Record<ScreenshotType, "webp" | "png" | "jpg"> = {
  "image/webp": "webp",
  "image/png": "png",
  "image/jpeg": "jpg",
};

export function extensionOf(type: ScreenshotType): "webp" | "png" | "jpg" {
  return EXTENSIONS[type];
}

export function screenshotKey(
  organizationId: string,
  projectId: string,
  attachmentId: string,
  type: ScreenshotType,
): string {
  const key = `screenshots/${organizationId}/${projectId}/${attachmentId}.${EXTENSIONS[type]}`;
  assertKey(key);
  return key;
}

export function logoKey(organizationId: string, logoId: string, type: ScreenshotType): string {
  const key = `logos/${organizationId}/${logoId}.${EXTENSIONS[type]}`;
  assertKey(key);
  return key;
}

/** Throws unless `key` is a screenshot, logo or probe key. */
export function assertKey(key: string): void {
  if (
    typeof key !== "string" ||
    !(KEY_PATTERN.test(key) || LOGO_KEY_PATTERN.test(key) || PROBE_PATTERN.test(key))
  ) {
    throw new StorageKeyError();
  }
}
