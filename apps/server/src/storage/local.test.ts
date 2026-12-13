import { chmodSync, existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BAD_KEYS, tempLocalStorage } from "../test/storage";
import { StorageKeyError } from "./types";

const KEY = "screenshots/org/proj/att.png";
const read = async (body: ReadableStream<Uint8Array>) =>
  Buffer.from(await new Response(body).arrayBuffer());

describe("local storage driver", () => {
  it("puts, gets and deletes in its folder", async () => {
    const s = tempLocalStorage();
    await s.put(KEY, new Uint8Array([1, 2, 3]), "image/png");
    expect(existsSync(join(s.root, KEY))).toBe(true);
    const got = await s.get(KEY);
    expect(got?.size).toBe(3);
    expect([...(await read(got?.body as ReadableStream<Uint8Array>))]).toEqual([1, 2, 3]);
    await s.put(KEY, new Uint8Array([9]), "image/png");
    expect([...(await read((await s.get(KEY))?.body as ReadableStream<Uint8Array>))]).toEqual([9]);
    await s.delete(KEY);
    expect(await s.get(KEY)).toBeNull();
  });

  it("a missing key is null; delete is idempotent", async () => {
    const s = tempLocalStorage();
    expect(await s.get(KEY)).toBeNull();
    await expect(s.delete(KEY)).resolves.toBeUndefined();
    await expect(s.delete(KEY)).resolves.toBeUndefined();
  });

  it("writes through a temp file and rename, so a reader never sees a partial file", async () => {
    const s = tempLocalStorage();
    const big = new Uint8Array(1_500_000).fill(7);
    await s.put(KEY, new Uint8Array([1]), "image/png");
    const writes = Array.from({ length: 5 }, () => s.put(KEY, big, "image/png"));
    const sizes: number[] = [];
    for (let i = 0; i < 20; i++) {
      const got = await s.get(KEY);
      if (got) sizes.push((await read(got.body)).length);
    }
    await Promise.all(writes);
    for (const size of sizes) expect([1, big.length]).toContain(size);
    expect(readdirSync(join(s.root, "screenshots/org/proj"))).toEqual(["att.png"]);
  });

  it("refuses keys outside the pattern before touching the disk", async () => {
    const s = tempLocalStorage();
    for (const key of BAD_KEYS) {
      await expect(s.put(key, new Uint8Array([1]), "image/png"), key).rejects.toThrow(
        StorageKeyError,
      );
      await expect(s.get(key)).rejects.toThrow(StorageKeyError);
      await expect(s.delete(key)).rejects.toThrow(StorageKeyError);
    }
    expect(existsSync(join(s.root, "screenshots"))).toBe(false);
  });

  it("check() is ok on a writable folder and error on a read-only one", async () => {
    const s = tempLocalStorage();
    expect(s.state()).toMatchObject({ state: "error", checkedAt: null });
    expect(await s.check()).toMatchObject({
      driver: "local",
      state: "ok",
      location: s.root,
      error: null,
    });
    expect(readdirSync(join(s.root, ".overmark-probe"))).toEqual([]);
    const ro = tempLocalStorage();
    chmodSync(ro.root, 0o500);
    try {
      const state = await ro.check();
      expect(state.state).toBe("error");
      expect(state.error).toMatch(/^local check E[A-Z]+$/);
      expect(ro.state()).toEqual(state);
    } finally {
      chmodSync(ro.root, 0o700);
    }
  });

  it("sweeps temp files older than an hour under screenshots/ only", async () => {
    const s = tempLocalStorage();
    const dir = join(s.root, "screenshots/o/p");
    mkdirSync(dir, { recursive: true });
    const old = join(dir, "a.png.0011aabb.tmp");
    const fresh = join(dir, "b.png.ccdd0011.tmp");
    const keep = join(dir, "c.png");
    for (const f of [old, fresh, keep]) writeFileSync(f, "x");
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60_000);
    utimesSync(old, twoHoursAgo, twoHoursAgo);
    utimesSync(keep, twoHoursAgo, twoHoursAgo);
    expect(await s.sweepTemp()).toBe(1);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(keep)).toBe(true);
  });
});
