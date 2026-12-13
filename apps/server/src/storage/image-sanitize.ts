import type { ScreenshotType } from "@overmark/shared";
import { pngChunks, standalone, u16be, webpChunks } from "./image-info";

// Strips metadata from an image by byte surgery (screenshots design §3.4): keeps only what is
// needed to show the picture, drops EXIF (GPS), XMP, text and comments. Never re-encodes. Run
// only on bytes `imageInfo` accepted; a structure it cannot walk throws.

const PNG_KEEP = new Set([
  "IHDR",
  "PLTE",
  "tRNS",
  "gAMA",
  "cHRM",
  "sRGB",
  "iCCP",
  "pHYs",
  "IDAT",
  "IEND",
]);

const WEBP_KEEP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ICCP"]);

export function sanitizeImage(bytes: Uint8Array, type: ScreenshotType): Uint8Array {
  switch (type) {
    case "image/png":
      return sanitizePng(bytes);
    case "image/jpeg":
      return sanitizeJpeg(bytes);
    case "image/webp":
      return sanitizeWebp(bytes);
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function sanitizePng(bytes: Uint8Array): Uint8Array {
  const chunks = pngChunks(bytes);
  if (!chunks) throw new Error("not a PNG");
  const parts = [bytes.subarray(0, 8)];
  for (const c of chunks) if (PNG_KEEP.has(c.type)) parts.push(bytes.subarray(c.start, c.end));
  return concat(parts);
}

/** APP0 (JFIF), APP2 (ICC) and APP14 (Adobe) stay; every other APPn and COM goes. */
const dropJpegSegment = (m: number) =>
  m === 0xfe || (m >= 0xe0 && m <= 0xef && m !== 0xe0 && m !== 0xe2 && m !== 0xee);

function sanitizeJpeg(bytes: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let at = 2;
  for (;;) {
    if (at >= bytes.length || bytes[at] !== 0xff) throw new Error("JPEG marker expected");
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at] as number;
    const start = at - 1;
    at++;
    if (marker === 0xd9) {
      parts.push(bytes.subarray(start, at)); // EOI; anything after it is dropped
      return concat(parts);
    }
    if (standalone(marker)) {
      parts.push(bytes.subarray(start, at));
      continue;
    }
    if (at + 2 > bytes.length) throw new Error("JPEG segment runs past the end");
    const end = at + u16be(bytes, at);
    if (end > bytes.length) throw new Error("JPEG segment runs past the end");
    if (!dropJpegSegment(marker)) parts.push(bytes.subarray(start, end));
    at = end;
    if (marker === 0xda) {
      // Entropy-coded data runs to the next marker that is not a stuffed 0xFF00 or an RSTn.
      const scanStart = at;
      while (at + 1 < bytes.length) {
        if (bytes[at] === 0xff) {
          const next = bytes[at + 1] as number;
          if (next !== 0x00 && !(next >= 0xd0 && next <= 0xd7) && next !== 0xff) break;
        }
        at++;
      }
      if (at + 1 >= bytes.length) {
        // No EOI: keep the scan as it is and close the file.
        parts.push(bytes.subarray(scanStart), new Uint8Array([0xff, 0xd9]));
        return concat(parts);
      }
      parts.push(bytes.subarray(scanStart, at));
    }
  }
}

function sanitizeWebp(bytes: Uint8Array): Uint8Array {
  const chunks = webpChunks(bytes);
  if (!chunks) throw new Error("not a WebP");
  const kept: Uint8Array[] = [];
  for (const c of chunks) {
    if (!WEBP_KEEP.has(c.type)) continue;
    const chunk = bytes.slice(c.start, c.end);
    if (c.type === "VP8X") chunk[8] = (chunk[8] as number) & ~0x0c; // EXIF and XMP flags
    if ((c.size & 1) === 1 && chunk.length === 8 + c.size) {
      kept.push(concat([chunk, new Uint8Array(1)])); // restore a missing pad byte
    } else kept.push(chunk);
  }
  const body = concat(kept);
  const header = new Uint8Array(12);
  header.set(bytes.subarray(0, 4));
  new DataView(header.buffer).setUint32(4, body.length + 4, true);
  header.set(bytes.subarray(8, 12), 8);
  return concat([header, body]);
}
