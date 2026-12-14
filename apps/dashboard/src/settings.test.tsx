// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ALL_ORG, INSTANCE, meFixture, NO_ORG, projectCan, renderAt } from "./test/app";
import { type FakeServer, fakeServer, installDomPolyfills } from "./test/server";

// Part B screens (dashboard design §5.3–§5.5): what shows follows capabilities and per-row
// `manageable` only; secrets are shown once and never reach the query cache.

beforeAll(installDomPolyfills);

let server: FakeServer;
beforeEach(() => {
  server = fakeServer();
  server.on("GET", "/api/v1/instance", () => ({ body: INSTANCE }));
  server.on("GET", "/api/v1/inbox/counts", () => ({
    body: { mine: 0, following: 0, mentions: 0, total: 0 },
  }));
  server.on("GET", "/api/v1/projects", () => ({ body: { projects: [] } }));
});
afterEach(() => {
  cleanup();
  server.restore();
  localStorage.clear();
});

const PROJECT = {
  id: "p1",
  organizationId: "o1",
  name: "Shop",
  publicKey: "pk_0123456789abcdefABCD",
  allowedDomains: ["shop.example.com"],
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
};

const memberProject = (role: "admin" | "moderator") =>
  meFixture({
    projects: [{ id: "p1", organizationId: "o1", organizationName: "Acme", name: "Shop", role }],
  });

function projectAs(can: ReturnType<typeof projectCan>, role = "project_admin") {
  server.on("GET", "/api/v1/projects/p1", () => ({
    body: { project: PROJECT, role, via: "project", can },
  }));
}

const member = (userId: string, name: string, role: string, manageable: boolean) => ({
  userId,
  name,
  email: `${userId}@x.test`,
  role,
  createdAt: "2026-11-18T00:00:00.000Z",
  manageable,
});

describe("project People", () => {
  it("role selects only on manageable rows, offering only grantRoles; guests named as guests", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: memberProject("admin") }));
    projectAs(
      projectCan({ settings: true, share: true, grantRoles: ["admin", "moderator", "reporter"] }),
    );
    server.on("GET", "/api/v1/projects/p1/members", () => ({
      body: {
        members: [
          member("u1", "Pat Person", "admin", false),
          member("u2", "Mo", "moderator", true),
          member("u3", "Root's peer", "admin", false),
        ],
        guests: [
          {
            id: "g1",
            name: "Admin ✔",
            createdAt: PROJECT.createdAt,
            lastSeenAt: PROJECT.createdAt,
          },
        ],
      },
    }));
    server.on("GET", "/api/v1/projects/p1/invites", () => ({ body: { invites: [] } }));
    renderAt("/p/p1/people");
    const select = await screen.findByRole("combobox", { name: "Role of Mo" });
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Project admin", "Moderator", "Reporter"]);
    // Not manageable: plain text, no select, no menu (own row has "Leave project").
    expect(screen.queryByRole("combobox", { name: "Role of Root's peer" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Actions for Root's peer" })).toBeNull();
    expect(screen.getByRole("button", { name: "Actions for Pat Person" })).toBeTruthy();
    // A guest called "Admin ✔" still carries the Guest chip (§8).
    const guestRow = screen.getByText("Admin ✔").closest("tr") as HTMLElement;
    expect(within(guestRow).getByText("Guest")).toBeTruthy();
    expect(screen.getByText("No pending invites.")).toBeTruthy();
  });

  it("a role change sends PATCH and says what happened", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: memberProject("admin") }));
    projectAs(
      projectCan({ settings: true, share: true, grantRoles: ["admin", "moderator", "reporter"] }),
    );
    server.on("GET", "/api/v1/projects/p1/members", () => ({
      body: { members: [member("u2", "Mo", "moderator", true)], guests: [] },
    }));
    server.on("GET", "/api/v1/projects/p1/invites", () => ({ body: { invites: [] } }));
    server.on("PATCH", "/api/v1/projects/p1/members/u2", ({ body }) => ({
      body: {
        member: member("u2", "Mo", (body as { role: string }).role, true),
        invitesRevoked: 2,
      },
    }));
    renderAt("/p/p1/people");
    const select = await screen.findByRole("combobox", { name: "Role of Mo" });
    await userEvent.selectOptions(select, "reporter");
    await waitFor(() =>
      expect(server.calls.find((c) => c.method === "PATCH")?.body).toEqual({ role: "reporter" }),
    );
    expect(await screen.findByText("Mo is now reporter, 2 of their invites revoked")).toBeTruthy();
  });

  it("moderators get NoAccess on People, Install and Settings", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: memberProject("moderator") }));
    projectAs(projectCan({ moderate: true }), "moderator");
    for (const tab of ["people", "install", "settings"]) {
      renderAt(`/p/p1/${tab}`);
      expect(await screen.findByText("You don’t have access to this.")).toBeTruthy();
      cleanup();
    }
    expect(server.calls.some((c) => c.path.endsWith("/members"))).toBe(false);
    expect(server.calls.some((c) => c.path.endsWith("/installs"))).toBe(false);
  });
});

describe("project Install and Settings", () => {
  it("the snippet follows the settings; delete only with can.delete", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: memberProject("admin") }));
    projectAs(projectCan({ settings: true, share: true, grantRoles: ["admin"] }));
    server.on("GET", "/api/v1/projects/p1/installs", () => ({ body: { installs: [] } }));
    renderAt("/p/p1/install");
    expect(
      await screen.findByText(
        `<script src="${location.origin}/w.js" data-project="${PROJECT.publicKey}" async></script>`,
      ),
    ).toBeTruthy();
    expect(await screen.findByText(/Not seen yet/)).toBeTruthy();
    cleanup();
    server.on("GET", "/api/v1/projects/p1/branding", () => ({
      body: {
        branding: { brandName: null, color: null, logoUrl: null },
        resolved: { brandName: "Overmark", color: "#1F1F21", logoUrl: null },
      },
    }));
    renderAt("/p/p1/settings");
    expect(await screen.findByRole("heading", { name: "How the widget opens" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Delete project" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Branding" })).toBeNull();
  });

  it("capture switches save their part; form fields follow Screenshots; storage off is said", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: memberProject("admin") }));
    projectAs(projectCan({ settings: true, share: true, grantRoles: ["admin"] }));
    server.on("GET", "/api/health", () => ({
      body: { status: "ok", version: "0", db: "ok", migrations: "ok", storage: "off" },
    }));
    server.on("PATCH", "/api/v1/projects/p1", ({ body }) => {
      const capture = {
        ...PROJECT.settings.capture,
        ...(body as { settings: { capture: object } }).settings.capture,
      };
      return {
        body: {
          project: { ...PROJECT, settings: { ...PROJECT.settings, capture } },
          can: projectCan({ settings: true }),
        },
      };
    });
    renderAt("/p/p1/settings");
    const section = await screen.findByRole("region", { name: "What the widget captures" });
    expect(
      await within(section).findByText(
        "Storage is off on this instance, so no screenshots are taken.",
      ),
    ).toBeTruthy();
    const shots = within(section).getByRole("switch", { name: "Screenshots" });
    const mask = within(section).getByRole("switch", { name: "Hide form fields in screenshots" });
    expect(shots.getAttribute("aria-checked")).toBe("true");
    expect(mask.hasAttribute("disabled")).toBe(false);
    await userEvent.click(shots);
    await waitFor(() =>
      expect(server.calls.find((c) => c.method === "PATCH")?.body).toEqual({
        settings: { capture: { screenshots: false, console: true, maskInputs: true } },
      }),
    );
    await waitFor(() => expect(mask.hasAttribute("disabled")).toBe(true));
    await userEvent.click(within(section).getByRole("switch", { name: "Console errors" }));
    await waitFor(() =>
      expect(server.calls.filter((c) => c.method === "PATCH").at(-1)?.body).toEqual({
        settings: { capture: { screenshots: false, console: false, maskInputs: true } },
      }),
    );
  });
});

describe("organization settings", () => {
  const orgMe = (can = ALL_ORG) =>
    meFixture({
      organizations: [{ id: "o1", name: "Acme", slug: "acme", role: "owner", can }],
    });

  it("the API key is shown once and never enters the query cache", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: orgMe() }));
    const created: unknown[] = [];
    server.on("GET", "/api/v1/organizations/o1/api-keys", () => ({ body: { apiKeys: created } }));
    server.on("GET", "/api/v1/organizations/o1/members", () => ({ body: { members: [] } }));
    const SECRET = "omk_THIS_IS_THE_SECRET_KEY_VALUE_123456";
    const summary = {
      id: "k1",
      name: "CI",
      start: "omk_TH",
      projectIds: null,
      readOnly: false,
      createdBy: "u1",
      createdAt: PROJECT.createdAt,
      lastUsedAt: null,
      expiresAt: null,
    };
    server.on("POST", "/api/v1/organizations/o1/api-keys", () => {
      created.push(summary);
      return { status: 201, body: { apiKey: summary, key: SECRET } };
    });
    const { queryClient } = renderAt("/o/o1/settings/api-keys");
    await userEvent.click(await screen.findByRole("button", { name: "Create key" }));
    await userEvent.type(screen.getByLabelText("Name"), "CI");
    const dialog = screen.getByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create key" }));
    expect(await screen.findByDisplayValue(SECRET)).toBeTruthy();
    expect(
      JSON.stringify(
        queryClient
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toContain(SECRET);
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByDisplayValue(SECRET)).toBeNull());
    expect(document.body.innerHTML).not.toContain(SECRET);
    // The key's stub is in the row's Details now (restyle subtraction list: no "Key" column).
    const menu = await screen.findByRole("button", { name: "Actions for CI" });
    menu.focus();
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.click(await screen.findByRole("menuitem", { name: "Details" }));
    expect(await within(screen.getByRole("dialog")).findByText("omk_TH…")).toBeTruthy();
    expect(document.body.innerHTML).not.toContain(SECRET);
  });

  it("General hides transfer and delete without their capabilities", async () => {
    server.on("GET", "/api/v1/me", () => ({
      body: orgMe({ ...ALL_ORG, transfer: false, delete: false }),
    }));
    server.on("GET", "/api/v1/organizations/o1", () => ({
      body: {
        organization: { id: "o1", name: "Acme", slug: "acme", createdAt: PROJECT.createdAt },
        role: "admin",
        via: "organization",
        can: { ...ALL_ORG, transfer: false, delete: false },
      },
    }));
    renderAt("/o/o1/settings");
    expect(await screen.findByLabelText("Short name")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Transfer ownership" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Delete organization" })).toBeNull();
  });

  it("a section without its capability is NoAccess, and its tab is gone", async () => {
    server.on("GET", "/api/v1/me", () => ({
      body: orgMe({ ...NO_ORG, members: true }),
    }));
    server.on("GET", "/api/v1/organizations/o1/members", () => ({ body: { members: [] } }));
    server.on("GET", "/api/v1/organizations/o1/invites", () => ({ body: { invites: [] } }));
    renderAt("/o/o1/settings/audit");
    expect(await screen.findByText("You don’t have access to this.")).toBeTruthy();
    expect(server.calls.some((c) => c.path.endsWith("/audit"))).toBe(false);
  });

  it("removal shows the counts the server returns", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: orgMe() }));
    server.on("GET", "/api/v1/organizations/o1/members", () => ({
      body: {
        members: [
          {
            userId: "u1",
            name: "Pat Person",
            email: "pat@x.test",
            role: "owner",
            createdAt: PROJECT.createdAt,
          },
          {
            userId: "u9",
            name: "Ada",
            email: "ada@x.test",
            role: "admin",
            createdAt: PROJECT.createdAt,
          },
        ],
      },
    }));
    server.on("GET", "/api/v1/organizations/o1/invites", () => ({ body: { invites: [] } }));
    server.on("DELETE", "/api/v1/organizations/o1/members/u9", () => ({
      body: {
        removed: {
          projectRolesRemoved: 2,
          invitesRevoked: 0,
          apiKeysCreated: 1,
          threadsUnassigned: 0,
          joinedThroughInvites: 0,
          guestsCreated: 0,
        },
      },
    }));
    renderAt("/o/o1/settings/members");
    // The owner's row has no menu.
    await screen.findByRole("button", { name: "Actions for Ada" });
    expect(screen.queryByRole("button", { name: "Actions for Pat Person" })).toBeNull();
    screen.getByRole("button", { name: "Actions for Ada" }).focus();
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.click(screen.getByRole("menuitem", { name: "Remove", hidden: true }));
    await userEvent.click(screen.getByRole("button", { name: "Remove member" }));
    expect(await screen.findByText("2 project roles removed")).toBeTruthy();
    expect(screen.getByText("1 API key they created still works")).toBeTruthy();
    expect(within(screen.getByRole("dialog")).getByRole("link", { name: "API keys" })).toBeTruthy();
  });

  // Review S7: a second invites observer mounted when the first settled refetched the failed
  // query, which unmounted it again: thousands of requests and the error never showed.
  it("Members: failed lists show their errors and stop asking", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: orgMe() }));
    const failure = () => ({ status: 500, body: { error: { code: "internal", message: "boom" } } });
    server.on("GET", "/api/v1/organizations/o1/members", failure);
    server.on("GET", "/api/v1/organizations/o1/invites", failure);
    renderAt("/o/o1/settings/members");
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 300));
    const asked = (end: string) => server.calls.filter((c) => c.path.endsWith(end)).length;
    expect(asked("/members")).toBe(1);
    expect(asked("/invites")).toBe(1);
    expect(screen.getAllByRole("alert")).toHaveLength(2);
  });
});

describe("project People: failed lists", () => {
  it("show their errors and stop asking (review S7)", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: memberProject("admin") }));
    projectAs(projectCan({ settings: true, share: true, grantRoles: ["moderator"] }));
    const failure = () => ({ status: 500, body: { error: { code: "internal", message: "boom" } } });
    server.on("GET", "/api/v1/projects/p1/members", failure);
    server.on("GET", "/api/v1/projects/p1/invites", failure);
    renderAt("/p/p1/people");
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 300));
    const asked = (end: string) => server.calls.filter((c) => c.path.endsWith(end)).length;
    expect(asked("/members")).toBe(1);
    expect(asked("/invites")).toBe(1);
  });
});

describe("instance admin", () => {
  it("not found for anyone else; the settings for the admin", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: meFixture() }));
    renderAt("/admin/settings");
    expect(
      await screen.findByText("This page doesn’t exist or you don’t have access to it."),
    ).toBeTruthy();
    expect(server.calls.some((c) => c.path === "/api/v1/instance/settings")).toBe(false);
    cleanup();
    server.on("GET", "/api/v1/me", () => ({ body: meFixture({ isInstanceAdmin: true }) }));
    server.on("GET", "/api/v1/instance/settings", () => ({
      body: {
        settings: { signup: "invite", orgCreation: "instance_admin" },
        admin: { id: "u1", name: "Pat Person", email: "pat@x.test" },
        status: {
          email: { enabled: false, host: null, from: null },
          storage: {
            driver: "local",
            state: "ok",
            location: "/data",
            checkedAt: "2026-11-22T09:00:00.000Z",
            error: null,
            usage: { files: 1204, bytes: 312 * 1024 * 1024 },
          },
        },
      },
    }));
    server.on("PATCH", "/api/v1/instance/settings", ({ body }) => ({
      body: { settings: { signup: "invite", orgCreation: "instance_admin", ...(body as object) } },
    }));
    renderAt("/admin");
    const open = await screen.findByRole("radio", { name: /Anyone can create an account/ });
    await userEvent.click(open);
    await waitFor(() =>
      expect(server.calls.find((c) => c.method === "PATCH")?.body).toEqual({ signup: "open" }),
    );
    expect(await screen.findByText("Sign-up setting saved")).toBeTruthy();
    // Storage (screenshots design §7.5): driver and location, state, usage; no credentials.
    const storage = screen.getByRole("region", { name: "Storage" });
    expect(within(storage).getByText("Working")).toBeTruthy();
    expect(within(storage).getByText("/data")).toBeTruthy();
    expect(within(storage).getByText(/screenshots · 312 MB/)).toBeTruthy();
  });

  it("storage that is off or failing says so, with the safe reason", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: meFixture({ isInstanceAdmin: true }) }));
    const answer = (storage: object) => ({
      body: {
        settings: { signup: "invite", orgCreation: "instance_admin" },
        admin: { id: "u1", name: "Pat Person", email: "pat@x.test" },
        status: { email: { enabled: false, host: null, from: null }, storage },
      },
    });
    server.on("GET", "/api/v1/instance/settings", () =>
      answer({
        driver: "s3",
        state: "error",
        location: "overmark at r2.cloudflarestorage.com",
        checkedAt: "2026-11-22T09:00:00.000Z",
        error: "s3 PUT 403 SignatureDoesNotMatch",
        usage: { files: 0, bytes: 0 },
      }),
    );
    renderAt("/admin/settings");
    const storage = await screen.findByRole("region", { name: "Storage" });
    expect(within(storage).getByText("Not working")).toBeTruthy();
    expect(within(storage).getByText("s3 PUT 403 SignatureDoesNotMatch")).toBeTruthy();
    expect(within(storage).getByText("overmark at r2.cloudflarestorage.com")).toBeTruthy();
    cleanup();
    server.on("GET", "/api/v1/instance/settings", () =>
      answer({
        driver: "off",
        state: "off",
        location: null,
        checkedAt: null,
        error: null,
        usage: { files: 0, bytes: 0 },
      }),
    );
    renderAt("/admin/settings");
    const off = await screen.findByRole("region", { name: "Storage" });
    expect(within(off).getByText("Off")).toBeTruthy();
    expect(within(off).getByText(/Screenshots are off\. Set/)).toBeTruthy();
  });
});
