import { instanceUrl } from "../../../packages/widget/e2e/harness-config";
import { expect, link, mailTo, signIn, test } from "./fixtures";

test.describe.configure({ mode: "serial" });

// Dashboard design §11.3 `setup`: a fresh database (DEMO_EMPTY=1): `/` → `/setup`, the first
// account, confirmation through the mailbox, and that account is the instance admin. Runs from
// setup.config.ts, on its own harness.

test("the first account becomes the instance admin", async ({ page }) => {
  await page.goto("/inbox");
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByRole("heading", { name: "Set up Overmark" })).toBeVisible();
  await page.getByRole("button", { name: "Create admin account" }).click();
  await expect(page.getByText("Enter your name.")).toBeVisible();
  const before = Date.now();
  await page.getByLabel("Name").fill("Ada Admin");
  await page.getByLabel("Email").fill("ada@first.test");
  await page.getByLabel("Password").fill("ada's long password");
  await page.getByRole("button", { name: "Create admin account" }).click();
  await expect(page.getByRole("heading", { name: "Confirm your email" })).toBeVisible();
  // Still not set up until the address is confirmed (D2): sign-in redirects to setup.
  const mail = await mailTo("ada@first.test", before);
  await page.goto(link(mail, "/api/auth/verify-email"));
  await page.getByRole("button", { name: "Confirm email address" }).click();
  await expect(page.getByText("Your password is unchanged.")).toBeVisible();
  await page.getByRole("link", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Welcome to Overmark" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create organization" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Instance" })).toBeVisible();
  const me = await (await page.request.get("/api/v1/me")).json();
  expect(me.isInstanceAdmin).toBe(true);
  // Setup is closed now.
  await page.goto("/setup");
  await expect(page).not.toHaveURL(/\/setup$/);
});

// Dashboard design §11.3 `admin` (transfer): on this throwaway instance, the instance admin of
// the test above hands the role to a second person through the dashboard, sees the result, and
// loses the Instance screens; the transfer is in the instance audit log.
test("the instance admin transfers the role", async ({ page, browser }) => {
  const instance = instanceUrl();
  await signIn(page, "ada@first.test", "ada's long password");
  // A second confirmed account: Ada makes an organization and invites Ben by email.
  const headers = { origin: instance };
  const { organization } = await (
    await page.request.post("/api/v1/organizations", { data: { name: "First Org" }, headers })
  ).json();
  const after = Date.now();
  await page.request.post(`/api/v1/organizations/${organization.id}/invites`, {
    data: { type: "email", email: "ben@first.test", role: "admin" },
    headers,
  });
  const ctx = await browser.newContext({ baseURL: instance });
  const bp = await ctx.newPage();
  await bp.goto(link(await mailTo("ben@first.test", after), "/invite#"));
  await bp.getByLabel("Your name").fill("Ben Second");
  await bp.getByRole("button", { name: "Join" }).click();
  await expect(bp.getByText("You joined First Org")).toBeVisible();
  await ctx.close();

  await page.goto("/admin/settings");
  await page.getByRole("button", { name: "Transfer…" }).click();
  const dialog = page.getByRole("dialog", { name: "Transfer the instance admin role" });
  await dialog.getByLabel("Email of the new instance admin").fill("nobody-here@first.test");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByText("No account with that email address.")).toBeVisible();
  await dialog.getByLabel("Email of the new instance admin").fill("BEN@first.test");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByText(/Ben Second\s*becomes the instance admin/)).toBeVisible();
  const go = dialog.getByRole("button", { name: "Transfer", exact: true });
  await expect(go).toHaveAttribute("aria-disabled", "true");
  await dialog.getByRole("textbox").fill("transfer");
  await go.click();
  const result = page.getByRole("dialog", { name: "Instance admin transferred" });
  await expect(result.getByText(/Ben Second\s*is now the instance admin/)).toBeVisible();
  await result.getByRole("button", { name: "Done" }).click();
  await expect(
    page.locator("[data-slot=sidebar-container]").getByRole("link", { name: "Instance" }),
  ).toHaveCount(0);
  await page.goto("/admin/settings");
  await expect(
    page.getByText("This page doesn’t exist or you don’t have access to it."),
  ).toBeVisible();
  const me = await (await page.request.get("/api/v1/me")).json();
  expect(me.isInstanceAdmin).toBe(false);
});
