import type { Storage } from "./types";
import { StorageOffError } from "./types";

// STORAGE_DRIVER=off (screenshots design §1.2): no files at all; screenshots are refused.

export function createOffStorage(): Storage {
  const off = async (): Promise<never> => {
    throw new StorageOffError();
  };
  const state = {
    driver: "off" as const,
    state: "off" as const,
    location: null,
    checkedAt: null,
    error: null,
  };
  return {
    driver: "off",
    put: off,
    get: off,
    delete: off,
    check: async () => state,
    state: () => state,
  };
}
