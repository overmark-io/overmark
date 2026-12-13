import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

// Webhook signing secrets at rest (MCP and webhooks design §3.1): AES-256-GCM under a key derived
// from `AUTH_SECRET` with HKDF-SHA256 (salt "overmark", info "webhook-secret v1"). Stored as
// `v1.<iv>.<tag>.<ciphertext>`, each base64url, with the endpoint id as GCM additional data, so a
// ciphertext copied onto another endpoint does not decrypt (review N5). Changing `AUTH_SECRET`
// makes every stored secret unreadable (`SecretUnreadableError`) until the endpoint's secret is
// rotated.

const PREFIX = "whsec_";
const FORMAT = "v1";

/** The stored secret cannot be decrypted: another `AUTH_SECRET`, or the value was changed. */
export class SecretUnreadableError extends Error {
  override name = "SecretUnreadableError";
  constructor() {
    super("secret unreadable");
  }
}

/** `whsec_` + base64 of 32 random bytes (Standard Webhooks). */
export function generateSecret(): string {
  return `${PREFIX}${randomBytes(32).toString("base64")}`;
}

/** What the dashboard shows: `whsec_` and the first 6 characters. */
export function secretStart(secret: string): string {
  return secret.slice(0, PREFIX.length + 6);
}

const keys = new Map<string, Buffer>();

function keyFor(authSecret: string): Buffer {
  let key = keys.get(authSecret);
  if (!key) {
    key = Buffer.from(hkdfSync("sha256", authSecret, "overmark", "webhook-secret v1", 32));
    keys.set(authSecret, key);
  }
  return key;
}

const aad = (endpointId: string) => Buffer.from(`webhook_endpoint:${endpointId}`, "utf8");

export function encryptSecret(authSecret: string, endpointId: string, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(authSecret), iv);
  cipher.setAAD(aad(endpointId));
  const ct = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [FORMAT, iv, tag, ct]
    .map((p) => (typeof p === "string" ? p : p.toString("base64url")))
    .join(".");
}

export function decryptSecret(authSecret: string, endpointId: string, stored: string): string {
  const parts = stored.split(".");
  if (parts.length !== 4 || parts[0] !== FORMAT) throw new SecretUnreadableError();
  try {
    const [iv, tag, ct] = parts.slice(1).map((p) => Buffer.from(p, "base64url")) as [
      Buffer,
      Buffer,
      Buffer,
    ];
    if (iv.length !== 12 || tag.length !== 16) throw new SecretUnreadableError();
    const decipher = createDecipheriv("aes-256-gcm", keyFor(authSecret), iv);
    decipher.setAAD(aad(endpointId));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretUnreadableError();
  }
}
