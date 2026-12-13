import {
  collectErrors,
  expect,
  freshEmail,
  link,
  mailTo,
  openEmailLink,
  signIn,
  test,
} from "./fixtures";

// Dashboard design §11.3 `account`: sign in (wrong password text), magic link through the mail
// sink, sign-out clears data, sign-up in invite mode, forgot and reset password end to end, the
// `next` parameter with an open-redirect corpus, the check-email states, and the verification
// link opened in another browser (S2 review C1).

test.describe("@cross account", () => {
  test("wrong password, then sign in and land on the deep link", async ({ page, state }) => {
    const errors = collectErrors(page);
    await page.goto("/account/sessions");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Faccount%2Fsessions$/);
    await page.getByLabel("Email").fill(state.people.mod);
    await page.getByLabel("Password").fill("not the password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveText("Email or password is wrong.");
    await page.getByLabel("Password").fill(state.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/account\/sessions$/);
    await expect(page.getByRole("heading", { level: 1, name: "Sessions" })).toBeVisible();
    await expect(page.getByText("This device")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("magic link through the mailbox signs in and returns to next", async ({ page, state }) => {
    const before = Date.now();
    await page.goto("/account?x=1");
    await page.getByLabel("Email").fill(state.people.padmin);
    await page.getByRole("button", { name: "Email me a sign-in link instead" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    await expect(page.getByText("It works once, for 10 minutes.")).toBeVisible();
    const mail = await mailTo(state.people.padmin, before);
    await openEmailLink(page, link(mail, "/api/auth/magic-link/verify"));
    await expect(page.getByRole("heading", { name: "You are signed in" })).toBeVisible();
    await page.getByRole("link", { name: "Continue" }).click();
    // The stored next (§3.2) brings the person back to where they started.
    await expect(page).toHaveURL(/\/account\?x=1$/);
    await expect(page.getByRole("heading", { level: 1, name: "Profile" })).toBeVisible();
  });

  test("sign-out clears data and storage; back shows sign-in", async ({ page, state }) => {
    // The owner sees every project created by earlier specs. On CI WebKit that growing list
    // left seconds between frames during click stability checks. The moderator sees only Shop;
    // exercise the same menu and protected route with a bounded list and real clicks.
    await signIn(page, state.people.mod, state.password);
    await page.goto(`/o/${state.orgs.demo}/projects`);
    await expect(page.getByRole("link", { name: "Shop" }).first()).toBeVisible();
    const account = page.getByRole("button", { name: /^Account:/ }).first();
    await expect(account).toBeVisible();
    await expect(account).toBeEnabled();
    await account.click();
    const signOut = page.getByRole("menuitem", { name: "Sign out" });
    await expect(signOut).toBeVisible();
    await expect(signOut).toBeEnabled();
    await signOut.click();
    await expect(page).toHaveURL(/\/sign-in/);
    // The router writes the URL before React commits the sign-in screen; on a starved runner the
    // old screen was still in the DOM for a moment after the URL changed (CI run 45912964864:
    // the projects table and the open account menu in body text, gone by the failure snapshot).
    // The sign-in heading means the signed-in frame has been replaced.
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    const leftovers = await page.evaluate(() => ({
      local: JSON.stringify({ ...localStorage }),
      session: JSON.stringify({ ...sessionStorage }),
      text: document.body.textContent ?? "",
    }));
    expect(leftovers.local).not.toContain("overmark:dashboard");
    expect(leftovers.session).not.toContain("overmark:dashboard");
    expect(leftovers.text).not.toContain("Shop");
    // Back goes to the page before the protected one or (the history entry was replaced) to
    // sign-in again; either way nothing of the session is shown.
    // The signed-out guard redirects to sign-in while this navigation is still loading.
    await page.goto(`/o/${state.orgs.demo}/projects`, { waitUntil: "commit" }).catch(() => {});
    await expect(page).toHaveURL(/\/sign-in/);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    // The guard's redirect can still be settling when Back is pressed; WebKit then cancels the
    // history step ("frame was detached"), which is the same outcome as not going back.
    await page.goBack().catch(() => {});
    // Let the page settle before the next history step (Chromium reports "not attached" when
    // stepped mid-navigation).
    await page.waitForLoadState("load");
    await expect(page.getByText("Shop")).toHaveCount(0);
    await page.goForward();
    await expect(page).toHaveURL(/\/sign-in/);
    await expect(page.getByText("Shop")).toHaveCount(0);
    const me = await page.request.get("/api/v1/me");
    expect(me.status()).toBe(401);
  });

  test("open redirects in next are refused", async ({ page, state }) => {
    for (const next of [
      "//evil.example",
      "/\\evil.example",
      "https://evil.example",
      "javascript:alert(1)",
      "/api/v1/me",
      "/sign-in/../..//evil.example",
    ]) {
      await page.context().clearCookies();
      await page.goto(`/sign-in?next=${encodeURIComponent(next)}`);
      await page.getByLabel("Email").fill(state.people.reporter);
      await page.getByLabel("Password").fill(state.password);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      // `/` redirects to the inbox; wait until it has rendered before the next navigation.
      await expect(page).toHaveURL(/^http:\/\/localhost:\d+\/inbox$/);
      await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
    }
  });

  test("forgot and reset password end to end", async ({ page, browser, state }) => {
    // A fresh account (the seeded ones are shared by other specs).
    const email = freshEmail("reset");
    const owner = await browser.newContext({ baseURL: state.instance });
    const op = await owner.newPage();
    await signIn(op, state.people.owner, state.password);
    const before = Date.now();
    const invite = await op.request.post(`/api/v1/projects/${state.projects.lab.id}/invites`, {
      data: { type: "email", email, role: "reporter" },
      headers: { origin: state.instance },
    });
    expect(invite.status()).toBe(201);
    await owner.close();
    const inviteMail = await mailTo(email, before);
    // One-click account (no password yet).
    await page.goto(link(inviteMail, "/invite#"));
    await page.getByLabel("Your name").fill("Rhea Reset");
    await page.getByRole("button", { name: "Join" }).click();
    await expect(page).toHaveURL(/\/p\/[^/]+\/comments$/);
    await expect(page.getByRole("heading", { level: 1, name: "Comments" })).toBeVisible();
    await page.goto("/account");
    await expect(
      page.getByText("You sign in with email links. To also use a password:"),
    ).toBeVisible();
    await page.context().clearCookies();

    const t0 = Date.now();
    await page.goto("/sign-in");
    await page.getByRole("link", { name: "Forgot password?" }).click();
    await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
    // WebKit can drop a fill that lands during the route's first render (the input is not
    // replaced; checked): fill until the field holds the value, then send.
    const fillEmail = () =>
      expect(async () => {
        await page.getByLabel("Email").fill(email);
        await expect(page.getByLabel("Email")).toHaveValue(email, { timeout: 500 });
      }).toPass();
    await fillEmail();
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(
      page.getByText(/if there’s an account for it\. It works for one hour\./),
    ).toBeVisible();
    const mail = await mailTo(email, t0);
    await page.goto(link(mail, "/reset-password/"));
    await expect(page).toHaveURL(/\/reset-password$/);
    expect(await page.evaluate(() => location.search)).toBe("");
    await page.getByLabel("New password", { exact: true }).fill("a new long password");
    await page.getByLabel("Repeat password").fill("a new long password");
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page).toHaveURL(/\/sign-in\?notice=password-changed/);
    await expect(page.getByText("Password changed. Sign in with your new password.")).toBeVisible();
    await fillEmail();
    await page.getByLabel("Password").fill("a new long password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/inbox$/);
    await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();

    // The used link is spent.
    await page.context().clearCookies();
    await page.goto(link(mail, "/reset-password/"));
    await expect(
      page.getByRole("heading", { name: "This reset link has expired or was used." }),
    ).toBeVisible();
  });
});
