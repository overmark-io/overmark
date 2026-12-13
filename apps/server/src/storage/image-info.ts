import type { ScreenshotType } from "@overmark/shared";

// Reads the real header of an uploaded image without an image library (screenshots design
// §3.4): the type from its magic bytes, its dimensions, and whether it is animated. Anything
// that is not a well-formed WebP, PNG or JPEG header is null. Nothing is decoded.

export interface ImageInfo {
  type: ScreenshotType;
  width: number;
  height: number;
  animated: boolean;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Valid PNG bit depths by colour type (PNG spec, table 11.1). */
const PNG_DEPTHS: Record<number, number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

export const ascii = (b: Uint8Array, at: number, n: number) =>
  String.fromCharCode(...b.subarray(at, at + n));

export const u32be = (b: Uint8Array, at: number) =>
  (((b[at] as number) << 24) +
    ((b[at + 1] as number) << 16) +
    ((b[at + 2] as number) << 8) +
    (b[at + 3] as number)) >>>
  0;

export const u32le = (b: Uint8Array, at: number) =>
  ((b[at] as number) |
    ((b[at + 1] as number) << 8) |
    ((b[at + 2] as number) << 16) |
    ((b[at + 3] as number) << 24)) >>>
  0;

export const u16be = (b: Uint8Array, at: number) =>
  ((b[at] as number) << 8) | (b[at + 1] as number);
const u16le = (b: Uint8Array, at: number) => (b[at] as number) | ((b[at + 1] as number) << 8);
const u24le = (b: Uint8Array, at: number) =>
  (b[at] as number) | ((b[at + 1] as number) << 8) | ((b[at + 2] as number) << 16);

export function imageInfo(bytes: Uint8Array): ImageInfo | null {
  if (bytes.length < 12) return null;
  if (PNG_SIGNATURE.every((v, i) => bytes[i] === v)) return png(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return jpeg(bytes);
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return webp(bytes);
  return null;
}

/** Each chunk of a PNG after the signature, bounds-checked; null when one runs past the end. */
export function pngChunks(
  bytes: Uint8Array,
): { type: string; start: number; end: number }[] | null {
  const chunks: { type: string; start: number; end: number }[] = [];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const length = u32be(bytes, at);
    const type = ascii(bytes, at + 4, 4);
    if (!/^[A-Za-z]{4}$/.test(type)) return null;
    const end = at + 12 + length;
    if (end > bytes.length) return null;
    chunks.push({ type, start: at, end });
    at = end;
    if (type === "IEND") return chunks;
  }
  return null; // no IEND
}

function png(bytes: Uint8Array): ImageInfo | null {
  const chunks = pngChunks(bytes);
  const ihdr = chunks?.[0];
  if (!chunks || !ihdr || ihdr.type !== "IHDR" || ihdr.end - ihdr.start !== 25) return null;
  const d = ihdr.start + 8;
  const width = u32be(bytes, d);
  const height = u32be(bytes, d + 4);
  const depth = bytes[d + 8] as number;
  const colour = bytes[d + 9] as number;
  if (!PNG_DEPTHS[colour]?.includes(depth)) return null;
  if (bytes[d + 10] !== 0 || bytes[d + 11] !== 0 || (bytes[d + 12] as number) > 1) return null;
  const firstIdat = chunks.findIndex((c) => c.type === "IDAT");
  if (firstIdat < 0) return null;
  const animated = chunks.slice(0, firstIdat).some((c) => c.type === "acTL");
  return { type: "image/png", width, height, animated };
}

/** JPEG markers that stand alone (no length): TEM, RST0–7, SOI, EOI. */
export const standalone = (m: number) => m === 0x01 || (m >= 0xd0 && m <= 0xd9);

function jpeg(bytes: Uint8Array): ImageInfo | null {
  let at = 2;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    while (bytes[at] === 0xff) at++; // fill bytes
    const marker = bytes[at] as number;
    at++;
    if (at > bytes.length) return null;
    if (standalone(marker)) {
      if (marker === 0xd9 || marker === 0xd8) return null; // EOI or a second SOI before a frame
      continue;
    }
    if (at + 2 > bytes.length) return null;
    const length = u16be(bytes, at);
    if (length < 2 || at + length > bytes.length) return null;
    if (marker === 0xda) return null; // a scan before any frame header
    const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isSof) {
      if (length < 8) return null;
      const height = u16be(bytes, at + 3);
      const width = u16be(bytes, at + 5);
      return { type: "image/jpeg", width, height, animated: false };
    }
    at += length;
  }
  return null;
}

/** Each chunk of a WebP after the 12-byte RIFF header; null when one runs past the RIFF. */
export function webpChunks(
  bytes: Uint8Array,
): { type: string; start: number; data: number; size: number; end: number }[] | null {
  const riffEnd = 8 + u32le(bytes, 4);
  if (riffEnd > bytes.length || riffEnd < 20) return null;
  const chunks: { type: string; start: number; data: number; size: number; end: number }[] = [];
  let at = 12;
  while (at + 8 <= riffEnd) {
    const type = ascii(bytes, at, 4);
    const size = u32le(bytes, at + 4);
    const end = at + 8 + size + (size & 1);
    if (at + 8 + size > riffEnd) return null;
    chunks.push({ type, start: at, data: at + 8, size, end: Math.min(end, riffEnd) });
    at = end;
  }
  return chunks.length > 0 ? chunks : null;
}

function webp(bytes: Uint8Array): ImageInfo | null {
  const chunks = webpChunks(bytes);
  const first = chunks?.[0];
  if (!chunks || !first) return null;
  const animated = chunks.some((c) => c.type === "ANIM" || c.type === "ANMF");
  const image = chunks.find((c) => c.type === "VP8 " || c.type === "VP8L");
  if (first.type === "VP8X") {
    if (first.size < 10) return null;
    const flags = bytes[first.data] as number;
    const width = u24le(bytes, first.data + 4) + 1;
    const height = u24le(bytes, first.data + 7) + 1;
    const anim = animated || (flags & 0x02) !== 0;
    if (!anim && !image) return null;
    return { type: "image/webp", width, height, animated: anim };
  }
  if (first.type === "VP8 ") {
    const d = first.data;
    if (first.size < 10) return null;
    if (bytes[d + 3] !== 0x9d || bytes[d + 4] !== 0x01 || bytes[d + 5] !== 0x2a) return null;
    if (((bytes[d] as number) & 1) !== 0) return null; // not a key frame
    const width = u16le(bytes, d + 6) & 0x3fff;
    const height = u16le(bytes, d + 8) & 0x3fff;
    return { type: "image/webp", width, height, animated };
  }
  if (first.type === "VP8L") {
    const d = first.data;
    if (first.size < 5 || bytes[d] !== 0x2f) return null;
    const bits = u32le(bytes, d + 1);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    if (bits >>> 29 !== 0) return null; // version must be 0
    return { type: "image/webp", width, height, animated };
  }
  return null;
}
