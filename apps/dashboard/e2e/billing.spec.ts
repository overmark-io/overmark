import { test as base, expect } from "@playwright/test";
import { axe } from "./axe";
import { cloudWorld, otp } from "./cloud";

const test = base.extend<{ world: Awaited<ReturnType<typeof cloudWorld>> }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructured fixture arguments.
  world: async ({}, use) => {
    const world = await cloudWorld();
    try {
      await use(world);
    } finally {
      await world.close();
    }
  },
});

test.describe("@cross Cloud", () => {
  test("trial, explicit checkout consent, signed event, quota, refused downgrade and read-only thread", async ({
    world: w,
    page: initial,
  }) => {
    await w.login(initial);
    await initial.goto(w.projects);
    await expect(initial.getByText(/Your trial ends in 2 days/)).toBeVisible();
    await initial.getByRole("link", { name: "View billing" }).click();
    const checkout = initial.getByRole("button", { name: "Continue to checkout" });
    await expect(checkout).toBeDisabled();
    await expect(initial.getByRole("meter")).toHaveCount(2);
    const consent = initial.getByRole("checkbox", { name: /buying Overmark Cloud for a business/ });
    await consent.check();
    await initial.getByText("Yearly", { exact: true }).click();
    await expect(consent).not.toBeChecked();
    await initial.getByText("Monthly", { exact: true }).click();
    await consent.check();
    await initial.route("https://sandbox.polar.sh/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "Hosted checkout" }),
    );
    await checkout.click();
    await expect(initial.getByText("Hosted checkout")).toBeVisible();
    await w.command("paid");
    // Keep the original browser cookies, but no in-memory app or intercepted requests on return.
    const page = await initial.context().newPage();
    await page.goto(`${w.billing}?checkout_id=${w.checkout}`);
    await expect(page.getByText("Active", { exact: true })).toBeVisible();
    await expect(page).toHaveURL(w.billing);
    await expect(page.getByRole("button", { name: "Manage payment and invoices" })).toBeVisible();
    await page.goto(w.projects);
    await page.getByRole("button", { name: "New project" }).last().click();
    await expect(page.getByText(/Upgrade to Agency for 50/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Create project" })).toBeDisabled();
    await page.goto(w.billing);
    await page.getByRole("radio", { name: /Agency/ }).click();
    await page.getByRole("button", { name: "Change plan" }).click();
    await page.getByRole("button", { name: "Confirm change" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await w.command("extra");
    await page.getByRole("radio", { name: /Studio/ }).click();
    await page.getByRole("button", { name: "Change plan" }).click();
    await page.getByRole("button", { name: "Confirm change" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "You have 6 projects. This plan includes 5.",
    );
    await w.command("end");
    await page.goto(w.thread);
    await expect(page.getByText(/The subscription ended/)).toBeVisible();
    await expect(page.locator('textarea[aria-label="Reply"]')).toBeDisabled();
    await expect(page.getByRole("button", { name: "Resolve", exact: true })).toBeDisabled();
  });
  test("a pending return keeps checking the checkout after clearing the URL, without a webhook", async ({
    world: w,
    page,
  }) => {
    await w.login(page);
    await w.command("confirmed");
    await page.goto(`${w.billing}?checkout_id=${w.checkout}`);
    await expect(page.getByText("Confirming your payment…")).toBeVisible();
    await expect(page).toHaveURL(w.billing);
    await w.command("succeeded");
    await expect(page.getByText("Active", { exact: true })).toBeVisible({ timeout: 12000 });
  });
  test("required admin enrollment, backup sign-in and complimentary override", async ({
    world: w,
    page,
  }) => {
    await w.login(page, "root@x.test");
    await page.goto(`${w.base}/admin/organizations`);
    await expect(page).toHaveURL(`${w.base}/two-factor`);
    await page.locator('input[type="password"]').fill(w.password);
    await page.getByRole("button", { name: "Continue" }).click();
    const next = page.getByRole("button", { name: "Set up authenticator" });
    await expect(next).toBeDisabled();
    const code = ((await page.locator("pre code").textContent()) ?? "").split("\n")[0] ?? "";
    await page.getByRole("checkbox").check();
    await next.click();
    await page
      .getByLabel("Authenticator code")
      .fill(otp(await page.getByLabel("Setup key", { exact: true }).inputValue()));
    await page.getByRole("button", { name: "Enable two-factor authentication" }).click();
    await expect(page).not.toHaveURL(`${w.base}/two-factor`);
    await page.context().clearCookies();
    await page.goto(`${w.base}/sign-in`);
    await page.getByLabel("Email", { exact: true }).fill("root@x.test");
    await page.locator('input[type="password"]').fill(w.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByRole("button", { name: "Use a backup code" }).click();
    await page.getByLabel("Backup code", { exact: true }).fill(code);
    await page.getByRole("button", { name: "Verify and sign in" }).click();
    await expect(page).not.toHaveURL(`${w.base}/sign-in`);
    await page.goto(`${w.base}/admin/organizations`);
    await expect(page.getByText("May be deleted", { exact: true }).last()).toBeVisible();
    await page.getByRole("button", { name: "Manage Northwind Studio" }).click();
    await page.getByRole("combobox", { name: "Plan", exact: true }).selectOption("agency");
    await page.getByLabel("Through (UTC)").fill("2099-01-01");
    await page.getByLabel("Reason").fill("Customer support credit");
    await page.getByRole("button", { name: "Confirm change" }).click();
    await expect(page.getByText(/Free until/)).toBeVisible();
  });
  test("Cloud sign-up through the captured email starts a trial and remembers the plan", async ({
    world: w,
    page,
  }) => {
    await page.goto(`${w.base}/sign-up?plan=agency`);
    await expect(page.getByRole("link", { name: "privacy policy" })).toHaveAttribute(
      "href",
      "https://overmark.io/privacy",
    );
    await page.getByLabel("Name").fill("Morgan");
    await page.getByLabel("Email").fill("morgan@x.test");
    await page.getByLabel("Password").fill(w.password);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("heading", { name: "Confirm your email" })).toBeVisible();
    await page.goto(await w.command("mail"));
    await page.getByRole("button").first().click();
    await expect(page.getByRole("heading", { name: "Email address confirmed" })).toBeVisible();
    await page.goto(`${w.base}/`);
    await page.getByRole("button", { name: "Create organization" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name", { exact: true }).fill("Pine");
    await dialog.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/projects$/);
    await page.goto(page.url().replace(/projects$/, "settings/billing"));
    await expect(page.getByText(/7 days left/)).toBeVisible();
    await expect(page.getByRole("radio", { name: /Agency/ })).toBeChecked();
  });
});

test("axe: Billing in both themes", async ({ world: w, browser }) => {
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await browser.newPage({ colorScheme, bypassCSP: true });
    await w.login(page);
    await page.goto(w.billing);
    await expect(page.getByText(/for a business, not as a consumer/)).toBeVisible();
    expect(await axe(page)).toEqual([]);
    await page.close();
  }
});
