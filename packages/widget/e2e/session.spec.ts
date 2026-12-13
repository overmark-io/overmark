import { commentButton, expect, fresh, joinAsGuest, signInAccount, test, widget } from "./fixtures";

// Invites and account sign-in (widget design §2.2, §4, §11.3 `invite`, `signin`).

test.describe("invite @cross", () => {
  for (const form of ["fragment", "hash-route", "query"] as const) {
    test(`the token leaves the address bar (${form})`, async ({ page, state }) => {
      const t = state.invites.reporter;
      const url =
        form === "fragment"
          ? `/plain#overmark-invite=${t}`
          : form === "hash-route"
            ? `/spa-hash#/a?overmark-invite=${t}`
            : `/plain?overmark-invite=${t}`;
      await page.goto(url);
      await expect(widget(page).getByLabel("Your name")).toBeVisible();
      expect(page.url()).not.toContain("overmark-invite");
    });
  }

  test("name prompt, then a reload keeps the session", async ({ page, state }) => {
    await joinAsGuest(page, state, fresh(), "Reloader");
    await page.reload();
    await expect(commentButton(page)).toBeVisible();
  });

  test("a revoked invite shows the dead-invite card; an account invite asks to sign in", async ({
    page,
    state,
  }) => {
    await page.goto(`/plain#overmark-invite=${state.invites.revoked}`);
    await expect(widget(page).getByRole("dialog")).toContainText(
      "This invite link doesn’t work any more",
    );
    await page.goto(`${fresh()}#overmark-invite=${state.invites.moderator}`);
    await expect(widget(page).getByRole("dialog")).toContainText(
      "This invitation is for an Overmark account",
    );
  });
});

test.describe("signin @cross", () => {
  test("moderator signs in through the popup; the token is refused on REST; sign-out", async ({
    page,
    state,
  }) => {
    await signInAccount(page, state.people.mod, state.password, fresh());
    const token = await page.evaluate((pk) => {
      const raw = localStorage.getItem(`overmark:${pk}:s`);
      return raw ? (JSON.parse(raw) as { t: string }).t : null;
    }, state.projects.shop.publicKey);
    expect(token).toMatch(/^omw_/);
    const me = await fetch(`${state.instance}/api/v1/me`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.status).toBe(401);
    await widget(page).getByRole("button", { name: "Account and more" }).click();
    await widget(page).getByRole("menuitem", { name: "Sign out" }).click();
    await expect(commentButton(page)).toHaveCount(0);
  });

  test("a wrong password shows the message in the popup", async ({ page }) => {
    await page.goto("/plain");
    await page.evaluate(() =>
      (window as unknown as { Overmark: { open(): void } }).Overmark.open(),
    );
    const [popup] = await Promise.all([
      page.waitForEvent("popup"),
      widget(page).getByRole("button", { name: "Sign in with Overmark" }).click(),
    ]);
    await popup.getByLabel("Email").first().fill("mod@demo.test");
    await popup.getByLabel("Password").fill("wrong-password-1");
    await popup.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(popup.getByRole("alert")).toContainText("Email or password is wrong.");
    await popup.close();
  });

  test("a blocked popup says so", async ({ page }) => {
    await page.goto("/plain");
    await page.evaluate(() => {
      window.open = () => null;
      (window as unknown as { Overmark: { open(): void } }).Overmark.open();
    });
    await widget(page).getByRole("button", { name: "Sign in with Overmark" }).click();
    await expect(widget(page).getByRole("alert")).toContainText(
      "Your browser blocked the sign-in window",
    );
  });

  test("a session revoked mid-composition ends and keeps the text", async ({ page, state }) => {
    await joinAsGuest(page, state, fresh(), "Revoked");
    await commentButton(page).click();
    await widget(page).getByRole("button", { name: "Whole page" }).click();
    await widget(page).locator(".composer textarea").fill("Keep me");
    await page.route("**/api/v1/w/*/comments", (r) =>
      r.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "unauthenticated", message: "x" } }),
      }),
    );
    await widget(page)
      .locator(".composer")
      .getByRole("button", { name: "Comment", exact: true })
      .click();
    await expect(widget(page).locator(".card")).toContainText(
      "Your access to this site’s comments has ended.",
    );
    await expect(widget(page).locator(".composer")).toContainText(
      "You’re signed out. Your text is kept.",
    );
    await expect(widget(page).locator(".composer textarea")).toHaveValue("Keep me");
  });
});
