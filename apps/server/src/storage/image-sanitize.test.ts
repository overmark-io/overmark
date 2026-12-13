import { describe, expect, it } from "vitest";
import {
  commentSegment,
  exifSegment,
  JPEG_BASELINE,
  JPEG_PROGRESSIVE,
  makePng,
  pngChunk,
  textChunk,
  WEBP_ALPHA,
  WEBP_LOSSLESS,
  WEBP_LOSSY,
  webpChunk,
  withJpegSegments,
  withWebpChunks,
} from "../test/images";
import { imageInfo } from "./image-info";
import { sanitizeImage } from "./image-sanitize";

const has = (bytes: Uint8Array, needle: string) => Buffer.from(bytes).includes(needle);
const bytes = (s: string) => new Uint8Array(Buffer.from(s));

describe("sanitizeImage", () => {
  it("PNG: text, EXIF and time chunks go; the picture re-parses the same", () => {
    const dirty = makePng(48, 20, {
      before: [
        textChunk("GPS", "SECRET-PLACE"),
        pngChunk("zTXt", bytes("Comment\0\0SECRET-Z")),
        pngChunk("iTXt", bytes("XML:com.adobe.xmp\0\0\0\0\0SECRET-XMP")),
        pngChunk("eXIf", bytes("MM\0*SECRET-EXIF")),
        pngChunk("tIME", new Uint8Array(7)),
        pngChunk("pHYs", new Uint8Array(9)),
      ],
    });
    const clean = sanitizeImage(dirty, "image/png");
    for (const s of ["SECRET", "tEXt", "zTXt", "iTXt", "eXIf", "tIME"]) {
      expect(has(clean, s), s).toBe(false);
    }
    expect(has(clean, "pHYs")).toBe(true);
    expect(imageInfo(clean)).toEqual(imageInfo(dirty));
    expect(sanitizeImage(clean, "image/png")).toEqual(clean);
  });

  it("PNG: a clean file is unchanged byte for byte", () => {
    const png = makePng(32, 32);
    expect(Buffer.from(sanitizeImage(png, "image/png")).equals(Buffer.from(png))).toBe(true);
  });

  it("JPEG: EXIF (APP1) and COM go; JFIF, ICC and the scan stay", () => {
    const dirty = withJpegSegments(
      JPEG_BASELINE,
      exifSegment("SECRET-GPS"),
      commentSegment("SECRET-COMMENT"),
    );
    const clean = sanitizeImage(dirty, "image/jpeg");
    expect(has(clean, "SECRET")).toBe(false);
    expect(has(clean, "JFIF")).toBe(true);
    expect(has(clean, "ICC_PROFILE")).toBe(true);
    expect(imageInfo(clean)).toEqual(imageInfo(JPEG_BASELINE));
    expect(Buffer.from(clean).equals(Buffer.from(JPEG_BASELINE))).toBe(true);
    expect(sanitizeImage(clean, "image/jpeg")).toEqual(clean);
  });

  it("JPEG: canvas and progressive files are unchanged byte for byte", () => {
    for (const file of [JPEG_BASELINE, JPEG_PROGRESSIVE]) {
      expect(Buffer.from(sanitizeImage(file, "image/jpeg")).equals(Buffer.from(file))).toBe(true);
    }
  });

  it("JPEG: bytes after EOI are dropped", () => {
    const trailing = new Uint8Array(Buffer.concat([JPEG_BASELINE, Buffer.from("<script>")]));
    const clean = sanitizeImage(trailing, "image/jpeg");
    expect(has(clean, "<script>")).toBe(false);
    expect(Buffer.from(clean).equals(Buffer.from(JPEG_BASELINE))).toBe(true);
  });

  it("WebP: EXIF, XMP and unknown chunks go, flags cleared, RIFF size rewritten", () => {
    const dirty = withWebpChunks(
      WEBP_LOSSY,
      webpChunk("EXIF", bytes("SECRET-EXIF")),
      webpChunk("XMP ", bytes("SECRET-XMP")),
      webpChunk("ABCD", bytes("SECRET-ODD")),
    );
    expect((dirty[20] as number) & 0x0c).toBe(0x0c);
    const clean = sanitizeImage(dirty, "image/webp");
    expect(has(clean, "SECRET")).toBe(false);
    expect((clean[20] as number) & 0x0c).toBe(0);
    expect(Buffer.from(clean).readUInt32LE(4)).toBe(clean.length - 8);
    expect(imageInfo(clean)).toEqual(imageInfo(WEBP_LOSSY));
    expect(Buffer.from(clean).equals(Buffer.from(WEBP_LOSSY))).toBe(true);
    expect(sanitizeImage(clean, "image/webp")).toEqual(clean);
  });

  it("WebP: canvas files (lossy, lossless, alpha) are unchanged byte for byte", () => {
    for (const file of [WEBP_LOSSY, WEBP_LOSSLESS, WEBP_ALPHA]) {
      expect(Buffer.from(sanitizeImage(file, "image/webp")).equals(Buffer.from(file))).toBe(true);
    }
  });
});
