import { describe, expect, it } from "vitest";
import { actorChip, auditSentence, metaRows, targetWord } from "./audit";

// Dashboard design §5.3 audit log: sentences per action, unknown actions as raw text, actor
// chips, meta as text rows.

describe("audit sentences", () => {
  it.each([
    ["invite.create", "created an invite"],
    ["member.remove", "removed a member"],
    ["instance.access", "viewed this organization"],
    ["org.transfer", "transferred ownership"],
    ["apikey.create", "created an API key"],
    ["project_member.update", "changed a project role"],
    ["webhook.create", "added a webhook"],
    ["webhook.update", "changed a webhook"],
    ["webhook.delete", "deleted a webhook"],
    ["webhook.secret_reveal", "revealed a webhook secret"],
    ["webhook.secret_rotate", "rotated a webhook secret"],
    ["webhook.disable", "turned off a failing webhook"],
  ])("%s", (action, text) => {
    expect(auditSentence({ action, meta: {} })).toBe(text);
  });

  it("leaving is said as leaving", () => {
    expect(auditSentence({ action: "member.remove", meta: { self: true } })).toBe(
      "left the organization",
    );
    expect(auditSentence({ action: "project_member.remove", meta: { self: true } })).toBe(
      "left a project",
    );
  });

  it("unknown actions have no sentence (shown raw)", () => {
    expect(auditSentence({ action: "future.thing", meta: {} })).toBeNull();
  });

  it("chips, targets and meta rows", () => {
    expect(actorChip({ actorType: "api_key" })).toBe("API key");
    expect(actorChip({ actorType: "guest" })).toBe("Guest");
    expect(actorChip({ actorType: "system" })).toBe("System");
    expect(actorChip({ actorType: "user" })).toBeNull();
    expect(targetWord("api_key")).toBe("API key");
    expect(targetWord("webhook")).toBe("Webhook");
    expect(targetWord(null)).toBe("—");
    expect(targetWord("widget")).toBe("widget");
    expect(
      metaRows({ role: "admin", n: 3, ok: false, none: null, changed: { a: { from: 1, to: 2 } } }),
    ).toEqual([
      { key: "role", value: "admin", block: false },
      { key: "n", value: "3", block: false },
      { key: "ok", value: "false", block: false },
      { key: "none", value: "null", block: false },
      { key: "changed", value: JSON.stringify({ a: { from: 1, to: 2 } }, null, 2), block: true },
    ]);
  });
});
