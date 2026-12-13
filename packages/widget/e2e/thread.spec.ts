import {
  commentOn,
  composer,
  expect,
  fresh,
  joinAsGuest,
  openPin,
  pins,
  signInAccount,
  test,
  thread,
  widget,
} from "./fixtures";

// Threads (widget design §7, §11.3 `thread`): reply, edit, delete, status, assign, follow as a
// moderator; controls absent for a reporter on others' threads; optimistic failure paths.

test("moderator replies, edits, resolves, reopens, assigns, follows and deletes", async ({
  browser,
  state,
}) => {
  const path = fresh();
  const guest = await browser.newContext();
  const g = await guest.newPage();
  await joinAsGuest(g, state, path, "Thread Guest");
  await commentOn(g, g.locator("#headline"), "Please shorten the headline");

  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await signInAccount(page, state.people.mod, state.password, path);
  await expect(pins(page)).toHaveCount(1);
  await openPin(page, 1);
  const t = thread(page);
  // The guest is marked as a guest.
  await expect(t.locator(".entry").first()).toContainText("Thread Guest");
  await expect(t.locator(".entry").first().locator(".chip")).toHaveText("Guest");

  // Reply
  await t.getByRole("combobox", { name: "Reply" }).fill("On it.");
  await t.getByRole("button", { name: "Send" }).click();
  await expect(t.locator(".entry")).toHaveCount(2);
  await expect(t.locator(".entry").nth(1)).toContainText("On it.");

  // Edit the reply
  await t.locator(".entry").nth(1).getByRole("button", { name: "More actions" }).click();
  await widget(page).getByRole("menuitem", { name: "Edit" }).click();
  await t.locator(".editor textarea").fill("On it, today.");
  await t.getByRole("button", { name: "Save" }).click();
  await expect(t.locator(".entry").nth(1)).toContainText("On it, today.");
  await expect(t.locator(".entry").nth(1)).toContainText("(edited)");

  // Status: resolve, reopen, in progress through the menu
  // The label changes at once, but the status controls ignore clicks while their request is in
  // flight (aria-busy, one request per control, §7.3): wait for each to settle (CI run
  // 44772681406 clicked "Status: open" during the reopen request and the menu never opened).
  const settled = () => expect(t.locator(".thread-head [aria-busy]")).toHaveCount(0);
  await t.getByRole("button", { name: "Resolve" }).click();
  await expect(t.getByRole("button", { name: "Status: resolved" })).toBeVisible();
  await settled();
  await t.getByRole("button", { name: "Reopen" }).click();
  await expect(t.getByRole("button", { name: "Status: open" })).toBeVisible();
  await settled();
  await t.getByRole("button", { name: "Status: open" }).click();
  await widget(page).getByRole("menuitem", { name: "In progress" }).click();
  await expect(t.getByRole("button", { name: "Status: in progress" })).toBeVisible();
  await expect(pins(page).first()).toHaveClass(/s-in_progress/);
  await settled();

  // Assign to self
  await t.getByRole("button", { name: "Assign" }).click();
  await widget(page).getByRole("menuitem", { name: "Mo Moderator" }).click();
  await expect(t.getByRole("button", { name: "Assigned to Mo Moderator" })).toBeVisible();
  await settled();

  // Follow toggle (the moderator follows by replying; unfollow, then follow again)
  const follow = t.getByRole("button", { name: /follow thread/i });
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  await follow.click();
  await expect(t.getByRole("button", { name: "Follow thread" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await settled();
  await t.getByRole("button", { name: "Follow thread" }).click();
  await expect(t.getByRole("button", { name: "Unfollow thread" })).toBeVisible();

  // Delete the reply, then the thread
  await t.locator(".entry").nth(1).getByRole("button", { name: "More actions" }).click();
  await widget(page).getByRole("menuitem", { name: "Delete" }).click();
  await t.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(t.locator(".entry")).toHaveCount(1);
  await t.locator(".entry").first().getByRole("button", { name: "More actions" }).click();
  await widget(page).getByRole("menuitem", { name: "Delete" }).click();
  await expect(t).toContainText("Delete this comment and its replies?");
  await t.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(thread(page)).toHaveCount(0);
  await expect(pins(page)).toHaveCount(0);
  await guest.close();
  await ctx.close();
});

test("a reporter sees no manage controls on someone else's thread", async ({ page, state }) => {
  await signInAccount(page, state.people.reporter, state.password, "/plain");
  // Thread 2 was written by the moderator.
  await openPin(page, 2);
  const t = thread(page);
  await expect(t.getByRole("button", { name: /^Status:/ })).toHaveCount(0);
  await expect(t.locator(".status-badge")).toHaveText("In progress");
  await expect(t.getByRole("button", { name: "Resolve" })).toHaveCount(0);
  await expect(t.getByRole("button", { name: /^Assign/ })).toHaveCount(0);
  await expect(
    t.locator(".entry").first().getByRole("button", { name: "More actions" }),
  ).toHaveCount(0);
  await expect(t.getByRole("combobox", { name: "Reply" })).toBeVisible();
});

test("optimistic failures: a 500 rolls back status, keeps a reply as Not sent, and a new comment as Not sent", async ({
  page,
  state,
}) => {
  const path = fresh();
  await signInAccount(page, state.people.mod, state.password, path);
  await commentOn(page, page.locator("#headline"), "Failure paths");
  await openPin(page, 1);
  const t = thread(page);

  await page.route("**/api/v1/w/*/comments/*", (r) =>
    r.request().method() === "PATCH" ? r.fulfill({ status: 500, body: "{}" }) : r.fallback(),
  );
  await t.getByRole("button", { name: "Resolve" }).click();
  await expect(t.getByRole("alert")).toContainText("Couldn’t reach Overmark. Try again.");
  await expect(t.getByRole("button", { name: "Status: open" })).toBeVisible();

  await page.route("**/api/v1/w/*/comments/*/replies", (r) =>
    r.fulfill({ status: 500, body: "{}" }),
  );
  await t.getByRole("combobox", { name: "Reply" }).fill("This will fail");
  await t.getByRole("button", { name: "Send" }).click();
  await expect(t.locator(".entry.failed")).toContainText("Not sent");
  await page.unroute("**/api/v1/w/*/comments/*/replies");
  await t.locator(".entry.failed").getByRole("button", { name: "Retry" }).click();
  await expect(t.locator(".entry.failed")).toHaveCount(0);
  await expect(t.locator(".entry")).toHaveCount(2);
  await t.getByRole("button", { name: "Close" }).click();

  await page.route("**/api/v1/w/*/comments", (r) =>
    r.request().method() === "POST" ? r.fulfill({ status: 500, body: "{}" }) : r.fallback(),
  );
  await commentOn(page, page.locator('[data-testid="bean-1"]'), "Lost in transit");
  await expect(widget(page).locator(".pin.s-failed")).toBeVisible();
  await widget(page).locator(".pin.s-failed").click();
  await expect(composer(page)).toHaveCount(0);
});
