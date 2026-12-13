import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

// The demo's mailbox (dashboard design §11.1): the instance runs with
// OVERMARK_MAIL_CAPTURE_DIR, which writes each message as `<ms>-<id>.json`
// `{ to, subject, text, html }`. Seeding and browser tests read links from here.

export interface CapturedMail {
  to: string;
  subject: string;
  text: string;
  /** http(s) links in the text, in order. */
  links: string[];
  /** Milliseconds since epoch, from the file name. */
  at: number;
}

const LINK = /https?:\/\/[^\s<>"')\]]+/g;

export function readMailbox(dir: string): CapturedMail[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^\d+-.+\.json$/.test(f))
    .sort()
    .map((f) => {
      const raw = JSON.parse(readFileSync(join(dir, f), "utf8")) as {
        to: string;
        subject: string;
        text: string;
      };
      return {
        to: raw.to.toLowerCase(),
        subject: raw.subject,
        text: raw.text,
        links: raw.text.match(LINK) ?? [],
        at: Number(f.split("-")[0]),
      };
    });
}

/** The newest message to `to` (optionally newer than `after` ms), or null. */
export function newestMail(dir: string, to: string, after = 0): CapturedMail | null {
  const all = readMailbox(dir).filter((m) => m.to === to.toLowerCase() && m.at > after);
  return all.at(-1) ?? null;
}

/** Polls until a message to `to` arrives (the outbox sends right after the request). */
export async function waitForMail(
  dir: string,
  to: string,
  options: { after?: number; timeoutMs?: number; match?: RegExp } = {},
): Promise<CapturedMail> {
  const deadline = Date.now() + (options.timeoutMs ?? 15_000);
  for (;;) {
    const found = readMailbox(dir)
      .filter((m) => m.to === to.toLowerCase() && m.at > (options.after ?? 0))
      .filter((m) => !options.match || options.match.test(m.text) || options.match.test(m.subject))
      .at(-1);
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`no email to ${to} arrived`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

export function clearMailbox(dir: string): void {
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) rmSync(join(dir, f), { force: true });
}
