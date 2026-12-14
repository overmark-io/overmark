import { createHmac, timingSafeEqual } from "node:crypto";

/** Standard Webhooks signs the exact bytes, not a re-serialized JSON object. */
export function verify(
  headers: Headers,
  raw: Uint8Array,
  secret: string,
  now = Date.now(),
): string | null {
  const id = headers.get("webhook-id"),
    time = headers.get("webhook-timestamp"),
    signatures = headers.get("webhook-signature");
  if (
    !id ||
    !/^[\w.-]{1,200}$/.test(id) ||
    !time ||
    !/^\d+$/.test(time) ||
    Math.abs(Math.floor(now / 1000) - Number(time)) > 300 ||
    !signatures ||
    !secret
  )
    return null;
  const keys = [Buffer.from(secret)];
  const encoded = secret.replace(/^whsec_/, "");
  if (/^[a-zA-Z0-9+/_-]+={0,2}$/.test(encoded)) {
    const decoded = Buffer.from(encoded, "base64");
    if (decoded.length) keys.push(decoded);
  }
  const expected = keys.map((key) =>
    createHmac("sha256", key).update(`${id}.${time}.`).update(raw).digest(),
  );
  for (const part of signatures.split(" ")) {
    if (!/^v1,[a-zA-Z0-9+/]{43}=$/.test(part)) continue;
    const sig = Buffer.from(part.slice(3), "base64");
    if (expected.some((h) => timingSafeEqual(h, sig))) return id;
  }
  return null;
}
