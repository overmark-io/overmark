import { SCREENSHOT_LIMITS, type ScreenshotType } from "@overmark/shared";
import { type ImageInfo, imageInfo } from "./image-info";

// The upload check of screenshots design §3.3 step 5 (and of logos, notifications design §6.2):
// the real header must match the declared type, not be animated, and fit the limits.

export type ImageCheck = { ok: true; info: ImageInfo } | { ok: false };

export interface ImageLimits {
  maxBytes: number;
  minSide: number;
  maxSide: number;
  maxPixels: number;
}

export function checkImage(
  bytes: Uint8Array,
  declared: ScreenshotType,
  limits: ImageLimits = SCREENSHOT_LIMITS,
): ImageCheck {
  const info = imageInfo(bytes);
  if (!info || info.type !== declared || info.animated) return { ok: false };
  const { minSide, maxSide, maxPixels, maxBytes } = limits;
  const side = (n: number) => n >= minSide && n <= maxSide;
  if (!side(info.width) || !side(info.height) || info.width * info.height > maxPixels) {
    return { ok: false };
  }
  if (bytes.length < 1 || bytes.length > maxBytes) return { ok: false };
  return { ok: true, info };
}
