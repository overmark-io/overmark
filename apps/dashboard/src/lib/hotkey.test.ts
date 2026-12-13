import { describe, expect, it } from "vitest";
import { checkDomain, domainEntryFrom } from "./domains";
import { comboFromEvent, displayCombo } from "./hotkey";

// Dashboard design §5.4: the hotkey recorder and the allowed-domains editor's input rules.

const ev = (
  code: string,
  mods: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>> = {},
) => ({
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

describe("comboFromEvent", () => {
  it("modifiers + a letter or digit", () => {
    expect(comboFromEvent(ev("KeyO", { altKey: true, shiftKey: true }))).toEqual({
      ok: true,
      combo: "Alt+Shift+O",
    });
    expect(comboFromEvent(ev("Digit1", { metaKey: true }))).toEqual({ ok: true, combo: "Meta+1" });
    expect(comboFromEvent(ev("KeyK", { ctrlKey: true, altKey: true, shiftKey: true }))).toEqual({
      ok: true,
      combo: "Ctrl+Alt+Shift+K",
    });
  });
  it("refuses a plain letter, other keys and four modifiers; waits on a modifier alone", () => {
    expect(comboFromEvent(ev("KeyA"))).toEqual({ ok: false, reason: "modifier" });
    expect(comboFromEvent(ev("F5", { altKey: true }))).toEqual({ ok: false, reason: "key" });
    expect(
      comboFromEvent(ev("KeyA", { ctrlKey: true, altKey: true, shiftKey: true, metaKey: true })),
    ).toEqual({ ok: false, reason: "key" });
    expect(comboFromEvent(ev("ShiftLeft", { shiftKey: true }))).toEqual({
      ok: false,
      reason: "pending",
    });
  });
  it("shows ⌘ on Apple devices", () => {
    expect(displayCombo("Meta+Shift+K", true)).toBe("⌘+Shift+K");
    expect(displayCombo("Meta+Shift+K", false)).toBe("Meta+Shift+K");
  });
});

describe("allowed-domain input", () => {
  it.each([
    ["shop.example.com", "shop.example.com"],
    ["  Shop.Example.com ", "shop.example.com"],
    ["https://shop.example.com/pricing?x=1", "shop.example.com"],
    ["https://shop.example.com:443", "shop.example.com"],
    ["https://shop.example.com:8443/", "shop.example.com:8443"],
    ["http://staging.example.com:8080/x", "http://staging.example.com:8080"],
    ["*.example.com", "*.example.com"],
    ["", null],
  ])("%s → %s", (input, entry) => {
    expect(domainEntryFrom(input)).toBe(entry);
  });
  it("checks with the server's rule, refuses duplicates and the 51st", () => {
    expect(checkDomain("not a host!", [])).toMatchObject({ ok: false });
    expect(checkDomain("a.example", ["a.example"])).toEqual({
      ok: false,
      message: "That domain is already in the list.",
    });
    const fifty = Array.from({ length: 50 }, (_, i) => `s${i}.example`);
    expect(checkDomain("x.example", fifty)).toMatchObject({ ok: false });
    expect(checkDomain("x.example", [])).toEqual({ ok: true, entry: "x.example" });
  });
});
