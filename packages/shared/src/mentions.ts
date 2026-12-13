import type { Person } from "./comments";

// Mentions in a comment or reply body (comments design §6.2). The body is plain text; a mention
// is the token `@[user:<id>]` or `@[guest:<id>]`. Nothing here produces HTML: a client renders
// the segments of `splitBody` as text nodes, and a token whose person is not in the response's
// `mentions` stays literal text.

export const MENTION_TOKEN = /@\[(user|guest):([A-Za-z0-9_-]{1,64})\]/g;

/** Most distinct people one body may mention. */
export const MAX_MENTIONS_PER_BODY = 20;

export interface MentionRef {
  type: "user" | "guest";
  id: string;
}

/** The distinct people a body mentions, in order of first appearance. */
export function parseMentions(body: string): MentionRef[] {
  const seen = new Set<string>();
  const out: MentionRef[] = [];
  for (const m of body.matchAll(MENTION_TOKEN)) {
    const type = m[1] as MentionRef["type"];
    const id = m[2] as string;
    const key = `${type}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ type, id });
  }
  return out;
}

export type BodySegment = { text: string } | { mention: Person };

/**
 * The body as text and mention segments. A token becomes a mention only when its person is in
 * `mentions`; otherwise it stays text. Adjacent text is merged.
 */
export function splitBody(body: string, mentions: readonly Person[]): BodySegment[] {
  const byKey = new Map(mentions.map((p) => [`${p.type}:${p.id}`, p]));
  const out: BodySegment[] = [];
  const pushText = (text: string) => {
    if (text.length === 0) return;
    const last = out[out.length - 1];
    if (last && "text" in last) last.text += text;
    else out.push({ text });
  };
  let at = 0;
  for (const m of body.matchAll(MENTION_TOKEN)) {
    const start = m.index ?? 0;
    pushText(body.slice(at, start));
    const person = byKey.get(`${m[1]}:${m[2]}`);
    if (person) out.push({ mention: person });
    else pushText(m[0]);
    at = start + m[0].length;
  }
  pushText(body.slice(at));
  return out;
}
