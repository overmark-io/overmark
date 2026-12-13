import { createHmac } from "node:crypto";

// Standard Webhooks signatures (MCP and webhooks design §3.5):
// `v1,<base64 HMAC-SHA256(key, "<id>.<timestamp>.<body>")>`, where the key is the base64 part
// of the `whsec_…` secret. While a rotated-out secret is still valid, a second signature follows
// after a space.

/** The HMAC key of a `whsec_…` secret (also accepts the bare base64 part). */
export function secretKey(secret: string): Buffer {
  return Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
}

/** One `v1,<signature>` for `body` exactly as it is sent. */
export function sign(secret: string, id: string, timestamp: number, body: string): string {
  const mac = createHmac("sha256", secretKey(secret))
    .update(`${id}.${timestamp}.${body}`, "utf8")
    .digest("base64");
  return `v1,${mac}`;
}

/** The `webhook-signature` header: the current secret first, then the previous one if any. */
export function signatureHeader(
  secrets: readonly string[],
  id: string,
  timestamp: number,
  body: string,
): string {
  return secrets.map((s) => sign(s, id, timestamp, body)).join(" ");
}
