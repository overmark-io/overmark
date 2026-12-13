import { describe, expect, it } from "vitest";
import { keyStore, readJson } from "./storage";

// Widget design §11.2: memory fallback when storage throws.

function fakeStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}

describe("keyStore", () => {
  it("prefixes keys with the project", () => {
    const area = fakeStorage();
    const s = keyStore(() => area, "pk_x");
    s.set("s", "1");
    expect(area.getItem("overmark:pk_x:s")).toBe("1");
    expect(s.get("s")).toBe("1");
    s.remove("s");
    expect(area.getItem("overmark:pk_x:s")).toBeNull();
    expect(s.persistent).toBe(true);
  });

  it("falls back to memory when the area cannot be reached or throws", () => {
    for (const area of [
      () => {
        throw new DOMException("denied", "SecurityError");
      },
      () => ({
        ...fakeStorage(),
        setItem: () => {
          throw new DOMException("full", "QuotaExceededError");
        },
      }),
      () => null,
    ]) {
      const s = keyStore(area as () => Storage, "pk_x");
      expect(s.persistent).toBe(false);
      s.set("s", "v");
      expect(s.get("s")).toBe("v");
      s.remove("s");
      expect(s.get("s")).toBeNull();
    }
  });

  it("readJson: null for missing or broken values", () => {
    const s = keyStore(() => fakeStorage(), "pk_x");
    expect(readJson(s, "p")).toBeNull();
    s.set("p", "{bad");
    expect(readJson(s, "p")).toBeNull();
    s.set("p", '{"pins":0}');
    expect(readJson(s, "p")).toEqual({ pins: 0 });
  });
});
