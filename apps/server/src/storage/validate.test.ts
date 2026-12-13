import { LOGO_LIMITS } from "@overmark/shared";
import { describe, expect, it } from "vitest";
import {
  actlChunk,
  JPEG_BASELINE,
  makePng,
  textChunk,
  WEBP_ANIMATED,
  WEBP_LOSSY,
} from "../test/images";
import { checkImage } from "./validate";

// Logo limits (notifications design §6.1, §10.1): checkImage with LOGO_LIMITS.

const logo = (bytes: Uint8Array, type: "image/png" | "image/jpeg" | "image/webp" = "image/png") =>
  checkImage(bytes, type, LOGO_LIMITS).ok;

/** A 32 × 32 PNG padded with a text chunk to exactly `size` bytes. */
function pngOfSize(size: number): Uint8Array {
  const base = makePng(32, 32).length;
  const pad = size - base - 12 - "Comment".length - 1;
  const bytes = makePng(32, 32, { after: [textChunk("Comment", "x".repeat(pad))] });
  expect(bytes.length).toBe(size);
  return bytes;
}

describe("checkImage with LOGO_LIMITS", () => {
  it("accepts the side edges and refuses one past them", () => {
    expect(logo(makePng(16, 16))).toBe(true);
    expect(logo(makePng(15, 32))).toBe(false);
    expect(logo(makePng(32, 15))).toBe(false);
    // Forged headers: the check reads dimensions, not pixels.
    expect(logo(makePng(32, 32, { header: { width: 2048, height: 2048 } }))).toBe(true);
    expect(logo(makePng(32, 32, { header: { width: 2049, height: 64 } }))).toBe(false);
    expect(logo(makePng(32, 32, { header: { width: 64, height: 2049 } }))).toBe(false);
  });

  it("accepts 256 KiB and refuses one byte more", () => {
    expect(logo(pngOfSize(LOGO_LIMITS.maxBytes))).toBe(true);
    expect(logo(pngOfSize(LOGO_LIMITS.maxBytes + 1))).toBe(false);
  });

  it("refuses animation, other formats and a mismatched type", () => {
    expect(logo(WEBP_ANIMATED, "image/webp")).toBe(false);
    expect(logo(makePng(32, 32, { before: [actlChunk()] }))).toBe(false);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect(logo(svg)).toBe(false);
    const gif = new TextEncoder().encode("GIF89a\x10\x00\x10\x00\x00\x00\x00;");
    expect(logo(gif)).toBe(false);
    expect(logo(makePng(32, 32), "image/jpeg")).toBe(false);
    expect(logo(JPEG_BASELINE, "image/jpeg")).toBe(true);
    expect(logo(WEBP_LOSSY, "image/webp")).toBe(true);
  });

  it("keeps the screenshot limits as the default", () => {
    expect(
      checkImage(makePng(32, 32, { header: { width: 4096, height: 64 } }), "image/png").ok,
    ).toBe(true);
  });
});
