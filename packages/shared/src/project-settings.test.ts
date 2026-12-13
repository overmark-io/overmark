import { describe, expect, it } from "vitest";
import { isValidDomainPattern, originAllowed } from "./domains";
import {
  mergeProjectSettings,
  parseProjectSettings,
  projectSettingsPatchSchema,
  resolveReporterVisibility,
} from "./project-settings";

describe("project settings", () => {
  it("fills every default from an empty object", () => {
    expect(parseProjectSettings({})).toEqual({
      triggers: {
        hotkey: { enabled: true, combo: "Alt+Shift+O" },
        inviteLink: true,
        storedSession: true,
        element: true,
        floatingButton: false,
        jsApi: true,
      },
      access: { whoCanComment: "invited", captcha: false },
      reporterVisibility: null,
      capture: { screenshots: true, console: true, maskInputs: true },
    });
  });

  it("resolves reporterVisibility null by whoCanComment, explicit values win", () => {
    const s = (patch: object) => parseProjectSettings(patch);
    expect(resolveReporterVisibility(s({}))).toBe("all");
    expect(resolveReporterVisibility(s({ access: { whoCanComment: "anyone" } }))).toBe("own");
    expect(resolveReporterVisibility(s({ reporterVisibility: "own" }))).toBe("own");
    expect(
      resolveReporterVisibility(
        s({ access: { whoCanComment: "anyone" }, reporterVisibility: "all" }),
      ),
    ).toBe("all");
  });

  it("PATCH merges deeply over the stored value", () => {
    const stored = { triggers: { hotkey: { combo: "Ctrl+K" } }, access: { captcha: true } };
    const merged = mergeProjectSettings(stored, { triggers: { hotkey: { enabled: false } } });
    expect(merged.success && merged.data.triggers.hotkey).toEqual({
      enabled: false,
      combo: "Ctrl+K",
    });
    expect(merged.success && merged.data.access.captcha).toBe(true);
    const nulling = mergeProjectSettings(
      { reporterVisibility: "own" },
      { reporterVisibility: null },
    );
    expect(nulling.success && nulling.data.reporterVisibility).toBeNull();
  });

  it("refuses an invalid hotkey and unknown fields", () => {
    for (const combo of ["K", "Ctrl+k", "Ctrl+Alt+Shift+Meta+K", "Hyper+K", "Ctrl+KK"]) {
      expect(mergeProjectSettings({}, { triggers: { hotkey: { combo } } }).success, combo).toBe(
        false,
      );
    }
    expect(
      mergeProjectSettings({}, { triggers: { hotkey: { combo: "Meta+Shift+1" } } }).success,
    ).toBe(true);
    expect(projectSettingsPatchSchema.safeParse({ admin: true }).success).toBe(false);
    expect(projectSettingsPatchSchema.safeParse({ triggers: { bogus: 1 } }).success).toBe(false);
  });

  it("falls back to defaults for an unreadable stored value", () => {
    expect(parseProjectSettings({ triggers: { hotkey: { combo: 5 } } }).triggers.hotkey.combo).toBe(
      "Alt+Shift+O",
    );
    expect(parseProjectSettings(null).access.whoCanComment).toBe("invited");
  });
});

describe("allowed domains", () => {
  it("accepts hosts, wildcards and ports", () => {
    for (const ok of [
      "example.com",
      "*.example.com",
      "localhost",
      "localhost:8080",
      "a-b.c.d",
      "shop.example.com:443",
    ]) {
      expect(isValidDomainPattern(ok), ok).toBe(true);
    }
  });

  it("refuses other schemes, paths, bare wildcards, upper case and bad ports", () => {
    for (const bad of [
      "ftp://example.com",
      "https://example.com/",
      "example.com/",
      "*",
      "*.",
      "Example.com",
      "ex ample.com",
      "*.*.example.com",
      "a.*.com",
      "example.com:99999",
      "example.com:0",
      "",
    ]) {
      expect(isValidDomainPattern(bad), bad).toBe(false);
    }
  });

  it("originAllowed: apex, wildcard, port, empty list", () => {
    const list = ["example.com", "*.shop.test", "localhost:8080"];
    expect(originAllowed(list, "https://example.com")).toBe(true);
    // Review L8: without a scheme an entry is https on its port (default 443) only.
    expect(originAllowed(list, "http://example.com")).toBe(false);
    expect(originAllowed(list, "http://example.com:3000")).toBe(false);
    expect(originAllowed(list, "https://example.com:444")).toBe(false);
    expect(originAllowed(list, "https://www.example.com")).toBe(false);
    expect(originAllowed(list, "https://a.shop.test")).toBe(true);
    expect(originAllowed(list, "https://a.b.shop.test")).toBe(true);
    expect(originAllowed(list, "https://shop.test")).toBe(false); // wildcard excludes the apex
    expect(originAllowed(list, "https://evilshop.test")).toBe(false);
    expect(originAllowed(list, "http://localhost:8080")).toBe(true);
    expect(originAllowed(list, "http://localhost:8081")).toBe(false);
    expect(originAllowed(list, "http://localhost")).toBe(false);
    expect(originAllowed(["example.com:443"], "https://example.com")).toBe(true);
    expect(originAllowed([], "https://example.com")).toBe(false);
    expect(originAllowed(list, "null")).toBe(false);
    expect(originAllowed(list, "https://example.com/path")).toBe(false);
    expect(originAllowed(list, "ftp://example.com")).toBe(false);
  });

  it("originAllowed: scheme and port (review L8)", () => {
    // No scheme: https on the default port, or on the stated port.
    expect(originAllowed(["shop.example.com"], "https://shop.example.com")).toBe(true);
    expect(originAllowed(["shop.example.com"], "https://shop.example.com:443")).toBe(true);
    expect(originAllowed(["shop.example.com"], "http://shop.example.com")).toBe(false);
    expect(originAllowed(["shop.example.com"], "https://shop.example.com:444")).toBe(false);
    expect(originAllowed(["shop.example.com:8443"], "https://shop.example.com:8443")).toBe(true);
    expect(originAllowed(["shop.example.com:8443"], "http://shop.example.com:8443")).toBe(false);
    expect(originAllowed(["*.example.com"], "http://a.example.com")).toBe(false);
    // Loopback without a scheme: http and https, any port unless one is stated.
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(originAllowed([host], `http://${host}:5173`), host).toBe(true);
      expect(originAllowed([host], `http://${host}`), host).toBe(true);
      expect(originAllowed([host], `https://${host}:8443`), host).toBe(true);
      expect(originAllowed([`${host}:3000`], `http://${host}:3000`), host).toBe(true);
      expect(originAllowed([`${host}:3000`], `http://${host}:3001`), host).toBe(false);
    }
    expect(originAllowed(["localhost"], "http://localhost.evil.test")).toBe(false);
    // An explicit scheme (and port) allows exactly that origin.
    const staging = ["http://staging.example.com:8080"];
    expect(originAllowed(staging, "http://staging.example.com:8080")).toBe(true);
    expect(originAllowed(staging, "https://staging.example.com:8080")).toBe(false);
    expect(originAllowed(staging, "http://staging.example.com")).toBe(false);
    expect(originAllowed(["http://intranet.test"], "http://intranet.test")).toBe(true);
    expect(originAllowed(["http://intranet.test"], "http://intranet.test:80")).toBe(true);
    expect(originAllowed(["http://intranet.test"], "http://intranet.test:8080")).toBe(false);
    expect(originAllowed(["http://intranet.test"], "https://intranet.test")).toBe(false);
    expect(originAllowed(["https://a.test:444"], "https://a.test:444")).toBe(true);
    expect(originAllowed(["http://*.dev.test"], "http://x.dev.test")).toBe(true);
    // Entries with a scheme are valid; paths, other schemes and credentials are not.
    for (const ok of [
      "http://staging.example.com:8080",
      "https://a.test",
      "[::1]:3000",
      "http://*.dev.test",
    ]) {
      expect(isValidDomainPattern(ok), ok).toBe(true);
    }
    for (const bad of [
      "ftp://a.test",
      "http://a.test/",
      "http://u@a.test",
      "https://",
      "http://a.test:0",
    ]) {
      expect(isValidDomainPattern(bad), bad).toBe(false);
    }
  });
});

describe("capture settings (screenshots design §3.1)", () => {
  it("default on, merge by PATCH, refuse unknown keys", () => {
    expect(parseProjectSettings({}).capture).toEqual({
      screenshots: true,
      console: true,
      maskInputs: true,
    });
    const merged = mergeProjectSettings(
      { capture: { console: false } },
      { capture: { maskInputs: false } },
    );
    expect(merged.success && merged.data.capture).toEqual({
      screenshots: true,
      console: false,
      maskInputs: false,
    });
    expect(projectSettingsPatchSchema.safeParse({ capture: { screenshots: false } }).success).toBe(
      true,
    );
    expect(projectSettingsPatchSchema.safeParse({ capture: { video: true } }).success).toBe(false);
    expect(projectSettingsPatchSchema.safeParse({ capture: { console: "yes" } }).success).toBe(
      false,
    );
  });
});
