import { useCallback, useEffect, useState } from "react";
import { isFailure } from "../api/client";

// After a 429 the button stays disabled and the message counts down (dashboard design §2.8).

export function useCooldown(): {
  seconds: number;
  /** Starts a cooldown when `error` is a 429; returns true when it did. */
  start: (error: unknown) => boolean;
} {
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until <= Date.now()) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [until]);
  const start = useCallback((error: unknown) => {
    if (!isFailure(error) || error.status !== 429) return false;
    const seconds = Math.min(Math.max(error.retryAfter ?? 30, 1), 3600);
    setUntil(Date.now() + seconds * 1000);
    setNow(Date.now());
    return true;
  }, []);
  return { seconds: Math.max(0, Math.ceil((until - now) / 1000)), start };
}

export const cooldownText = (seconds: number) => `Too many requests. Try again in ${seconds} s.`;
