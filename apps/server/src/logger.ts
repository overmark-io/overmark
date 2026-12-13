import { pino } from "pino";
import type { Config } from "./config";

export function createLogger(level: Config["logLevel"]) {
  return pino({ level, base: undefined });
}

export type Logger = ReturnType<typeof createLogger>;
