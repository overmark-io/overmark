import {
  apiAs,
  collectErrors,
  expect,
  freshMember,
  freshProject,
  link,
  mailTo,
  signIn,
  test,
} from "./fixtures";

// Notifications design §10.3 `notifications`: the account tab and the user-menu item, switches
// that save and survive a reload, a project's new-comment switch with "Use default", the
// email-off rendering, and the whole loop: a reply by someone else arrives as a digest whose
// "Open thread" lands on the thread and whose unsubscribe link turns the master switch off.

test.describe("@cross notification settings", () => {
  test("menu item and tab; switches save and survive a reload; per project with Use default", async ({
    page,
    state,
  }) => {
    const errors = collectErrors(page);
    const project = await freshProject(page, state);
    const mod = await freshMember(page, state, project.id, "moderator");
    const cookies = await mod.page.context().cookies();
    await mod.page.context().close();
    await page.context().addCookies(cookies);
    await page.goto("/inbox");
    await page
      .getByRole("button", { name: /^Account:/ })
      .first()
      .click();
    await page
      .getByRole("menu", { name: "Account" })
      .getByRole("menuitem", { name: "Notifications" })
      .click();
    await expect(page).toHaveURL(/\/account\/notifications$/);
    const tabs = page.getByRole("navigation", { name: "Account" });
    await expect(tabs.getByRole("link", { name: "Notifications" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(page.getByText(mod.email, { exact: true })).toBeVisible();

    const mentions = page.getByRole("switch", { name: "Mentions" });
    await expect(mentions).toBeChecked();
    const saved = page.waitForResponse(
      (r) => r.url().endsWith("/api/v1/me/notifications") && r.request().method() === "PUT",
    );
    await mentions.click();
    expect((await saved).status()).toBe(200);
    await expect(mentions).not.toBeChecked();

    await page.getByRole("button", { name: "Choose projects (1)" }).click();
    const own = page.getByRole("switch", { name: project.name });
    await expect(own).toBeChecked();
    const saved2 = page.waitForResponse(
      (r) => r.url().endsWith("/api/v1/me/notifications") && r.request().method() === "PUT",
    );
    await own.click();
    await saved2;
    await expect(page.getByText("Custom", { exact: true })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("switch", { name: "Mentions" })).not.toBeChecked();
    await page.getByRole("button", { name: "Choose projects (1)" }).click();
    await expect(page.getByRole("switch", { name: project.name })).not.toBeChecked();
    const saved3 = page.waitForResponse(
      (r) => r.url().endsWith("/api/v1/me/notifications") && r.request().method() === "PUT",
    );
    await page.getByRole("button", { name: `Use default for ${project.name}` }).click();
    expect((await saved3).status()).toBe(200);
    await expect(page.getByText("Custom", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("switch", { name: project.name })).toBeChecked();
    await page.reload();
    await page.getByRole("button", { name: "Choose projects (1)" }).click();
    await expect(page.getByRole("switch", { name: project.name })).toBeChecked();
    await expect(page.getByText("Custom", { exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("email off: a note and disabled switches", async ({ page, state }) => {
    await signIn(page, state.people.reporter, state.password);
    await page.route("**/api/v1/me/notifications", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), emailEnabled: false } });
    });
    await page.goto("/account/notifications");
    await expect(
      page.getByText(
        "This Overmark instance doesn’t send email, so there are no notifications to set.",
      ),
    ).toBeVisible();
    const switches = page.getByRole("switch");
    expect(await switches.count()).toBeGreaterThan(3);
    for (const s of await switches.all()) await expect(s).toBeDisabled();
  });
});

test("@cross a reply arrives as an email: Open thread lands on it; unsubscribe turns email off", async ({
  page,
  state,
}) => {
  const project = await freshProject(page, state);
  const reporter = await freshMember(page, state, project.id, "reporter");
  const { comment } = (await (
    await reporter.page.request.post(`/api/v1/projects/${project.id}/comments`, {
      data: {
        body: "The price table overlaps the footer.",
        url: `${state.host}/pricing`,
        pageTitle: "Pricing",
      },
      headers: { origin: state.instance },
    })
  ).json()) as { comment: { id: string } };
  const before = Date.now();
  const owner = await apiAs(page, state, state.people.owner);
  await owner.post(`/comments/${comment.id}/replies`, { body: "Thanks, fixing it today." });
  await owner.close();

  // The digest window is two seconds in the harness.
  const mail = await mailTo(reporter.email, before, 20_000);
  expect(mail.text).toContain("Thanks, fixing it today.");
  const p = reporter.page;
  await p.goto(link(mail, `/c/${comment.id}`));
  await expect(p).toHaveURL(new RegExp(`/p/${project.id}/comments/${comment.id}`));
  await expect(p.getByText("Thanks, fixing it today.")).toBeVisible();

  await p.goto(link(mail, "/unsubscribe?token="));
  await p.getByRole("button", { name: "Unsubscribe" }).click();
  await expect(p.getByText(/unsubscribed/i).first()).toBeVisible();
  await p.goto("/account/notifications");
  await expect(p.getByRole("switch", { name: "Email notifications" })).not.toBeChecked();
  await expect(p.getByRole("switch", { name: "Mentions" })).toBeDisabled();
  await p.context().close();
});
