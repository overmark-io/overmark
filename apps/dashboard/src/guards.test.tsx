// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ALL_ORG, INSTANCE, meFixture, NO_ORG, projectCan, renderAt } from "./test/app";
import { type FakeServer, fakeServer, installDomPolyfills } from "./test/server";

// Dashboard design §3: guards decide from /instance and /me; capability gates show NoAccess,
// never a redirect; the sidebar shows what capabilities allow and nothing else.

beforeAll(installDomPolyfills);

let server: FakeServer;
beforeEach(() => {
  server = fakeServer();
  server.on("GET", "/api/v1/instance", () => ({ body: INSTANCE }));
  server.on("GET", "/api/v1/inbox/counts", () => ({
    body: { mine: 0, following: 0, mentions: 0, total: 3 },
  }));
  server.on("GET", "/api/v1/projects", () => ({ body: { projects: [] } }));
});
afterEach(() => {
  cleanup();
  server.restore();
  localStorage.clear();
});

const signedOut = () =>
  server.on("GET", "/api/v1/me", () => ({
    status: 401,
    body: { error: { code: "unauthenticated", message: "" } },
  }));

describe("guards", () => {
  it("a signed-out deep link goes to sign-in with next", async () => {
    signedOut();
    const { router } = renderAt("/p/abc/comments?x=1");
    await waitFor(() => expect(router.state.location.pathname).toBe("/sign-in"));
    expect(router.state.location.search).toEqual({ next: "/p/abc/comments?x=1" });
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeTruthy();
  });

  it("while setup is required every route is /setup", async () => {
    signedOut();
    server.on("GET", "/api/v1/instance", () => ({ body: { ...INSTANCE, setupRequired: true } }));
    const { router } = renderAt("/sign-in");
    await waitFor(() => expect(router.state.location.pathname).toBe("/setup"));
    expect(await screen.findByRole("heading", { name: "Set up Overmark" })).toBeTruthy();
  });

  it("/setup after setup goes home; signed in, /sign-in goes to next", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: meFixture() }));
    const a = renderAt("/setup");
    await waitFor(() => expect(a.router.state.location.pathname).not.toBe("/setup"));
    cleanup();
    const b = renderAt("/sign-in?next=%2Faccount");
    await waitFor(() => expect(b.router.state.location.pathname).toBe("/account"));
  });

  it("an unsafe next is ignored", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: meFixture() }));
    const { router } = renderAt("/sign-in?next=%2F%2Fevil.com");
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  });

  it("invite mode without an invite: sign-up explains, no form", async () => {
    signedOut();
    renderAt("/sign-up");
    expect(await screen.findByText(/Sign-up on this instance is by invitation/)).toBeTruthy();
    expect(screen.queryByLabelText("Password")).toBeNull();
  });

  it("a project tab the person may not use shows NoAccess, not a redirect", async () => {
    server.on("GET", "/api/v1/me", () => ({
      body: meFixture({
        projects: [
          {
            id: "p1",
            organizationId: "o1",
            organizationName: "Acme",
            name: "Shop",
            role: "reporter",
          },
        ],
      }),
    }));
    server.on("GET", "/api/v1/projects/p1", () => ({
      body: {
        project: {
          id: "p1",
          organizationId: "o1",
          name: "Shop",
          publicKey: "pk",
          allowedDomains: [],
          settings: {},
          createdAt: "",
          updatedAt: "",
        },
        role: "reporter",
        via: "project",
        can: projectCan(),
      },
    }));
    const { router } = renderAt("/p/p1/settings");
    expect(await screen.findByText("You don’t have access to this.")).toBeTruthy();
    expect(screen.getByText(/Ask an admin of/).textContent).toBe("Ask an admin of Acme.");
    expect(router.state.location.pathname).toBe("/p/p1/settings");
    // Tabs follow capabilities: only Comments.
    const tabs = screen.getByRole("navigation", { name: "Project" });
    expect(tabs.textContent).toBe("Comments");
  });

  it("a project admin sees every project tab", async () => {
    server.on("GET", "/api/v1/me", () => ({
      body: meFixture({
        projects: [
          { id: "p1", organizationId: "o1", organizationName: "Acme", name: "Shop", role: "admin" },
        ],
      }),
    }));
    server.on("GET", "/api/v1/projects/p1", () => ({
      body: {
        project: {
          id: "p1",
          organizationId: "o1",
          name: "Shop",
          publicKey: "pk",
          allowedDomains: [],
          settings: {},
          createdAt: "",
          updatedAt: "",
        },
        role: "project_admin",
        via: "project",
        can: projectCan({ settings: true, share: true }),
      },
    }));
    renderAt("/p/p1/comments");
    const tabs = await screen.findByRole("navigation", { name: "Project" });
    await waitFor(() => expect(tabs.textContent).toBe("CommentsInstallPeopleSettings"));
  });

  it("organization settings follow can.*; org admins see Settings, reduced app does not", async () => {
    server.on("GET", "/api/v1/me", () => ({
      body: meFixture({
        organizations: [
          {
            id: "o1",
            name: "Acme",
            slug: "acme",
            role: "admin",
            can: { ...ALL_ORG, delete: false, transfer: false },
          },
        ],
      }),
    }));
    renderAt("/o/o1/settings/members");
    expect(await screen.findByRole("heading", { name: "Members" })).toBeTruthy();
    // Settings mode: the sidebar lists the sections the person may open.
    const sections = screen.getByRole("navigation", { name: "Organization settings" });
    expect(
      within(sections).getByRole("link", { name: "Members" }).getAttribute("aria-current"),
    ).toBe("page");
    cleanup();
    // Outside settings the sidebar's Settings link leads there.
    renderAt("/o/o1/projects");
    expect((await screen.findAllByRole("link", { name: "Settings" })).length).toBeGreaterThan(0);
    cleanup();
    server.on("GET", "/api/v1/me", () => ({
      body: meFixture({
        organizations: [{ id: "o1", name: "Acme", slug: "acme", role: "admin", can: NO_ORG }],
      }),
    }));
    renderAt("/o/o1/settings/members");
    expect(await screen.findByText("You don’t have access to this.")).toBeTruthy();
  });

  it("reduced app (project-only): no switcher, no settings, projects grouped by organization", async () => {
    server.on("GET", "/api/v1/me", () => ({
      body: meFixture({
        projects: [
          {
            id: "p1",
            organizationId: "o1",
            organizationName: "Acme",
            name: "Shop",
            role: "reporter",
          },
        ],
      }),
    }));
    renderAt("/inbox");
    await screen.findAllByRole("heading", { name: "Inbox" });
    expect(screen.queryByRole("button", { name: /^Organization:/ })).toBeNull();
    expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Instance" })).toBeNull();
    expect(screen.getAllByText("Acme").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: "Shop" }).length).toBeGreaterThan(0);
    expect(
      (await screen.findAllByRole("link", { name: "Inbox, 3 unread" })).length,
    ).toBeGreaterThan(0);
  });

  it("the instance admin outside an organization gets the warning bar from GET /organizations/:id", async () => {
    server.on("GET", "/api/v1/me", () => ({
      body: meFixture({ isInstanceAdmin: true, can: { createOrganization: true } }),
    }));
    server.on("GET", "/api/v1/organizations/o2", () => ({
      body: {
        organization: { id: "o2", name: "Other Co", slug: "other", createdAt: "" },
        role: null,
        via: "instance",
        can: ALL_ORG,
      },
    }));
    renderAt("/o/o2/projects");
    expect(await screen.findByText(/as instance admin/)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Instance" }).length).toBeGreaterThan(0);
  });

  it("/admin is not found for a non-admin", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: meFixture() }));
    renderAt("/admin");
    expect(
      await screen.findByText("This page doesn’t exist or you don’t have access to it."),
    ).toBeTruthy();
  });

  it("first run: create organization only when allowed", async () => {
    server.on("GET", "/api/v1/me", () => ({
      body: meFixture({ can: { createOrganization: true } }),
    }));
    renderAt("/");
    expect(await screen.findByRole("button", { name: "Create organization" })).toBeTruthy();
    cleanup();
    server.on("GET", "/api/v1/me", () => ({ body: meFixture() }));
    renderAt("/");
    expect(await screen.findByText(/Ask someone to invite you/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create organization" })).toBeNull();
  });
});
