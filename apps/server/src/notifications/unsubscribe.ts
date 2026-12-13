import { createHmac, timingSafeEqual } from "node:crypto";

// Unsubscribe tokens (notifications design §3.4): `ou1.<payload>.<signature>`, both base64url;
// payload `{ t: "user" | "guest", i: id }`, signature HMAC-SHA256 over "ou1." + payload with a key
// derived from AUTH_SECRET. No expiry and no database row: a token can only switch email off,
// and links must keep working in archived mail. Rotating AUTH_SECRET invalidates old links.

export const UNSUBSCRIBE_PREFIX = "ou1";
export const MAX_TOKEN_LENGTH = 512;

export interface UnsubscribeSubject {
  type: "user" | "guest";
  id: string;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

function key(secret: string): Buffer {
  return createHmac("sha256", secret).update("overmark:unsubscribe:v1").digest();
}

function sign(secret: string, payload: string): Buffer {
  return createHmac("sha256", key(secret)).update(`${UNSUBSCRIBE_PREFIX}.${payload}`).digest();
}

export function createUnsubscribeToken(secret: string, subject: UnsubscribeSubject): string {
  const payload = Buffer.from(JSON.stringify({ t: subject.type, i: subject.id })).toString(
    "base64url",
  );
  return `${UNSUBSCRIBE_PREFIX}.${payload}.${sign(secret, payload).toString("base64url")}`;
}

/** The subject of a valid token, else null. The signature is compared in constant time. */
export function verifyUnsubscribeToken(
  secret: string,
  token: string | null | undefined,
): UnsubscribeSubject | null {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== UNSUBSCRIBE_PREFIX) return null;
  const [, payload = "", signature = ""] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(payload) || !/^[A-Za-z0-9_-]+$/.test(signature)) return null;
  const expected = sign(secret, payload);
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const { t, i } = (parsed ?? {}) as { t?: unknown; i?: unknown };
  if ((t !== "user" && t !== "guest") || typeof i !== "string" || !ID.test(i)) return null;
  return { type: t, id: i };
}

/** `a•••@example.com`: enough to recognise one's own address, not to learn someone else's. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "•••";
  return `${email.slice(0, 1)}•••${email.slice(at)}`;
}
