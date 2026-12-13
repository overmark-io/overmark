import {
  commentOn,
  expect,
  fresh,
  joinAsGuest,
  openPin,
  signInAccount,
  test,
  thread,
  widget,
} from "./fixtures";

// Mentions (widget design §7.4, §11.3 `mentions`).

test("autocomplete by keyboard; the token round-trips through an edit; Guest and Team chips", async ({
  browser,
  state,
}) => {
  const path = fresh();
  const name = `Mention ${path.slice(-6)}`;
  const gctx = await browser.newContext();
  const g = await gctx.newPage();
  await joinAsGuest(g, state, path, name);
  await commentOn(g, g.locator("#headline"), "Hello");

  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await signInAccount(page, state.people.mod, state.password, path);
  await openPin(page, 1);
  const t = thread(page);
  const box = t.getByRole("combobox", { name: "Reply" });
  await box.click();
  await box.pressSequentially(`Thanks @${name}`);
  const list = t.getByRole("listbox");
  await expect(list).toBeVisible();
  await expect(box).toHaveAttribute("aria-expanded", "true");
  const option = list.getByRole("option", { name });
  await expect(option).toBeVisible();
  await expect(option.locator(".chip")).toHaveText("Guest");
  await box.press("Enter");
  await expect(list).toHaveCount(0);
  await expect(box).toHaveValue(`Thanks @${name} `);
  await box.pressSequentially("and @Rita");
  await expect(t.getByRole("option", { name: /Rita Reporter/ })).toBeVisible();
  await box.press("Tab");
  await expect(box).toHaveValue(`Thanks @${name} and @Rita Reporter `);

  const sent = page.waitForRequest((r) => r.url().endsWith("/replies") && r.method() === "POST");
  await t.getByRole("button", { name: "Send" }).click();
  const body = (await sent).postDataJSON() as { body: string };
  expect(body.body).toMatch(/^Thanks @\[guest:[\w-]+\] and @\[user:[\w-]+\]$/);
  const reply = t.locator(".entry").nth(1);
  await expect(reply.locator(".mention")).toHaveText([`@${name}`, "@Rita Reporter"]);

  // Edit: the field shows names; saving sends the same tokens back.
  await reply.getByRole("button", { name: "More actions" }).click();
  await widget(page).getByRole("menuitem", { name: "Edit" }).click();
  await expect(t.locator(".editor textarea")).toHaveValue(`Thanks @${name} and @Rita Reporter`);
  await t.locator(".editor textarea").press("End");
  await t.locator(".editor textarea").pressSequentially("!");
  const patched = page.waitForRequest((r) => r.method() === "PATCH");
  await t.getByRole("button", { name: "Save" }).click();
  const edit = (await patched).postDataJSON() as { body: string };
  expect(edit.body).toBe(`${body.body}!`);

  // Escape closes only the list.
  await box.pressSequentially("@zzzz");
  await expect(t.getByRole("listbox")).toContainText("No one by that name can be mentioned here");
  await box.press("Escape");
  await expect(t.getByRole("listbox")).toHaveCount(0);
  await expect(t).toBeVisible();
  await gctx.close();
  await ctx.close();
});

test("a refused mention shows the mentions message", async ({ page, state }) => {
  const path = fresh();
  await signInAccount(page, state.people.mod, state.password, path);
  await commentOn(page, page.locator("#headline"), "Refusal");
  await openPin(page, 1);
  await page.route("**/replies", (r) =>
    r.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "validation", message: "x", details: { mentions: ["user:x"] } },
      }),
    }),
  );
  await thread(page).getByRole("combobox", { name: "Reply" }).fill("@[user:nobody] hi");
  await thread(page).getByRole("button", { name: "Send" }).click();
  await expect(thread(page).locator(".entry.failed")).toContainText(
    "Someone you mentioned can’t be mentioned here.",
  );
});
