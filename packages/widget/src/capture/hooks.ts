import type { LoaderContext } from "../loader/context";
import type { Entry } from "./types";

// Console capture in the main bundle (screenshots design §6.1, §6.2): raw entries in a ring of
// 100, formatted and redacted only when a comment is sent, by the capture chunk. The loader's
// early `error` and `unhandledrejection` events come first, in order.

export const ring: Entry[] = [];

const keep = (e: Entry) => ring.push(e) > 100 && ring.shift();

export function installHooks(win: Window & typeof globalThis, ctx: LoaderContext): void {
  for (const e of ctx.e?.splice(0) ?? []) keep(e);
  try {
    for (const level of ["error", "warn"] as const) {
      const original = win.console[level];
      win.console[level] = function (this: unknown, ...args: unknown[]) {
        keep([level, Date.now(), args]);
        return original.apply(this, args);
      };
    }
  } catch {}
  win.addEventListener("error", keep, true);
  win.addEventListener("unhandledrejection", keep);
}
