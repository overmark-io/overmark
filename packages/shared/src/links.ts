// Links inside comment text (widget design §9, dashboard design §8), shared by the widget and the
// dashboard. Zod-free (export `./links`): only http(s) URLs without credentials become
// links; everything else stays plain text. The caller renders `href` with the `href` property.

export type TextPart = { text: string } | { text: string; href: string };

const CANDIDATE = /https?:\/\/[^\s<>"']+/g;
const TRAILING = /[.,;:!?)\]}]+$/;

export function safeHref(candidate: string): string | null {
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function splitLinks(text: string): TextPart[] {
  const out: TextPart[] = [];
  const push = (t: string) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && !("href" in last)) last.text += t;
    else out.push({ text: t });
  };
  let at = 0;
  for (const m of text.matchAll(CANDIDATE)) {
    const start = m.index ?? 0;
    const raw = m[0];
    const candidate = raw.replace(TRAILING, "");
    push(text.slice(at, start));
    const href = safeHref(candidate);
    if (href) out.push({ text: candidate, href });
    else push(candidate);
    at = start + candidate.length;
  }
  push(text.slice(at));
  return out;
}
