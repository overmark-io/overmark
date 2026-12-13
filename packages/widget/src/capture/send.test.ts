import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../api/client";
import { ApiFailure } from "../api/errors";
import { post, type Sendable } from "./send";
import type { Shot } from "./types";

// Screenshots design §7.1: the upload goes with the comment, never blocks it, is reused on Retry
// and made again once when the server no longer has it.

const shot = (): Shot => ({
  blob: new Blob(["x"], { type: "image/webp" }),
  type: "image/webp",
  width: 100,
  height: 50,
  highlight: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
  point: null,
});

function api(upload: (() => Promise<unknown>)[]) {
  const request = vi.fn(async () => {
    const next = upload.shift();
    if (!next) throw new Error("unexpected upload");
    return next();
  });
  return { api: { request } as unknown as ApiClient, request };
}

const ok = (id: string) => async () => ({ upload: { id } });
const fails =
  (status: number, code = "x") =>
  async () => {
    throw new ApiFailure(status, code, code);
  };
const created = { comment: { id: "c1" } } as never;

describe("sending with a screenshot", () => {
  it("uploads, then creates with the id, highlight and point; Retry reuses the id", async () => {
    const { api: a, request } = api([ok("up1")]);
    const l: Sendable = { shot: shot() };
    const create = vi.fn(async () => created);
    await post(a, l, create);
    expect(request).toHaveBeenCalledWith("POST", "/uploads", {
      bytes: l.shot?.blob,
      noRetry: true,
      timeoutMs: 15_000,
    });
    expect(create).toHaveBeenCalledWith({
      uploadId: "up1",
      highlight: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
      point: undefined,
    });
    expect(l.upload).toBe("up1");
    create.mockClear();
    await post(a, l, create);
    expect(request).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ uploadId: "up1" }));
  });

  it.each([413, 415, 400, 403, 429, 503, 0])(
    "upload %i: sent without, and says so",
    async (status) => {
      const { api: a } = api([fails(status)]);
      const l: Sendable = { shot: shot() };
      const create = vi.fn(async () => created);
      await post(a, l, create);
      expect(create).toHaveBeenCalledWith(undefined);
      expect(l.lost).toBe(true);
      expect(l.shot).toBeUndefined();
    },
  );

  it("401 on the upload ends the session like any write", async () => {
    const { api: a } = api([fails(401, "unauthorized")]);
    const create = vi.fn();
    await expect(post(a, { shot: shot() }, create)).rejects.toMatchObject({ status: 401 });
    expect(create).not.toHaveBeenCalled();
  });

  it("an upload the server no longer has is made again once", async () => {
    const { api: a, request } = api([ok("up2")]);
    const l: Sendable = { shot: shot(), upload: "expired" };
    const gone = new ApiFailure(400, "validation", "x", {
      issues: [{ path: ["screenshot", "uploadId"], message: "upload not found or expired" }],
    });
    const create = vi.fn().mockRejectedValueOnce(gone).mockResolvedValueOnce(created);
    await post(a, l, create);
    expect(request).toHaveBeenCalledTimes(1);
    expect(create.mock.calls.map((c) => c[0]?.uploadId)).toEqual(["expired", "up2"]);
  });

  it("other create failures are the caller's", async () => {
    const { api: a } = api([ok("up3")]);
    const l: Sendable = { shot: shot() };
    const create = vi
      .fn()
      .mockRejectedValue(new ApiFailure(400, "validation", "x", { mentions: [] }));
    await expect(post(a, l, create)).rejects.toMatchObject({ status: 400 });
    expect(create).toHaveBeenCalledTimes(1);
    expect(l.upload).toBe("up3");
  });
});
