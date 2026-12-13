// @vitest-environment jsdom
import type { NotificationSettings } from "@overmark/shared/notifications";
import type { BrandingResponse } from "@overmark/shared/types";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyBody } from "./account/NotificationsScreen";
import { logoFileProblem, logoSrc } from "./org/LogoField";
import { ALL_ORG, INSTANCE, meFixture, projectCan, renderAt } from "./test/app";
import { type FakeServer, fakeServer, installDomPolyfills } from "./test/server";

// Notifications design §3.3, §6.3, §7 (part B): the notification settings save each switch at
// once and roll back on failure; the logo field checks files before sending; the preview frame
// is sandboxed and follows template, branding and format.

beforeAll(installDomPolyfills);

let server: FakeServer;
beforeEach(() => {
  server = fakeServer();
  server.on("GET", "/api/v1/instance", () => ({ body: INSTANCE }));
  server.on("GET", "/api/v1/inbox/counts", () => ({
    body: { mine: 0, following: 0, mentions: 0, total: 0 },
  }));
  server.on("GET", "/api/v1/projects", () => ({ body: { projects: [] } }));
  server.on("GET", "/api/health", () => ({
    body: { status: "ok", version: "0", db: "ok", migrations: "ok", storage: "ok" },
  }));
});
afterEach(() => {
  cleanup();
  server.restore();
  localStorage.clear();
});

const SETTINGS: NotificationSettings = {
  emailEnabled: true,
  email: "pat@x.test",
  all: true,
  events: { new_comment: true, reply: true, mention: true, assigned: true, resolved: true },
  projects: [
    { id: "p1", name: "Shop", organizationName: "Acme", newComments: true, inherited: true },
    { id: "p2", name: "Lab", organizationName: "Acme", newComments: false, inherited: false },
  ],
};

describe("applyBody (the optimistic state)", () => {
  it("events, master and projects; null inherits the global new-comment value", () => {
    const next = applyBody(SETTINGS, {
      all: false,
      events: { new_comment: false },
      projects: [{ projectId: "p2", newComments: null }],
    });
    expect(next.all).toBe(false);
    expect(next.events.new_comment).toBe(false);
    // p1 inherited: follows the new global value; p2 back to inherited.
    expect(next.projects).toEqual([
      { id: "p1", name: "Shop", organizationName: "Acme", newComments: false, inherited: true },
      { id: "p2", name: "Lab", organizationName: "Acme", newComments: false, inherited: true },
    ]);
    const custom = applyBody(SETTINGS, { projects: [{ projectId: "p1", newComments: false }] });
    expect(custom.projects[0]).toMatchObject({ newComments: false, inherited: false });
    // A project with its own value keeps it when the global switch changes.
    expect(applyBody(SETTINGS, { events: { new_comment: true } }).projects[1]).toMatchObject({
      newComments: false,
      inherited: false,
    });
  });
});

describe("/account/notifications", () => {
  beforeEach(() => {
    server.on("GET", "/api/v1/me", () => ({ body: meFixture() }));
  });

  it("is the fourth account tab; switches save at once; Use default sends null", async () => {
    let stored = structuredClone(SETTINGS);
    server.on("GET", "/api/v1/me/notifications", () => ({ body: stored }));
    server.on("PUT", "/api/v1/me/notifications", ({ body }) => {
      stored = applyBody(stored, body as never);
      return { body: stored };
    });
    renderAt("/account/notifications");
    const tabs = await screen.findByRole("navigation", { name: "Account" });
    expect(
      within(tabs)
        .getAllByRole("link")
        .map((l) => l.textContent),
    ).toEqual(["Profile", "Sessions", "Notifications"]);
    expect(
      within(tabs).getByRole("link", { name: "Notifications" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(await screen.findByText("pat@x.test")).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole("switch", { name: "Mentions" }));
    await waitFor(() =>
      expect(server.calls.filter((c) => c.method === "PUT").map((c) => c.body)).toEqual([
        { events: { mention: false } },
      ]),
    );
    expect(screen.getByRole("switch", { name: "Mentions" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    await user.click(screen.getByRole("button", { name: "Choose projects (2)" }));
    expect(screen.getByText("Custom")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Use default for Lab" }));
    await waitFor(() =>
      expect(server.calls.filter((c) => c.method === "PUT").at(-1)?.body).toEqual({
        projects: [{ projectId: "p2", newComments: null }],
      }),
    );
    await waitFor(() => expect(screen.queryByText("Custom")).toBeNull());
    // Master off greys the rest; their values stay.
    await user.click(screen.getByRole("switch", { name: "Email notifications" }));
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: "Replies in threads you follow" })).toHaveProperty(
        "disabled",
        true,
      ),
    );
    expect(
      screen
        .getByRole("switch", { name: "Replies in threads you follow" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("a failed save rolls back and says so", async () => {
    server.on("GET", "/api/v1/me/notifications", () => ({ body: SETTINGS }));
    server.on("PUT", "/api/v1/me/notifications", () => ({
      status: 500,
      body: { error: { code: "internal", message: "" } },
    }));
    renderAt("/account/notifications");
    const toggle = await screen.findByRole("switch", { name: "Assigned to you" });
    await userEvent.setup().click(toggle);
    expect(await screen.findByText(/^Couldn’t save\./)).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.getByRole("switch", { name: "Assigned to you" }).getAttribute("aria-checked"),
      ).toBe("true"),
    );
  });

  it("email off: a note and every switch disabled; no staff, no new-comment switch", async () => {
    server.on("GET", "/api/v1/me/notifications", () => ({
      body: { ...SETTINGS, emailEnabled: false, projects: [] },
    }));
    renderAt("/account/notifications");
    expect(
      await screen.findByText(/doesn’t send email, so there are no notifications/),
    ).toBeTruthy();
    for (const s of screen.getAllByRole("switch")) expect(s).toHaveProperty("disabled", true);
    expect(screen.queryByRole("switch", { name: "New comments on your projects" })).toBeNull();
  });
});

describe("logo field helpers", () => {
  it("only same-origin logo paths reach an <img>", () => {
    expect(logoSrc("https://feedback.example.com/api/v1/logos/abc_DEF-1")).toBe(
      "/api/v1/logos/abc_DEF-1",
    );
    expect(logoSrc(null)).toBeNull();
    expect(logoSrc("https://evil.test/x.png")).toBeNull();
    expect(logoSrc("/api/v1/logos/../me")).toBeNull();
    expect(logoSrc("javascript:alert(1)")).toBeNull();
  });

  it("type and size are checked before sending", () => {
    expect(logoFileProblem({ type: "image/png", size: 262_144 })).toBeNull();
    expect(logoFileProblem({ type: "image/webp", size: 10 })).toBeNull();
    expect(logoFileProblem({ type: "image/png", size: 262_145 })).toMatch(/at most 256 KB/);
    expect(logoFileProblem({ type: "image/svg+xml", size: 100 })).toMatch(/SVG isn’t supported/);
    expect(logoFileProblem({ type: "image/gif", size: 100 })).toMatch(/PNG, JPEG or WebP/);
    expect(logoFileProblem({ type: "image/png", size: 0 })).toMatch(/empty/);
  });
});

const BRANDING: BrandingResponse = {
  branding: { brandName: null, color: null, logoUrl: null, logo: null },
  resolved: { brandName: "Acme", color: "#2563EB", logoUrl: null },
};

const orgMe = () =>
  meFixture({
    organizations: [{ id: "o1", name: "Acme", slug: "acme", role: "owner", can: ALL_ORG }],
  });

describe("branding: logo", () => {
  it("refuses an SVG before sending; uploads a PNG as raw bytes and shows its facts", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: orgMe() }));
    server.on("GET", "/api/v1/organizations/o1/branding", () => ({ body: BRANDING }));
    let sent: { type: string | null } | null = null;
    server.on("PUT", "/api/v1/organizations/o1/branding/logo", ({ headers }) => {
      sent = { type: headers.get("content-type") };
      return {
        body: {
          branding: {
            ...BRANDING.branding,
            logoUrl: "http://localhost:3000/api/v1/logos/L1",
            logo: { width: 400, height: 80, size: 24_576, contentType: "image/png" },
          },
          resolved: { ...BRANDING.resolved, logoUrl: "http://localhost:3000/api/v1/logos/L1" },
        },
      };
    });
    const { container } = renderAt("/o/o1/settings/branding");
    await screen.findByRole("button", { name: "Upload logo" });
    const input = container.querySelector<HTMLInputElement>("input[type=file]");
    if (!input) throw new Error("no file input");
    expect(input.accept).toBe("image/png,image/jpeg,image/webp");
    fireEvent.change(input, {
      target: { files: [new File(["<svg/>"], "x.svg", { type: "image/svg+xml" })] },
    });
    expect(
      await screen.findByText("Use a PNG, JPEG or WebP image. SVG isn’t supported."),
    ).toBeTruthy();
    expect(server.calls.some((c) => c.method === "PUT")).toBe(false);
    fireEvent.change(input, {
      target: { files: [new File([new Uint8Array(10)], "l.png", { type: "image/png" })] },
    });
    expect(await screen.findByText("PNG · 400 × 80 · 24 KB")).toBeTruthy();
    expect(sent).toEqual({ type: "image/png" });
    expect(screen.getByRole("button", { name: "Replace" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Current logo" }).getAttribute("src")).toBe(
      "/api/v1/logos/L1",
    );
    // The sample email shows the logo with the brand name (here the default) as its text.
    expect(screen.getByRole("img", { name: "Overmark" }).getAttribute("src")).toBe(
      "/api/v1/logos/L1",
    );
    expect(screen.getByRole("link", { name: "Preview emails" }).getAttribute("href")).toBe(
      "/o/o1/settings/branding/preview",
    );
  });

  it("storage off: the note and no upload button", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: orgMe() }));
    server.on("GET", "/api/v1/organizations/o1/branding", () => ({ body: BRANDING }));
    server.on("GET", "/api/health", () => ({
      body: { status: "ok", version: "0", db: "ok", migrations: "ok", storage: "off" },
    }));
    renderAt("/o/o1/settings/branding");
    expect(await screen.findByText(/so logos can’t be uploaded/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Upload logo" })).toBeNull();
  });

  it("a project overrides the brand name too; empty sends null", async () => {
    server.on("GET", "/api/v1/me", () => ({
      body: meFixture({
        projects: [
          { id: "p1", organizationId: "o1", organizationName: "Acme", name: "Shop", role: "admin" },
        ],
        organizations: [{ id: "o1", name: "Acme", slug: "acme", role: "owner", can: ALL_ORG }],
      }),
    }));
    server.on("GET", "/api/v1/projects/p1", () => ({
      body: {
        project: {
          id: "p1",
          organizationId: "o1",
          name: "Shop",
          publicKey: "pk_0123456789abcdefABCD",
          allowedDomains: [],
          settings: {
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
          },
          createdAt: "2026-11-18T00:00:00.000Z",
          updatedAt: "2026-11-18T00:00:00.000Z",
        },
        role: "owner",
        via: "organization",
        can: projectCan({ settings: true, branding: true }),
      },
    }));
    server.on("GET", "/api/v1/projects/p1/branding", () => ({
      body: {
        branding: { brandName: "Shop Co", color: null, logoUrl: null, logo: null },
        resolved: { brandName: "Shop Co", color: "#2563EB", logoUrl: null },
      },
    }));
    server.on("PUT", "/api/v1/projects/p1/branding", ({ body }) => ({
      body: {
        branding: {
          brandName: (body as { brandName: string | null }).brandName,
          color: null,
          logoUrl: null,
          logo: null,
        },
        resolved: { brandName: "Acme", color: "#2563EB", logoUrl: null },
      },
    }));
    renderAt("/p/p1/settings");
    const name = await screen.findByLabelText("Brand name");
    expect((name as HTMLInputElement).value).toBe("Shop Co");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Use organization’s" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(server.calls.find((c) => c.method === "PUT")?.body).toEqual({
        brandName: null,
        color: null,
      }),
    );
  });
});

describe("email preview", () => {
  const LIST = {
    templates: [
      {
        id: "notification-reply",
        label: "Reply",
        subject: "Ada replied on /pricing",
        fromName: "Acme",
      },
      {
        id: "verify-email",
        label: "Confirm email",
        subject: "Confirm your email",
        fromName: "Overmark",
      },
    ],
  };

  it("a sandboxed frame that follows template, branding and format", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: orgMe() }));
    server.on("GET", "/api/v1/projects", () => ({
      body: { projects: [{ id: "p1", name: "Shop", organizationId: "o1" }] },
    }));
    server.on("GET", "/api/v1/organizations/o1/email-previews", () => ({ body: LIST }));
    const { container, router } = renderAt("/o/o1/settings/branding/preview");
    await screen.findByText("Ada replied on /pricing", { selector: "dd" });
    const frame = () => container.querySelector("iframe");
    expect(frame()?.getAttribute("sandbox")).toBe("");
    expect(frame()?.getAttribute("title")).toBe("Email preview");
    expect(frame()?.getAttribute("src")).toBe(
      "/api/v1/organizations/o1/email-previews/notification-reply.html",
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "Confirm email" }));
    await waitFor(() =>
      expect(frame()?.getAttribute("src")).toBe(
        "/api/v1/organizations/o1/email-previews/verify-email.html",
      ),
    );
    await user.click(screen.getByRole("tab", { name: "Text" }));
    await waitFor(() => expect(frame()?.getAttribute("src")).toMatch(/verify-email\.txt$/));
    await user.selectOptions(screen.getByLabelText("Branding"), "p1");
    await waitFor(() =>
      expect(frame()?.getAttribute("src")).toBe(
        "/api/v1/organizations/o1/email-previews/verify-email.txt?projectId=p1",
      ),
    );
    expect(router.state.location.search).toEqual({
      template: "verify-email",
      format: "text",
      project: "p1",
    });
    expect(
      server.calls.some(
        (c) => c.path === "/api/v1/organizations/o1/email-previews" && c.method === "GET",
      ),
    ).toBe(true);
  });

  it("NoAccess without org.branding; nothing is asked", async () => {
    server.on("GET", "/api/v1/me", () => ({
      body: meFixture({
        organizations: [
          {
            id: "o1",
            name: "Acme",
            slug: "acme",
            role: "admin",
            can: { ...ALL_ORG, branding: false },
          },
        ],
      }),
    }));
    renderAt("/o/o1/settings/branding/preview");
    expect(await screen.findByText("You don’t have access to this.")).toBeTruthy();
    expect(server.calls.some((c) => c.path.includes("email-previews"))).toBe(false);
  });
});
