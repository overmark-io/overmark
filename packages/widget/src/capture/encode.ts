import { SCREENSHOT_LIMITS } from "@overmark/shared/limits";

// Encoding (screenshots design §4.6): WebP 0.82, or JPEG 0.85 where the browser cannot encode
// WebP; over 2 MiB, once more at 0.6; still over, redrawn at 0.75 × the size and encoded at 0.7;
// still over, no screenshot. PNG is never sent.

export type Encoded = {
  blob: Blob;
  type: "image/webp" | "image/jpeg";
  width: number;
  height: number;
};

export interface Canvasish {
  width: number;
  height: number;
  toBlob: HTMLCanvasElement["toBlob"];
}

const toBlob = (c: Canvasish, type: string, q: number) =>
  new Promise<Blob | null>((resolve) => c.toBlob(resolve, type, q));

const fits = (b: Blob | null, type: string): b is Blob =>
  !!b && b.type === type && b.size <= SCREENSHOT_LIMITS.maxBytes;

/**
 * The encoding of `canvas` that fits, or null. `shrink` redraws the canvas at a fraction of its
 * size (only called when the first two attempts are too large).
 */
export async function encode(
  canvas: Canvasish,
  shrink: (f: number) => Canvasish,
): Promise<Encoded | null> {
  let type: Encoded["type"] = "image/webp";
  let blob = await toBlob(canvas, type, 0.82);
  if (blob?.type !== type) {
    type = "image/jpeg";
    blob = await toBlob(canvas, type, 0.85);
  }
  if (!blob || blob.type !== type) return null;
  if (!fits(blob, type)) blob = await toBlob(canvas, type, 0.6);
  let c = canvas;
  if (!fits(blob, type)) {
    c = shrink(0.75);
    blob = await toBlob(c, type, 0.7);
  }
  return fits(blob, type) ? { blob, type, width: c.width, height: c.height } : null;
}
