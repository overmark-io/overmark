import type { ConsoleEntry } from "@overmark/shared";
import { COMMENT_LIMITS } from "@overmark/shared/limits";
import { encodeJson } from "../core/json";
import { cleanMultiLine, cleanSingleLine } from "../core/text";
import { MAX_IN, redact, SECRET_KEY } from "./redact";
import type { Entry } from "./types";

// Console entries for a new comment (screenshots design §6.3): raw calls and events from the
// ring, formatted without invoking getters, redacted, collapsed, and cut to the shared caps.

const { consoleEntries, consoleMessage, consoleSource, consoleBytes } = COMMENT_LIMITS;
const RESOURCE = /^(SCRIPT|IMG|LINK|VIDEO|AUDIO|SOURCE)$/;

type Raw = { level: "error" | "warn"; at: number; message: string; source?: string };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// Only real elements and errors of this page are read through their properties; anything else
// that looks like one is an ordinary object, read through descriptors (review R20).
const isElement = (v: object): v is Element =>
  typeof Element === "function" && v instanceof Element;

/** An own data property's value; accessors are never run. */
function own(v: object, k: string): unknown {
  const d = Object.getOwnPropertyDescriptor(v, k);
  return d && "value" in d ? d.value : undefined;
}

function elementName(el: Element): string {
  let s = el.tagName.toLowerCase();
  if (el.id) s += `#${el.id}`;
  for (const c of el.classList) s += `.${c}`;
  return clip(`<${s}>`, 80);
}

function errorText(e: { name?: unknown; message?: unknown; stack?: unknown }): string {
  const head = `${String(e.name ?? "Error")}: ${String(e.message ?? "")}`;
  const stack = typeof e.stack === "string" ? e.stack.split("\n") : [];
  // V8 starts the stack with the head; WebKit and Gecko list frames only.
  const frames = stack.filter((l) => l.trim() && !l.startsWith(head)).slice(0, 3);
  return [head, ...frames.map((l) => `  ${l.trim()}`)].join("\n");
}

/**
 * One value as text: depth 2, at most 10 keys or items, cycles marked, getters never run (except
 * the standard `name`, `message` and `stack` of a real `Error`), strings cut to `MAX_IN` before
 * anything else looks at them (review R8), values of secret-looking keys never printed (R9).
 */
export function show(v: unknown, depth = 0, seen: Set<object> = new Set()): string {
  try {
    if (typeof v === "string") {
      const cut = v.length > MAX_IN ? v.slice(0, MAX_IN) : v;
      return depth ? JSON.stringify(cut) : cut;
    }
    if (typeof v === "bigint") return `${v}n`;
    if (typeof v === "symbol") return v.toString();
    if (typeof v === "function") return `ƒ ${v.name || "anonymous"}`;
    if (v === null || typeof v !== "object") return String(v);
    if (seen.has(v)) return "[Circular]";
    // Another frame's errors carry `stack` and `message` as own data properties (Gecko, WebKit).
    const e =
      v instanceof Error
        ? v
        : typeof own(v, "stack") === "string" && "message" in v
          ? { name: own(v, "name"), message: own(v, "message"), stack: own(v, "stack") }
          : null;
    if (e) return depth ? `${String(e.name ?? "Error")}: ${String(e.message ?? "")}` : errorText(e);
    if (isElement(v)) return elementName(v);
    if (depth >= 2) return Array.isArray(v) ? "[…]" : "{…}";
    seen.add(v);
    const keys = Object.keys(v);
    const parts = keys.slice(0, 10).map((k) => {
      const d = Object.getOwnPropertyDescriptor(v, k);
      const val =
        !d || !("value" in d)
          ? "[getter]"
          : d.value != null && !Array.isArray(v) && SECRET_KEY.test(k)
            ? "[redacted]"
            : show(d.value, depth + 1, seen);
      return Array.isArray(v)
        ? val
        : `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${val}`;
    });
    if (keys.length > 10) parts.push("…");
    seen.delete(v);
    return Array.isArray(v) ? `[${parts.join(", ")}]` : `{${parts.join(", ")}}`;
  } catch {
    return "[unreadable]";
  }
}

/** `console.*` arguments joined like a browser console: `%s %d %i %f %o %O` substituted, `%c` dropped. */
export function joinArgs(args: readonly unknown[]): string {
  const rest = [...args];
  let head = "";
  if (typeof rest[0] === "string" && rest[0].includes("%")) {
    head = (rest.shift() as string).replace(/%([sdifoOc%])/g, (m, f: string) => {
      if (f === "%") return "%";
      if (!rest.length) return m;
      const a = rest.shift();
      if (f === "c") return "";
      if (f === "d" || f === "i") return String(Number.parseInt(String(a), 10));
      if (f === "f") return String(Number(a));
      return show(a, f === "s" ? 0 : 1);
    });
  }
  return [head, ...rest.map((a) => show(a))].filter((s) => s !== "").join(" ");
}

function fromEvent(e: Event, base: string, host: Element): Raw | null {
  const at = Math.round(performance.timeOrigin + e.timeStamp);
  if (e.type === "unhandledrejection") {
    const reason = (e as PromiseRejectionEvent).reason;
    return { level: "error", at, message: `Unhandled rejection: ${show(reason)}` };
  }
  const t = e.target as Element | null;
  if (t && t !== host && typeof t.tagName === "string") {
    if (!RESOURCE.test(t.tagName) || host.contains(t)) return null;
    const url =
      (t as HTMLImageElement).currentSrc ||
      (t as HTMLImageElement).src ||
      (t as HTMLLinkElement).href;
    return {
      level: "error",
      at,
      message: `Failed to load ${t.tagName.toLowerCase()}: ${url || "(no URL)"}`,
    };
  }
  const er = e as ErrorEvent;
  if (typeof er.message !== "string") return null;
  // Errors thrown by our own files are not the page's.
  if (er.filename?.startsWith(`${base}/w`)) return null;
  return {
    level: "error",
    at,
    message: er.error ? show(er.error) : er.message,
    source: er.filename ? `${er.filename}:${er.lineno}:${er.colno}` : undefined,
  };
}

export function formatLogs(entries: readonly Entry[], base: string, host: Element): ConsoleEntry[] {
  const out: (ConsoleEntry & { n: number })[] = [];
  for (const e of entries) {
    let raw: Raw | null;
    try {
      raw = Array.isArray(e)
        ? { level: e[0], at: e[1], message: joinArgs(e[2]) }
        : fromEvent(e, base, host);
    } catch {
      raw = null;
    }
    if (!raw || /^\s*Overmark:/.test(raw.message)) continue;
    const message = cleanMultiLine(redact(raw.message), consoleMessage);
    if (!message) continue;
    const source = raw.source ? cleanSingleLine(redact(raw.source), consoleSource) : null;
    const last = out.at(-1);
    if (
      last &&
      last.level === raw.level &&
      last.message === message &&
      last.source === (source ?? undefined)
    ) {
      last.n++;
      continue;
    }
    const entry: ConsoleEntry & { n: number } = {
      level: raw.level,
      message,
      at: new Date(raw.at).toISOString(),
      n: 1,
    };
    if (source) entry.source = source;
    out.push(entry);
  }
  const logs: ConsoleEntry[] = out.slice(-consoleEntries).map(({ n, ...entry }) => {
    if (n < 2) return entry;
    const tail = ` (×${n})`;
    return {
      ...entry,
      message: `${cleanMultiLine(entry.message, consoleMessage - tail.length)}${tail}`,
    };
  });
  const bytes = () => new TextEncoder().encode(encodeJson(logs)).length;
  while (logs.length && bytes() > consoleBytes) logs.shift();
  return logs;
}
