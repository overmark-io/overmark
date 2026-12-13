import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { clientIp } from "./client-ip";

async function ipFor(hops: number, xff?: string) {
  const app = new Hono();
  app.get("/", (c) => c.text(String(clientIp(c, hops))));
  const res = await app.request("/", { headers: xff ? { "x-forwarded-for": xff } : {} });
  return res.text();
}

describe("clientIp", () => {
  it("uses the entry our proxy appended (n-th from the right)", async () => {
    expect(await ipFor(1, "6.6.6.6, 198.51.100.4")).toBe("198.51.100.4");
    expect(await ipFor(2, "6.6.6.6, 198.51.100.4, 10.0.0.2")).toBe("198.51.100.4");
  });

  it("falls back to the socket address when the header is short or hops is 0", async () => {
    // app.request has no socket, so the fallback is null here.
    expect(await ipFor(2, "198.51.100.4")).toBe("null");
    expect(await ipFor(0, "198.51.100.4")).toBe("null");
    expect(await ipFor(1)).toBe("null");
  });
});
