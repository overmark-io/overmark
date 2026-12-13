import { describe, expect, it } from "vitest";
import {
  MAX_NOTIFICATION_PROJECTS,
  NOTIFICATION_EVENTS,
  notificationSettingsBody,
} from "./notifications";

describe("notificationSettingsBody", () => {
  it("takes a partial change", () => {
    expect(notificationSettingsBody.parse({})).toEqual({});
    expect(
      notificationSettingsBody.parse({
        all: false,
        events: { reply: false },
        projects: [{ projectId: "p_1", newComments: null }],
      }),
    ).toEqual({
      all: false,
      events: { reply: false },
      projects: [{ projectId: "p_1", newComments: null }],
    });
  });

  it("is strict at every level", () => {
    expect(notificationSettingsBody.safeParse({ extra: 1 }).success).toBe(false);
    expect(notificationSettingsBody.safeParse({ events: { all: true } }).success).toBe(false);
    expect(
      notificationSettingsBody.safeParse({
        projects: [{ projectId: "p", newComments: true, x: 1 }],
      }).success,
    ).toBe(false);
    expect(notificationSettingsBody.safeParse({ all: "yes" }).success).toBe(false);
    expect(
      notificationSettingsBody.safeParse({ projects: [{ projectId: "a b", newComments: true }] })
        .success,
    ).toBe(false);
  });

  it(`refuses more than ${MAX_NOTIFICATION_PROJECTS} projects`, () => {
    const projects = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ projectId: `p${i}`, newComments: true }));
    expect(notificationSettingsBody.safeParse({ projects: projects(200) }).success).toBe(true);
    expect(notificationSettingsBody.safeParse({ projects: projects(201) }).success).toBe(false);
  });

  it("knows the five events", () => {
    expect(NOTIFICATION_EVENTS).toEqual([
      "new_comment",
      "reply",
      "mention",
      "assigned",
      "resolved",
    ]);
  });
});
