// @vitest-environment jsdom
import { CHECKOUT_CONSENT, CHECKOUT_CONSENT_HELP } from "@overmark/shared";
import type { BillingInfo } from "@overmark/shared/types";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { CONSENT_CHANGED, payerNote } from "./org/Billing";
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
const owner = (over: Record<string, unknown>) => ({
  plan: "studio",
  subscribedPlan: "studio",
  interval: "year",
  access: "full",
  reason: null,
  status: "active",
  currentPeriodEnd: "2027-12-15T00:00:00Z",
  cancelAtPeriodEnd: true,
  canManage: true,
  canOpenPortal: true,
  payer: { id: "u", name: "Sam" },
  usage: { projects: { used: 1, max: 5 }, storageBytes: { used: 0, max: 10 * 1024 ** 3 } },
  ...over,
});
it.each([
  ["active", true],
  ["past_due", true],
  ["ended", false],
])("offers undoing cancellation only while the subscription is live: %s", (status, shown) => {
  const b = owner({ status, access: status === "ended" ? "read_only" : "full" });
  expect(payerNote(b as unknown as BillingInfo)).toBe(
    shown ? "You can undo cancellation in the payment portal." : null,
  );
});
it("checkout consent links the Terms and explains business-only use", async () => {
  server.on("GET", /^\/api\/v1\/organizations\/org\/(billing|access)$/, () => ({
    body: owner({ status: "trialing", plan: "trial", subscribedPlan: null, interval: null }),
  }));
  server.on("GET", "/api/v1/me", () => ({
    body: meFixture({
      organizations: [
        { id: "org", name: "Studio", slug: "studio", role: "owner", can: { ...ALL_ORG } },
      ],
    }),
  }));
  renderAt("/o/org/settings/billing");
  const box = await screen.findByRole("checkbox", { name: CHECKOUT_CONSENT });
  expect(box.getAttribute("aria-checked")).toBe("false");
  const link = screen.getByRole("link", { name: "Terms" });
  expect(link.getAttribute("href")).toBe("https://overmark.io/terms");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.closest("label")?.textContent).toContain(CHECKOUT_CONSENT);
  expect(screen.getByText(CHECKOUT_CONSENT_HELP)).toBeTruthy();
});
it("sends the consent sentence it showed and asks for a reload when the server's differs", async () => {
  server.on("GET", /^\/api\/v1\/organizations\/org\/(billing|access)$/, () => ({
    body: owner({ status: "trialing", plan: "trial", subscribedPlan: null, interval: null }),
  }));
  server.on("GET", "/api/v1/me", () => ({
    body: meFixture({
      organizations: [
        { id: "org", name: "Studio", slug: "studio", role: "owner", can: { ...ALL_ORG } },
      ],
    }),
  }));
  server.on("POST", "/api/v1/organizations/org/billing/checkout", () => ({
    status: 409,
    body: {
      error: { code: "conflict", message: "", details: { reason: "consent_changed" } },
    },
  }));
  renderAt("/o/org/settings/billing");
  await userEvent.click(await screen.findByRole("checkbox", { name: CHECKOUT_CONSENT }));
  await userEvent.click(screen.getByRole("button", { name: "Continue to checkout" }));
  expect((await screen.findByRole("alert")).textContent).toBe(CONSENT_CHANGED);
  const sent = server.calls.find((c) => c.method === "POST" && c.path.endsWith("/checkout"));
  expect(sent?.body).toEqual({ plan: "studio", interval: "month", consent: CHECKOUT_CONSENT });
});
