// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { ALL_ORG, INSTANCE, meFixture, renderAt } from "./test/app";
import { type FakeServer, fakeServer, installDomPolyfills } from "./test/server";

beforeAll(installDomPolyfills);
let server: FakeServer;
beforeEach(() => {
  server = fakeServer();
  server.on("GET", "/api/v1/instance", () => ({
    body: { ...INSTANCE, cloud: true, billing: true },
  }));
  server.on("GET", "/api/v1/me", () => ({
    body: meFixture({
      organizations: [
        {
          id: "org",
          name: "Studio",
          slug: "studio",
          role: "admin",
          can: { ...ALL_ORG, transfer: false },
        },
      ],
    }),
  }));
  server.on("GET", "/api/v1/inbox/counts", () => ({ body: { total: 0 } }));
});
afterEach(() => {
  cleanup();
  server.restore();
  localStorage.clear();
});
it.each([
  ["suspended", "This organization is suspended."],
  ["trial_ended", "The trial ended."],
  ["past_due", "Payment is overdue."],
])("read-only banner and billing for admins: %s", async (reason, message) => {
  const info = {
    reason,
    access: "read_only",
    status: "ended",
    plan: "studio",
    owner: "Sam",
    canManage: false,
    payer: { name: "Sam" },
    usage: { projects: { used: 4, max: 5 }, storageBytes: { used: 1024, max: 10 * 1024 ** 3 } },
  };
  server.on("GET", /^\/api\/v1\/organizations\/org\/(billing|access)$/, () => ({ body: info }));
  renderAt("/o/org/settings/billing");
  expect(await screen.findByText("4 of 5")).toBeTruthy();
  expect(await screen.findByText((text) => text.startsWith(message))).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Continue to checkout" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Manage payment and invoices" })).toBeNull();
});
