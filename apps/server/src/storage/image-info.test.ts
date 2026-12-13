import { SCREENSHOT_LIMITS } from "@overmark/shared";
import { describe, expect, it } from "vitest";
import {
  actlChunk,
  commentSegment,
  concatBytes,
  exifSegment,
  ihdr,
  JPEG_BASELINE,
  JPEG_PROGRESSIVE,
  makePng,
  pngChunk,
  textChunk,
  WEBP_ALPHA,
  WEBP_ANIMATED,
  WEBP_LOSSLESS,
  WEBP_LOSSY,
  withJpegSegments,
} from "../test/images";
import { imageInfo } from "./image-info";
import { checkImage } from "./validate";

const text = (s: string) => new Uint8Array(Buffer.from(s));

describe("imageInfo", () => {
  it("reads PNGs of any size made with zlib", () => {
    for (const [w, h] of [
      [16, 16],
      [32, 20],
      [1280, 800],
    ] as const) {
      expect(imageInfo(makePng(w, h))).toEqual({
        type: "image/png",
        width: w,
        height: h,
        animated: false,
      });
    }
  });

  it("flags APNG (acTL before the first IDAT) as animated", () => {
    expect(imageInfo(makePng(32, 32, { before: [actlChunk()] }))?.animated).toBe(true);
    // After the image data it is not an animation control chunk.
    expect(imageInfo(makePng(32, 32, { after: [actlChunk()] }))?.animated).toBe(false);
  });

  it("reads a PNG with text chunks", () => {
    expect(imageInfo(makePng(32, 32, { before: [textChunk("Comment", "hi")] }))?.width).toBe(32);
  });

  it("refuses broken PNGs", () => {
    const good = makePng(32, 32);
    expect(imageInfo(good.subarray(0, good.length - 12)), "no IEND").toBeNull();
    expect(imageInfo(good.subarray(0, 40)), "truncated").toBeNull();
    const sig = good.subarray(0, 8);
    expect(imageInfo(concatBytes(sig, ihdr(32, 32, 7, 2), pngChunk("IEND"))), "depth").toBeNull();
    expect(imageInfo(concatBytes(sig, ihdr(32, 32, 8, 5), pngChunk("IEND"))), "colour").toBeNull();
    expect(imageInfo(concatBytes(sig, ihdr(32, 32), pngChunk("IEND"))), "no IDAT").toBeNull();
    expect(
      imageInfo(concatBytes(sig, pngChunk("tEXt", text("a\0b")), ihdr(32, 32), pngChunk("IEND"))),
      "IHDR not first",
    ).toBeNull();
  });

  it("reports a forged IHDR as it claims, so the limits refuse it", () => {
    const forged = makePng(32, 32, { header: { width: 5000, height: 10 } });
    expect(imageInfo(forged)).toMatchObject({ width: 5000, height: 10 });
    expect(checkImage(forged, "image/png").ok).toBe(false);
  });

  it("reads canvas WebPs: lossy, lossless, with alpha", () => {
    for (const file of [WEBP_LOSSY, WEBP_LOSSLESS, WEBP_ALPHA]) {
      expect(imageInfo(file)).toEqual({
        type: "image/webp",
        width: 32,
        height: 32,
        animated: false,
      });
    }
  });

  it("reads plain VP8 and VP8L files without VP8X", () => {
    // The VP8 chunk of the lossy canvas file, re-wrapped as a simple-format WebP.
    const vp8At = Buffer.from(WEBP_LOSSY).indexOf("VP8 ");
    const vp8 = WEBP_LOSSY.subarray(vp8At);
    const simple = Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP"), vp8]);
    simple.writeUInt32LE(simple.length - 8, 4);
    expect(imageInfo(new Uint8Array(simple))).toMatchObject({ width: 32, height: 32 });
    const vp8lAt = Buffer.from(WEBP_LOSSLESS).indexOf("VP8L");
    const lossless = Buffer.concat([
      Buffer.from("RIFF\0\0\0\0WEBP"),
      WEBP_LOSSLESS.subarray(vp8lAt),
    ]);
    lossless.writeUInt32LE(lossless.length - 8, 4);
    expect(imageInfo(new Uint8Array(lossless))).toMatchObject({ width: 32, height: 32 });
  });

  it("flags an animated WebP", () => {
    expect(imageInfo(WEBP_ANIMATED)).toMatchObject({ type: "image/webp", animated: true });
  });

  it("refuses a RIFF whose size runs past the file", () => {
    const bad = Buffer.from(WEBP_LOSSY);
    bad.writeUInt32LE(bad.length + 100, 4);
    expect(imageInfo(new Uint8Array(bad))).toBeNull();
    expect(imageInfo(WEBP_LOSSY.subarray(0, 60))).toBeNull();
  });

  it("reads baseline and progressive JPEGs, with EXIF and a comment", () => {
    for (const file of [
      JPEG_BASELINE,
      JPEG_PROGRESSIVE,
      withJpegSegments(JPEG_BASELINE, exifSegment("GPS"), commentSegment("hello")),
    ]) {
      expect(imageInfo(file)).toEqual({
        type: "image/jpeg",
        width: 32,
        height: 32,
        animated: false,
      });
    }
  });

  it("refuses JPEGs without a frame header or with lengths past the end", () => {
    const sos = Buffer.from(JPEG_BASELINE).indexOf(Buffer.from([0xff, 0xc0]));
    expect(imageInfo(JPEG_BASELINE.subarray(0, sos))).toBeNull();
    const broken = Buffer.from(JPEG_BASELINE.subarray(0, 30));
    expect(imageInfo(new Uint8Array(broken))).toBeNull();
    // SOS before any SOF.
    expect(
      imageInfo(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 4, 0, 0, 0xff, 0xd9, 0, 0])),
    ).toBeNull();
  });

  it("returns null for SVG, GIF, HTML, BMP, empty and tiny inputs", () => {
    const svg = text('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"></svg>');
    const gif = new Uint8Array([...Buffer.from("GIF89a"), 32, 0, 32, 0, 0, 0, 0, 0x3b]);
    const html = text("<!doctype html><html><body><script>alert(1)</script>");
    const bmp = new Uint8Array([0x42, 0x4d, ...new Array(60).fill(0)]);
    for (const input of [svg, gif, html, bmp, new Uint8Array(), new Uint8Array([0x89])]) {
      expect(imageInfo(input)).toBeNull();
    }
  });

  it("returns null for a polyglot that only starts like an image", () => {
    const fake = concatBytes(makePng(32, 32).subarray(0, 8), text("<html><script>x</script>"));
    expect(imageInfo(fake)).toBeNull();
  });
});

describe("checkImage limits", () => {
  const { minSide, maxSide } = SCREENSHOT_LIMITS;
  const at = (w: number, h: number) => checkImage(makePng(w, h), "image/png");

  it("accepts every edge and refuses one past it", () => {
    expect(at(minSide, minSide).ok).toBe(true);
    expect(at(minSide - 1, 32).ok).toBe(false);
    expect(at(32, minSide - 1).ok).toBe(false);
    expect(at(maxSide, 64).ok).toBe(true);
    expect(at(maxSide + 1, 64).ok).toBe(false);
    expect(at(64, maxSide + 1).ok).toBe(false);
  });

  it("refuses more than 8 388 608 pixels even within each side", () => {
    // 4096 × 2048 = 8 388 608 exactly; one more row is over (forged header, no pixel data).
    const exact = makePng(32, 32, { header: { width: 4096, height: 2048 } });
    const over = makePng(32, 32, { header: { width: 4096, height: 2049 } });
    expect(checkImage(exact, "image/png").ok).toBe(true);
    expect(checkImage(over, "image/png").ok).toBe(false);
  });

  it("refuses a type that differs from the declared one, and animation", () => {
    expect(checkImage(makePng(32, 32), "image/webp").ok).toBe(false);
    expect(checkImage(JPEG_BASELINE, "image/png").ok).toBe(false);
    expect(checkImage(WEBP_ANIMATED, "image/webp").ok).toBe(false);
    expect(checkImage(makePng(32, 32, { before: [actlChunk()] }), "image/png").ok).toBe(false);
  });
});
