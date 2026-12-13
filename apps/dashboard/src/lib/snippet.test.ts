import { describe, expect, it } from "vitest";
import { buildSnippet, defaultSiteAddress, entryForOrigin, siteOrigin } from "./snippet";

// Dashboard design §5.4 snippet text and widget design §1.4: every combination of hotkey
// on/off/custom and floating button.

const O = "https://feedback.example.com";
const PK = "pk_0123456789abcdefABCD";
const t = (enabled: boolean, combo: string, floatingButton: boolean) => ({
  hotkey: { enabled, combo },
  floatingButton,
});

describe("buildSnippet", () => {
  it.each([
    [t(true, "Alt+Shift+O", false), `<script src="${O}/w.js" data-project="${PK}" async></script>`],
    [
      t(true, "Ctrl+Shift+K", false),
      `<script src="${O}/w.js" data-project="${PK}" data-hotkey="Ctrl+Shift+K" async></script>`,
    ],
    [
      t(false, "Alt+Shift+O", false),
      `<script src="${O}/w.js" data-project="${PK}" data-hotkey="off" async></script>`,
    ],
    [
      t(false, "Ctrl+K", false),
      `<script src="${O}/w.js" data-project="${PK}" data-hotkey="off" async></script>`,
    ],
    [
      t(true, "Alt+Shift+O", true),
      `<script src="${O}/w.js" data-project="${PK}" data-button async></script>`,
    ],
    [
      t(true, "Meta+1", true),
      `<script src="${O}/w.js" data-project="${PK}" data-hotkey="Meta+1" data-button async></script>`,
    ],
    [
      t(false, "Alt+Shift+O", true),
      `<script src="${O}/w.js" data-project="${PK}" data-hotkey="off" data-button async></script>`,
    ],
  ])("%o", (triggers, expected) => {
    expect(buildSnippet(O, PK, triggers)).toBe(expected);
  });
});

describe("check helpers", () => {
  it("the address the check starts with", () => {
    expect(defaultSiteAddress([])).toBe("");
    expect(defaultSiteAddress(["shop.example.com", "x.test"])).toBe("https://shop.example.com");
    expect(defaultSiteAddress(["*.example.com"])).toBe("https://example.com");
    expect(defaultSiteAddress(["http://staging.example.com:8080"])).toBe(
      "http://staging.example.com:8080",
    );
    expect(siteOrigin("127.0.0.1:3200")).toBe("http://127.0.0.1:3200");
    expect(siteOrigin("localhost")).toBe("http://localhost");
  });

  it("the entry that admits an origin", () => {
    expect(entryForOrigin("https://shop.example.com")).toBe("shop.example.com");
    expect(entryForOrigin("https://shop.example.com:443")).toBe("shop.example.com");
    expect(entryForOrigin("https://shop.example.com:8443")).toBe("https://shop.example.com:8443");
    expect(entryForOrigin("http://staging.example.com:8080")).toBe(
      "http://staging.example.com:8080",
    );
    expect(entryForOrigin("http://intranet.example")).toBe("http://intranet.example");
    expect(entryForOrigin("ftp://x.example")).toBeNull();
    expect(entryForOrigin("not a url")).toBeNull();
  });
});
