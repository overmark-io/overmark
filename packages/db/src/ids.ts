import { randomBytes } from "node:crypto";

/** Primary key for Overmark's own tables: 120 random bits, 20 URL-safe characters. */
export function newId(): string {
  return randomBytes(15).toString("base64url");
}
