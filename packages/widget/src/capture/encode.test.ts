import { describe, expect, it, vi } from "vitest";
import { type Canvasish, encode } from "./encode";

// Screenshots design §4.6, §10.1: WebP → JPEG fallback and the size ladder, on a fake canvas.

const MiB = 1024 * 1024;

/** A canvas whose encoder answers `size(type, quality, width)` bytes of `answer(type)`. */
function canvas(
  size: (type: string, q: number, w: number) => number,
  answer = (type: string) => type,
  w = 2560,
): Canvasish & { calls: [string, number, number][] } {
  const calls: [string, number, number][] = [];
  return {
    width: w,
    height: Math.round(w * 0.625),
    calls,
    toBlob(cb: BlobCallback, type?: string, q?: number) {
      const t = type ?? "image/png";
      calls.push([t, q ?? 1, w]);
      cb(new Blob([new Uint8Array(size(t, q ?? 1, w))], { type: answer(t) }));
    },
  };
}

describe("encode", () => {
  it("WebP 0.82 when the browser encodes WebP", async () => {
    const c = canvas(() => 300_000);
    const shrink = vi.fn();
    const out = await encode(c, shrink);
    expect(out).toMatchObject({ type: "image/webp", width: 2560, height: 1600 });
    expect(out?.blob.size).toBe(300_000);
    expect(c.calls).toEqual([["image/webp", 0.82, 2560]]);
    expect(shrink).not.toHaveBeenCalled();
  });

  it("JPEG 0.85 when WebP comes back as PNG (Safari)", async () => {
    const c = canvas(
      () => 100_000,
      (t) => (t === "image/webp" ? "image/png" : t),
    );
    const out = await encode(c, vi.fn());
    expect(out?.type).toBe("image/jpeg");
    expect(c.calls.map(([t, q]) => [t, q])).toEqual([
      ["image/webp", 0.82],
      ["image/jpeg", 0.85],
    ]);
  });

  it("over 2 MiB: again at 0.6, then 0.75 × the size at 0.7", async () => {
    const big = canvas((_t, q) => (q > 0.65 ? 3 * MiB : 1.5 * MiB));
    expect((await encode(big, vi.fn()))?.blob.size).toBe(1.5 * MiB);
    expect(big.calls.map(([, q]) => q)).toEqual([0.82, 0.6]);

    const huge = canvas(() => 3 * MiB);
    const small = canvas(() => MiB, undefined, 1920);
    const shrink = vi.fn(() => small);
    const out = await encode(huge, shrink);
    expect(shrink).toHaveBeenCalledWith(0.75);
    expect(out).toMatchObject({ width: 1920, height: 1200 });
    expect(small.calls).toEqual([["image/webp", 0.7, 1920]]);
  });

  it("still too large, or nothing encoded: no screenshot", async () => {
    const huge = canvas(() => 3 * MiB);
    expect(await encode(huge, () => canvas(() => 3 * MiB))).toBeNull();
    const none: Canvasish = { width: 1, height: 1, toBlob: (cb) => cb(null) };
    expect(await encode(none, vi.fn())).toBeNull();
  });
});
