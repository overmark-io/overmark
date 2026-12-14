// @vitest-environment jsdom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { INSTANCE, meFixture, renderAt } from "../test/app";
import { type FakeServer, fakeServer, installDomPolyfills } from "../test/server";
import { pendingInvite } from "./pending-invite";

// Dashboard design §5.1 invite: the fragment leaves the address bar before paint and lives in
// memory; each lookup answer shows its row; the token goes only in JSON bodies.

const TOKEN = `omi_${"a".repeat(43)}`;
const LOOKUP = {
  invite: {
    scope: "project",
    role: "moderator",
    type: "email",
    email: "new@x.test",
    expiresAt: "2030-01-01T00:00:00.000Z",
    organization: { name: "Acme <b>Org</b>" },
    project: { id: "p1", name: "Shop" },
    invitedBy: { name: "Olivia" },
  },
  branding: { brandName: "Overmark", color: "#1F1F21", logoUrl: null },
  guestAllowed: false,
  accountExists: false,
  newAccountByName: true,
};

beforeAll(installDomPolyfills);
let server: FakeServer;
beforeEach(() => {
  server = fakeServer();
  server.on("GET", "/api/v1/instance", () => ({ body: INSTANCE }));
  server.on("GET", "/api/v1/me", () => ({
    status: 401,
    body: { error: { code: "unauthenticated", message: "" } },
  }));
  server.on("GET", "/api/v1/inbox/counts", () => ({
    body: { mine: 0, following: 0, mentions: 0, total: 0 },
  }));
  server.on("GET", "/api/v1/projects", () => ({ body: { projects: [] } }));
  history.replaceState(null, "", "/");
});
afterEach(() => {
  cleanup();
  server.restore();
});

const open = () => {
  history.replaceState(null, "", `/invite#${TOKEN}`);
  return renderAt(`/invite#${TOKEN}`);
};

describe("invite page", () => {
  it("removes the token from the URL, looks it up by body, and offers one-click join", async () => {
    server.on("POST", "/api/v1/invites/lookup", () => ({ body: LOOKUP }));
    open();
    expect(await screen.findByRole("heading", { name: "Join Shop" })).toBeTruthy();
    expect(location.hash).toBe("");
    expect(location.pathname).toBe("/invite");
    expect(screen.getByText("Acme <b>Org</b>", { exact: false })).toBeTruthy();
    const lookup = server.calls.find((c) => c.path === "/api/v1/invites/lookup");
    expect(lookup?.body).toEqual({ token: TOKEN });
    expect(server.calls.every((c) => !c.path.includes(TOKEN))).toBe(true);
    expect(JSON.stringify({ ...localStorage })).not.toContain(TOKEN);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(TOKEN);
    expect(screen.getByLabelText("Your name")).toBeTruthy();
  });

  it("join by name sends name and token, then goes to the project", async () => {
    const user = userEvent.setup();
    server.on("POST", "/api/v1/invites/lookup", () => ({ body: LOOKUP }));
    server.on("POST", "/api/v1/invites/accept", ({ body }) => {
      server.on("GET", "/api/v1/me", () => ({ body: meFixture() }));
      return {
        body: {
          membership: {
            scope: "project",
            organizationId: "o1",
            projectId: "p1",
            role: "moderator",
          },
          alreadyMember: false,
          session: { token: "x" },
          echo: body,
        },
      };
    });
    server.on("GET", "/api/v1/projects/p1", () => ({
      status: 404,
      body: { error: { code: "not_found", message: "" } },
    }));
    const { router } = open();
    await user.type(await screen.findByLabelText("Your name"), "Nina New");
    await user.click(screen.getByRole("button", { name: "Join" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/p1/comments"));
    expect(server.calls.find((c) => c.path === "/api/v1/invites/accept")?.body).toEqual({
      token: TOKEN,
      name: "Nina New",
    });
    expect(pendingInvite()).toBeNull();
  });

  it.each([
    [404, { error: { code: "invite_not_found", message: "" } }, "This invite link doesn’t work."],
    [
      410,
      { error: { code: "invite_unavailable", message: "", details: { reason: "expired" } } },
      "This invite has expired",
    ],
    [
      410,
      { error: { code: "invite_unavailable", message: "", details: { reason: "revoked" } } },
      "This invite was withdrawn",
    ],
    [
      410,
      { error: { code: "invite_unavailable", message: "", details: { reason: "used" } } },
      "This invite has been used",
    ],
  ])("lookup %i shows its text", async (status, body, text) => {
    server.on("POST", "/api/v1/invites/lookup", () => ({ status, body }));
    open();
    expect(await screen.findByRole("heading", { name: text })).toBeTruthy();
  });

  it("without a fragment: open the link again", async () => {
    renderAt("/invite");
    expect(
      await screen.findByText("Open the invite link from your email or message again."),
    ).toBeTruthy();
  });

  it("signed in as someone else for an email invite: mismatch with sign out and continue", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: meFixture() }));
    server.on("POST", "/api/v1/invites/lookup", () => ({ body: LOOKUP }));
    open();
    expect(await screen.findByText(/This invite is for/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out and continue" })).toBeTruthy();
  });

  it("a link invite signed out offers sign-in and create-account", async () => {
    server.on("POST", "/api/v1/invites/lookup", () => ({
      body: {
        ...LOOKUP,
        invite: { ...LOOKUP.invite, type: "link", email: null },
        accountExists: null,
        newAccountByName: false,
      },
    }));
    open();
    expect(await screen.findByRole("button", { name: "Sign in to accept" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create an account" })).toBeTruthy();
  });
});
