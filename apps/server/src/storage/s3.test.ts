import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type FakeS3, startFakeS3 } from "../test/fake-s3";
import { BAD_KEYS } from "../test/storage";
import type { S3Config } from "./s3";
import { createS3Storage } from "./s3";
import { StorageError, StorageKeyError } from "./types";

const KEY = "screenshots/org/proj/att.png";
const bytes = (s: string) => new Uint8Array(Buffer.from(s));
const read = async (body: ReadableStream<Uint8Array>) =>
  Buffer.from(await new Response(body).arrayBuffer()).toString();

describe("S3 driver against the in-process fake", () => {
  let s3: FakeS3;
  let config: S3Config;
  beforeAll(async () => {
    s3 = await startFakeS3();
    config = {
      driver: "s3",
      bucket: s3.bucket,
      region: "us-east-1",
      endpoint: s3.endpoint,
      accessKeyId: s3.accessKeyId,
      secretAccessKey: s3.secretAccessKey,
      sessionToken: null,
      forcePathStyle: true,
      prefix: "",
    };
  });
  afterAll(() => s3?.close());
  beforeEach(() => {
    s3.objects.clear();
    s3.requests.length = 0;
    s3.failNext(0);
    s3.hangNext(0, 0);
    s3.resetNext(0);
    s3.refuse(null);
  });

  const fast = { timeouts: { put: 300, get: 300, delete: 300, check: 1500 }, retryDelayMs: 5 };

  it.each([
    ["path style", { forcePathStyle: true }],
    ["virtual-hosted", { forcePathStyle: false }],
    ["with a prefix", { forcePathStyle: true, prefix: "overmark/shots/" }],
    ["region auto (R2)", { forcePathStyle: true, region: "auto" }],
  ] as const)("put, get and delete round trip: %s", async (_, over) => {
    const storage = createS3Storage({ ...config, ...over }, fast);
    await storage.put(KEY, bytes("hello image"), "image/png");
    const stored = s3.objects.get(`${"prefix" in over ? over.prefix : ""}${KEY}`);
    expect(stored?.contentType).toBe("image/png");
    expect(stored?.body.toString()).toBe("hello image");
    const got = await storage.get(KEY);
    expect(got?.size).toBe(11);
    expect(await read(got?.body as ReadableStream<Uint8Array>)).toBe("hello image");
    await storage.delete(KEY);
    expect(s3.objects.size).toBe(0);
    if (!over.forcePathStyle) {
      expect(s3.requests.every((r) => r.host.startsWith(`${s3.bucket}.localhost:`))).toBe(true);
    }
  });

  it("a missing key is null; deleting a missing key succeeds", async () => {
    const storage = createS3Storage(config, fast);
    expect(await storage.get(KEY)).toBeNull();
    await expect(storage.delete(KEY)).resolves.toBeUndefined();
  });

  it("retries once on a 500, then succeeds", async () => {
    const storage = createS3Storage(config, fast);
    s3.failNext(1);
    await storage.put(KEY, bytes("x"), "image/png");
    expect(s3.requests.map((r) => r.status)).toEqual([500, 200]);
    s3.failNext(1);
    expect(await storage.get(KEY)).not.toBeNull();
    s3.failNext(1);
    await storage.delete(KEY);
    expect(s3.objects.size).toBe(0);
  });

  it("two 500s in a row surface as a driver error with the code only", async () => {
    const storage = createS3Storage(config, fast);
    s3.failNext(2);
    await expect(storage.put(KEY, bytes("x"), "image/png")).rejects.toThrow(
      /^s3 PUT 500 InternalError$/,
    );
  });

  it("a reset socket is retried once", async () => {
    const storage = createS3Storage(config, fast);
    s3.resetNext(1);
    await storage.put(KEY, bytes("x"), "image/png");
    expect(s3.objects.has(KEY)).toBe(true);
  });

  it("a timeout surfaces as a driver error", async () => {
    const storage = createS3Storage(config, fast);
    s3.hangNext(1, 600);
    await expect(storage.put(KEY, bytes("x"), "image/png")).rejects.toThrow(/^s3 PUT timed out$/);
  });

  it("a wrong secret is refused by the fake's own SigV4 check", async () => {
    const storage = createS3Storage({ ...config, secretAccessKey: "wrong" }, fast);
    await expect(storage.put(KEY, bytes("x"), "image/png")).rejects.toThrow(
      /^s3 PUT 403 SignatureDoesNotMatch$/,
    );
  });

  it("an unknown bucket is NoSuchBucket", async () => {
    const storage = createS3Storage({ ...config, bucket: "nope-bucket" }, fast);
    await expect(storage.put(KEY, bytes("x"), "image/png")).rejects.toThrow(/NoSuchBucket/);
  });

  it("check() is ok, and on failure keeps the code only (no URL, no signature)", async () => {
    const good = createS3Storage(config, fast);
    expect(await good.check()).toMatchObject({
      driver: "s3",
      state: "ok",
      location: `${s3.bucket} at localhost:${s3.port}`,
      error: null,
    });
    expect(s3.objects.size).toBe(0);
    const bad = createS3Storage({ ...config, secretAccessKey: "wrong-secret" }, fast);
    const state = await bad.check();
    expect(state.state).toBe("error");
    expect(state.error).toBe("s3 PUT 403 SignatureDoesNotMatch");
    const text = JSON.stringify(state);
    for (const secret of ["wrong-secret", "Signature=", "http://", s3.accessKeyId]) {
      expect(text).not.toContain(secret);
    }
  });

  it("a failed check leaves no probe object behind (review R18)", async () => {
    s3.refuse("GET");
    const storage = createS3Storage(config, fast);
    for (let i = 0; i < 3; i++) expect((await storage.check()).state).toBe("error");
    expect([...s3.objects.keys()]).toEqual([]);
    // A bucket that refuses deletes still fails the check.
    s3.refuse("DELETE");
    const state = await storage.check();
    expect(state.state).toBe("error");
    expect(state.error).toContain("DELETE 403");
  });

  it("refuses keys outside the pattern before any request", async () => {
    const storage = createS3Storage(config, fast);
    for (const key of BAD_KEYS) {
      await expect(storage.put(key, bytes("x"), "image/png")).rejects.toThrow(StorageKeyError);
      await expect(storage.get(key)).rejects.toThrow(StorageKeyError);
      await expect(storage.delete(key)).rejects.toThrow(StorageKeyError);
    }
    expect(s3.requests).toHaveLength(0);
  });

  it("errors are StorageError instances", async () => {
    const storage = createS3Storage({ ...config, endpoint: "http://localhost:1" }, fast);
    const error = await storage.get(KEY).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StorageError);
    expect((error as Error).message).toMatch(/^s3 GET (ECONNREFUSED|network error)$/);
  });
});
