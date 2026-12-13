import type { Person } from "./comments";
import { splitBody } from "./mentions";

// Mentions in a plain textarea (widget design §7.4, dashboard design §6.4), shared by the widget
// and the dashboard; zod-free (export `./mention-ranges`). The field shows `@Anna Smith`; which person
// that is lives only in this model, as ranges over the text. The API gets `@[user:<id>]` tokens.

export interface MentionRange {
  start: number;
  end: number;
  person: Person;
}

export interface MentionModel {
  text: string;
  mentions: MentionRange[];
}

export const emptyModel = (): MentionModel => ({ text: "", mentions: [] });

/**
 * The field's text changed from `model.text` to `next`. The changed region lies between the
 * common prefix and the common suffix: a mention before it stays, after it shifts by the length
 * difference, overlapping it is dropped (its text stays as plain text).
 */
export function applyEdit(model: MentionModel, next: string): MentionModel {
  const prev = model.text;
  if (prev === next) return model;
  let prefix = 0;
  const max = Math.min(prev.length, next.length);
  while (prefix < max && prev.charCodeAt(prefix) === next.charCodeAt(prefix)) prefix++;
  let suffix = 0;
  while (
    suffix < max - prefix &&
    prev.charCodeAt(prev.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)
  ) {
    suffix++;
  }
  const changeStart = prefix;
  const changeEndPrev = prev.length - suffix;
  const delta = next.length - prev.length;
  const mentions: MentionRange[] = [];
  for (const m of model.mentions) {
    if (m.end <= changeStart) mentions.push(m);
    else if (m.start >= changeEndPrev) {
      mentions.push({ ...m, start: m.start + delta, end: m.end + delta });
    }
    // Otherwise the edit touches the name: the range is dropped, its text stays.
  }
  return { text: next, mentions };
}

/** Replace `text[start, end)` (the `@query` being typed) with `@Name ` as a mention. */
export function insertMention(
  model: MentionModel,
  start: number,
  end: number,
  person: Person,
): { model: MentionModel; caret: number } {
  const label = `@${person.name}`;
  const text = `${model.text.slice(0, start)}${label} ${model.text.slice(end)}`;
  const shifted = applyEdit(model, `${model.text.slice(0, start)}${model.text.slice(end)}`);
  const delta = label.length + 1;
  const mentions = shifted.mentions.map((m) =>
    m.start >= start ? { ...m, start: m.start + delta, end: m.end + delta } : m,
  );
  mentions.push({ start, end: start + label.length, person });
  mentions.sort((a, b) => a.start - b.start);
  return { model: { text, mentions }, caret: start + delta };
}

/** The body for the API: each range becomes its token, replaced from the end backwards. */
export function toBody(model: MentionModel): string {
  let out = model.text;
  const sorted = [...model.mentions].sort((a, b) => b.start - a.start);
  for (const m of sorted) {
    out = `${out.slice(0, m.start)}@[${m.person.type}:${m.person.id}]${out.slice(m.end)}`;
  }
  return out;
}

/**
 * A stored body for editing: known mentions become `@name` ranges; a token of someone not in
 * `mentions` stays as its literal text and goes back unchanged (comments design C4).
 */
export function fromBody(body: string, mentions: readonly Person[]): MentionModel {
  let text = "";
  const ranges: MentionRange[] = [];
  for (const seg of splitBody(body, mentions)) {
    if ("text" in seg) text += seg.text;
    else {
      const label = `@${seg.mention.name}`;
      ranges.push({ start: text.length, end: text.length + label.length, person: seg.mention });
      text += label;
    }
  }
  return { text, mentions: ranges };
}

/**
 * The `@query` being typed at the caret: `@` at the start or after whitespace, then up to 30
 * characters without a line break, ending at the caret, not inside an existing mention.
 */
export function findTrigger(
  model: MentionModel,
  caret: number,
): { start: number; query: string } | null {
  const before = model.text.slice(0, caret);
  const m = /(^|\s)@([^\n@]{0,30})$/.exec(before);
  if (!m) return null;
  const start = caret - (m[2] ?? "").length - 1;
  if (model.mentions.some((r) => start >= r.start && start < r.end)) return null;
  return { start, query: m[2] ?? "" };
}
