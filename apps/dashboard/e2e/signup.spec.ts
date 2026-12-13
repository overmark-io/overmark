import { expect, freshEmail, link, mailTo, openEmailLink, signIn, test } from "./fixtures";

// Specs that change the instance's sign-up mode run serially in their own file (dashboard design
// §11.3) and restore it.

test.describe.configure({ mode: "serial" });

/** Sets the instance's sign-up mode as the instance admin; returns a function that restores it. */
async function signupMode(
  browser: import("@playwright/test").Browser,
  state: import("./fixtures").DemoState,
  signup: "open" | "invite",
): Promise<() => Promise<void>> {
  const ctx = await browser.newContext({ baseURL: state.instance });
  const page = await ctx.newPage();
  await signIn(page, state.people.owner, state.password);
  const headers = { origin: state.instance };
  const before = (await (await page.request.get("/api/v1/instance")).json()).signup;
  expect(
    (await page.request.patch("/api/v1/instance/settings", { data: { signup }, headers })).status(),
  ).toBe(200);
  return async () => {
    await page.request.patch("/api/v1/instance/settings", { data: { signup: before }, headers });
    await ctx.close();
  };
}

test.describe("@cross sign-up", () => {
  test("sign-up is refused in invite mode; a visit to check-email without state goes to sign-in", async ({
    page,
    browser,
    state,
  }) => {
    const restore = await signupMode(browser, state, "invite");
    try {
      await page.goto("/sign-up");
      await expect(page.getByText("Sign-up on this instance is by invitation.")).toBeVisible();
      await expect(page.getByLabel("Password")).toHaveCount(0);
      await page.goto("/sign-in");
      await expect(page.getByText("No account?")).toHaveCount(0);
      await page.goto("/check-email");
      await expect(page).toHaveURL(/\/sign-in$/);
    } finally {
      await restore();
    }
  });
  test("a verification link opened in another browser confirms but drops the password", async ({
    page,
    browser,
    state,
  }) => {
    const restore = await signupMode(browser, state, "open");
    const email = freshEmail("verify");
    const before = Date.now();
    try {
      await page.goto("/sign-up");
      await page.getByLabel("Name").fill("Vera Verify");
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password").fill("vera's password 1");
      await page.getByRole("button", { name: "Create account" }).click();
      await expect(page.getByRole("heading", { name: "Confirm your email" })).toBeVisible();
      await expect(page.getByText("in this browser")).toBeVisible();
    } finally {
      await restore();
    }
    const mail = await mailTo(email, before);
    // Another browser: no sign-up binding cookie.
    const other = await browser.newContext({ baseURL: state.instance });
    const op = await other.newPage();
    await openEmailLink(op, link(mail, "/api/auth/verify-email"));
    await expect(op.getByRole("heading", { name: "Email address confirmed" })).toBeVisible();
    await expect(op.getByText("The password chosen at sign-up was removed.")).toBeVisible();
    await other.close();
    // The password chosen at sign-up no longer works.
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("vera's password 1");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveText("Email or password is wrong.");
  });
});
