import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { type DbOrTx, schema } from "@overmark/db";
import { eq } from "drizzle-orm";
import type { Config } from "../config";

// Binds an email verification to the browser that signed up (review C1, deviation D1).
//
// With email on, `/sign-up/email` takes a password before the mailbox is proven. Whoever signs
// up first for an address sets that password, and Better Auth keeps it when the address is
// verified, whoever clicks the link. So sign-up leaves a signed, HttpOnly cookie in the
// browser that created the account. When the verification link is opened without it, the
// address is still verified for the person who clicked, but every password and session the
// account had before are deleted: they belonged to someone who never proved the mailbox.

export const SIGNUP_BINDING_COOKIE = "overmark.signup_browser";

/** As long as a verification link is valid (auth.ts `emailVerification.expiresIn`). */
export const SIGNUP_BINDING_MAX_AGE_SECONDS = 60 * 60 * 24;

/** One browser may hold bindings for a few pending sign-ups (e.g. two addresses). */
const MAX_BINDINGS = 5;

const { account, session, user } = schema;

/**
 * Set by the HTTP handler around one `/sign-up/email` request; the user-create hook records
 * the id of an account that was really created. A sign-up for an address that already exists
 * gets Better Auth's generic answer and creates nothing, so it gets a decoy instead of a
 * binding (review N6, V4): the person who signed up first stays the only one whose browser can
 * keep the password.
 */
export interface SignupCapture {
  userId?: string;
}
export const signupCapture = new AsyncLocalStorage<SignupCapture>();

function mac(secret: string, userId: string): string {
  return createHmac("sha256", secret).update(`signup-browser:${userId}`).digest("base64url");
}

function parseList(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(".")
    .filter((entry) => /^[A-Za-z0-9_-]{43}$/.test(entry))
    .slice(-MAX_BINDINGS);
}

/**
 * A decoy entry: 16 random bytes and a 16-byte tag over them, the same 43 characters as a
 * binding. Only the server can tell it from one (review V4).
 */
function decoy(secret: string): string {
  const nonce = randomBytes(16);
  return Buffer.concat([nonce, decoyTag(secret, nonce)]).toString("base64url");
}

function decoyTag(secret: string, nonce: Buffer): Buffer {
  return createHmac("sha256", secret)
    .update("signup-decoy:")
    .update(nonce)
    .digest()
    .subarray(0, 16);
}

function isDecoy(secret: string, entry: string): boolean {
  const raw = Buffer.from(entry, "base64url");
  if (raw.length !== 32) return false;
  return timingSafeEqual(raw.subarray(16), decoyTag(secret, raw.subarray(0, 16)));
}

/**
 * The cookie value after a 200 sign-up: `userId` when it created that account, null when it
 * created nothing (review N6: the answer must look the same either way). `existing` may hold
 * several values of the cookie (review N8).
 *
 * Both cases append exactly one entry, a binding or a decoy, and when that makes more than
 * five, drop exactly one of the earlier entries: the oldest decoy if there is one, otherwise
 * the oldest entry. So repeated sign-ups that create nothing replace their own decoys and never
 * push out the binding of the account just created (review V4); only a browser that already
 * holds five non-decoy entries loses its oldest one, once. The new entry is never the one
 * dropped, so from outside the two cases cannot be told apart.
 */
export function addBinding(
  secret: string,
  existing: string | readonly string[] | null,
  userId: string | null,
): string {
  const list = parseAll(existing);
  while (list.length >= MAX_BINDINGS) {
    const index = list.findIndex((entry) => isDecoy(secret, entry));
    list.splice(index === -1 ? 0 : index, 1);
  }
  list.push(userId === null ? decoy(secret) : mac(secret, userId));
  return list.join(".");
}

function parseAll(value: string | readonly string[] | null): string[] {
  const values = value === null ? [] : typeof value === "string" ? [value] : value;
  return [...new Set(values.flatMap((v) => parseList(v)))];
}

/**
 * Whether any value of the cookie carries the binding for `userId`. Every value counts: a
 * cookie of the same name planted from a sibling subdomain comes first in the header and must
 * not hide the real one (review N8).
 */
export function hasBinding(
  secret: string,
  value: string | readonly string[] | null,
  userId: string,
): boolean {
  const expected = Buffer.from(mac(secret, userId));
  return parseAll(value).some((entry) => {
    const actual = Buffer.from(entry);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}

/**
 * Every value of the cookie `name` in a Cookie header. A value that is not valid
 * percent-encoding is skipped, never thrown on (review N7).
 */
export function readCookies(header: string | null | undefined, name: string): string[] {
  const values: string[] = [];
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index === -1 || part.slice(0, index).trim() !== name) continue;
    try {
      values.push(decodeURIComponent(part.slice(index + 1).trim()));
    } catch {
      // Malformed: as if absent.
    }
  }
  return values;
}

export function bindingCookieOptions(config: Pick<Config, "publicUrl">) {
  return {
    httpOnly: true,
    secure: new URL(config.publicUrl).protocol === "https:",
    sameSite: "lax" as const,
    // Only the verification link needs it.
    path: "/api/auth/verify-email",
    maxAge: SIGNUP_BINDING_MAX_AGE_SECONDS,
  };
}

/**
 * The name an account gets back when what the earlier, unproven person chose is dropped: the
 * address's local part (review N5).
 */
export function defaultName(email: string): string {
  const local = email.split("@")[0] ?? "";
  return local.replace(/\p{Cc}/gu, "").slice(0, 80) || "user";
}

/**
 * Deletes every account link (the credential password included) and every session of a user
 * whose address is being verified by someone who did not sign up in this browser, and resets
 * the name and image the earlier person chose (review N5).
 */
export async function revokeUnprovenAccess(
  db: DbOrTx,
  userId: string,
  email: string,
): Promise<{ accounts: number; sessions: number }> {
  const accounts = await db
    .delete(account)
    .where(eq(account.userId, userId))
    .returning({ id: account.id });
  const sessions = await db
    .delete(session)
    .where(eq(session.userId, userId))
    .returning({ id: session.id });
  await resetUnprovenProfile(db, userId, email);
  return { accounts: accounts.length, sessions: sessions.length };
}

/**
 * Resets the name and image that whoever signed up first chose, to the address's local part and
 * none. Used on every path that proves an unverified address without the sign-up browser's
 * binding: the confirmation link (above), a magic link and a password reset (review V5).
 */
export async function resetUnprovenProfile(
  db: DbOrTx,
  userId: string,
  email: string,
): Promise<void> {
  await db
    .update(user)
    .set({ name: defaultName(email), image: null, updatedAt: new Date() })
    .where(eq(user.id, userId));
}

/**
 * Set by the email-link handlers (`http/email-links.ts`) around the confirming POST: the
 * verification hooks record what happened, so the page can say it.
 */
export interface LinkCapture {
  /** The address whose verification ran (not set when it was already verified). */
  verifiedEmail?: string;
  /** The earlier password, sessions, name and image were removed. */
  unprovenRemoved?: boolean;
  /** A magic link proved an unverified address: its earlier password (if any) was removed. */
  passwordRemoved?: boolean;
}
export const linkCapture = new AsyncLocalStorage<LinkCapture>();
