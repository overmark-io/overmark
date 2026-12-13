import {
  commentOn,
  expect,
  fresh,
  inboxButton,
  joinAsGuest,
  openPin,
  panel,
  pins,
  signInAccount,
  test,
  thread,
  widget,
} from "./fixtures";

// Inbox (widget design §8, §11.3 `inbox`): counts, the three lists, mark read on open, jumps,
// and the background request budget.

test("the guest's unread badge, Mine and Mentions, opening clears it, and jumps", async ({
  browser,
  state,
}) => {
  const path = fresh();
  const other = fresh();
  const name = `Inbox ${path.slice(-6)}`;
  const gctx = await browser.newContext();
  const g = await gctx.newPage();
  await joinAsGuest(g, state, path, name);
  await commentOn(g, g.locator("#headline"), "Inbox thread");
  // A second thread on another page, to jump to.
  await g.goto(other);
  await commentOn(g, g.locator('[data-testid="bean-2"]'), "On another page");
  await g.goto(path);
  await expect(pins(g)).toHaveCount(1);

  // The moderator replies with a mention of the guest, resolves and reopens.
  const mctx = await browser.newContext();
  const m = await mctx.newPage();
  await signInAccount(m, state.people.mod, state.password, path);
  await openPin(m, 1);
  const box = thread(m).getByRole("combobox", { name: "Reply" });
  await box.click();
  await box.pressSequentially(`Noted @${name}`);
  await expect(thread(m).getByRole("option", { name })).toBeVisible();
  await box.press("Enter");
  await thread(m).getByRole("button", { name: "Send" }).click();
  await expect(thread(m).locator(".entry")).toHaveCount(2);
  await thread(m).getByRole("button", { name: "Resolve" }).click();
  await expect(thread(m).getByRole("button", { name: "Reopen" })).toBeVisible();
  await thread(m).getByRole("button", { name: "Reopen" }).click();
  await expect(thread(m).getByRole("button", { name: "Status: open" })).toBeVisible();

  // The guest: the badge appears (the tab becoming visible after a while, or a reload).
  await g.reload();
  await expect(widget(g).locator(".toolbar .badge")).toHaveText("1");
  await expect(inboxButton(g)).toHaveAccessibleName("Inbox, 1 unread");
  await inboxButton(g).click();
  const p = panel(g);
  await expect(p.getByRole("tab", { name: /Mine/ })).toContainText("1");
  await expect(p.getByRole("tab", { name: /Mentions/ })).toContainText("1");
  await expect(p.locator(".row").filter({ hasText: "Inbox thread" })).toBeVisible();
  await p.getByRole("tab", { name: /Mentions/ }).click();
  const row = p.locator(".row").filter({ hasText: "Inbox thread" });
  await expect(row.locator(".unread-dot")).toHaveCount(1);
  // One unread treatment (restyle design §3.1): a 6 px dot in the unread colour, the body at 600
  // in the ink; the count on the tab is neutral.
  const look = await row.evaluate((r) => {
    const root = r.closest(".root") as HTMLElement;
    const probe = (v: string) => {
      const s = document.createElement("span");
      s.style.setProperty("color", `var(${v})`);
      root.appendChild(s);
      const c = getComputedStyle(s).color;
      s.remove();
      return c;
    };
    const body = getComputedStyle(r.querySelector(".row-body") as Element);
    const dot = r.querySelector(".unread-dot") as HTMLElement;
    return {
      unreadRow: r.classList.contains("is-unread"),
      weight: body.fontWeight,
      ink: body.color === probe("--om-fg"),
      dot: getComputedStyle(dot).backgroundColor === probe("--om-unread"),
      dotSize: dot.getBoundingClientRect().width,
    };
  });
  expect(look).toEqual({ unreadRow: true, weight: "600", ink: true, dot: true, dotSize: 6 });
  await row.click();
  await expect(thread(g)).toContainText(`Noted @${name}`);
  await expect(widget(g).locator(".toolbar .badge")).toHaveCount(0, { timeout: 8000 });

  // Jump to another page: the thread opens there.
  await thread(g).getByRole("button", { name: "Close" }).click();
  await p.getByRole("tab", { name: /Mine/ }).click();
  const away = p.locator("a.row").filter({ hasText: "On another page" });
  await expect(away).toHaveAttribute("href", new RegExp(`${other}$`));
  await away.click();
  await g.waitForURL(new RegExp(`${other}$`));
  await expect(thread(g)).toContainText("On another page");
  await gctx.close();
  await mctx.close();
});

test("background requests stay within the budget over 5 idle minutes", async ({ page, state }) => {
  await page.clock.install();
  const path = fresh();
  await joinAsGuest(page, state, path, "Idle Guest");
  await expect(inboxButton(page)).toHaveAccessibleName(/^Inbox, \d+ unread$/);
  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/w/")) calls.push(r.url());
  });
  // Five minutes with no input: at most three background requests (§12 part B, done 5).
  await page.clock.runFor(5 * 60_000);
  expect(calls.length).toBeLessThanOrEqual(3);
  // Ten more idle minutes: none at all once input is older than 10 minutes.
  calls.length = 0;
  await page.clock.runFor(10 * 60_000);
  const late = calls.length;
  calls.length = 0;
  await page.clock.runFor(10 * 60_000);
  expect(calls.length).toBe(0);
  expect(late).toBeLessThanOrEqual(5);
});
