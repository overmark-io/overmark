import { useCallback, useEffect, useState } from "react";

// One copy state machine for CopyField, CodeBlock and CodeValue (code review: `useCopied()`):
// "copied" for 1.5 s after a successful write, "failed" when the clipboard refuses, so the
// caller can say "Couldn't copy" instead of failing silently.

export type CopyState = "idle" | "copied" | "failed";

export function useCopied(value: string) {
  const [state, setState] = useState<CopyState>("idle");
  useEffect(() => {
    if (state === "idle") return;
    const t = setTimeout(() => setState("idle"), 1500);
    return () => clearTimeout(t);
  }, [state]);
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
      return true;
    } catch {
      setState("failed");
      return false;
    }
  }, [value]);
  return { state, copy };
}

/** The polite announcement for a copy state. */
export const copyMessage = (state: CopyState) =>
  state === "copied"
    ? "Copied"
    : state === "failed"
      ? "Couldn’t copy. Select the text and copy it."
      : "";
