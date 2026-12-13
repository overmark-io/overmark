import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, signIn, test } from "./fixtures";

// The part C end-to-end story in one browser (dashboard design §12 "Done when"): a guest
// comments through the widget on the demo host page and it appears in the dashboard; a
// moderator filters by status and page, opens it, replies with a mention, assigns and resolves,
// and "Open on site" opens the site at the pin; the mentioned reporter sees it unread under
// Mentions, opens it and the count clears. Screenshots go to OVERMARK_WALK_DIR when set.

const shots = process.env.OVERMARK_WALK_DIR ?? null;
async function shot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  // Entry transitions (widget toolbar, popovers) finish first.
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const w = (page: Page) => page.locator("[data-overmark] .root");

test("guest → moderator → reporter, through the widget and the dashboard", async ({
  browser,
  state,
}, info) => {
  test.skip(info.project.name !== "chromium", "one desktop walk");
  test.slow();
  const path = `/p/plain/walk-${randomBytes(4).toString("hex")}`;
  const text = `Walkthrough: the headline overlaps the logo ${randomBytes(2).toString("hex")}`;

  // 1. A guest comments through the widget on the host page.
  const guestCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const g = await guestCtx.newPage();
  await g.goto(`${state.host}${path}#overmark-invite=${state.invites.reporter}`);
  await w(g).getByLabel("Your name").fill("Walk Guest");
  await w(g).getByRole("button", { name: "Start commenting" }).click();
  await w(g).getByRole("button", { name: "Comment on this page" }).click();
  const box = await g.locator("#headline").boundingBox();
  if (!box) throw new Error("no headline");
  await g.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await g.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await w(g).locator(".composer textarea").fill(text);
  await w(g).locator(".composer").getByRole("button", { name: "Comment", exact: true }).click();
  await expect(w(g).locator(".composer")).toHaveCount(0);
  await expect(w(g).locator(".pin[data-pin]")).toHaveCount(1);
  await shot(g, "01-guest-commented-in-widget");
  await guestCtx.close();

  // 2. The moderator finds it: status Open, page filter, opens it.
  const modCtx = await browser.newContext({
    baseURL: state.instance,
    viewport: { width: 1440, height: 900 },
  });
  const m = await modCtx.newPage();
  await signIn(m, state.people.mod, state.password);
  await m.goto(`/p/${state.projects.shop.id}/comments`);
  await m
    .getByRole("group", { name: /^Status/ })
    .getByRole("button", { name: /^Open,/ })
    .click();
  await m.getByRole("textbox", { name: "Page" }).fill(path);
  await m.getByRole("textbox", { name: "Page" }).press("Enter");
  const rows = m.getByRole("list", { name: "Comments" }).getByRole("listitem");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(text);
  await expect(rows.first()).toContainText("Walk Guest");
  await expect(rows.first().getByText("Guest", { exact: true })).toBeVisible();
  await shot(m, "02-moderator-filtered-list");
  await rows.first().getByRole("link").click();
  const t = m.getByRole("region", { name: "Thread" });
  await expect(t.getByText(text)).toBeVisible();

  // Reply with a mention of the reporter.
  const field = t.getByRole("combobox", { name: "Reply" });
  await field.fill("Thanks. @Rit");
  await m.getByRole("option", { name: /Rita Reporter/ }).click();
  await field.pressSequentially("can you confirm on your phone?");
  await t.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(t.getByRole("list", { name: "Replies" })).toContainText(
    "Thanks. @Rita Reporter can you confirm on your phone?",
  );

  // Assign to oneself, then resolve.
  await t.getByRole("button", { name: "Assign" }).click();
  const picker = m.getByRole("dialog", { name: "Assign to" });
  await picker.getByRole("combobox", { name: "Assign to" }).fill("Mo");
  await picker.getByRole("option", { name: /Mo Moderator/ }).click();
  await expect(t.getByRole("button", { name: "Assigned to Mo Moderator, change" })).toBeVisible();
  await t.getByRole("button", { name: "Resolve" }).click();
  await expect(t.getByRole("button", { name: /^Status: Resolved/ })).toBeVisible();
  // Resolved leaves the Open filter's list on the next refetch; the thread stays open.
  await shot(m, "03-moderator-thread-replied-assigned-resolved");

  // Open on site: the widget opens at the pin (the moderator signs in to the widget first).
  const site = await modCtx.newPage();
  await site.goto(`${state.host}${path}`);
  await site.evaluate(() => (window as unknown as { Overmark: { open(): void } }).Overmark.open());
  const [popup] = await Promise.all([
    site.waitForEvent("popup"),
    w(site).getByRole("button", { name: "Sign in with Overmark" }).click(),
  ]);
  // The hand-off page closes itself 50 ms after Continue: listen before the click.
  const closed = popup.waitForEvent("close");
  await popup.getByRole("button", { name: "Continue" }).click();
  await closed;
  // Signed in once this page has redeemed the popup's code and stored the token (not before).
  await expect(w(site).getByRole("button", { name: "Comment on this page" })).toBeVisible();
  await site.close();
  const [opened] = await Promise.all([
    modCtx.waitForEvent("page"),
    t.getByRole("button", { name: "Open on site" }).click(),
  ]);
  await opened.waitForLoadState();
  expect(opened.url()).toBe(`${state.host}${path}`);
  const id = m.url().split("/comments/")[1]?.split("?")[0] ?? "";
  await expect(w(opened).locator(".thread")).toContainText(text);
  // Resolved threads draw their pin only with "show resolved"; the thread opens docked then.
  await shot(opened, "04-open-on-site-widget-thread");
  await opened.close();
  await modCtx.close();
  expect(id).not.toBe("");

  // 3. The reporter sees it unread under Mentions, opens it, the count clears.
  const repCtx = await browser.newContext({
    baseURL: state.instance,
    viewport: { width: 1440, height: 900 },
  });
  const r = await repCtx.newPage();
  await signIn(r, state.people.reporter, state.password);
  await r.goto("/inbox?list=mentions&unread=1");
  const mentionsTab = r.getByRole("tab", { name: /^Mentions/ });
  // The counts arrive after the list: wait for the tab to carry its unread number.
  await expect(mentionsTab).toHaveAccessibleName(/^Mentions, \d+\+? unread$/);
  const before = Number(
    (await mentionsTab.getAttribute("aria-label"))?.match(/(\d+)\+? unread/)?.[1],
  );
  expect(before).toBeGreaterThan(0);
  const row = r.locator(`li[data-id="${id}"]`);
  await expect(row).toBeVisible();
  await expect(row.locator(".unread-dot")).toHaveCount(1);
  await shot(r, "05-reporter-inbox-mention-unread");
  await row.getByRole("link").click();
  await expect(r.getByRole("region", { name: "Thread" }).getByText(text)).toBeVisible();
  // "99+" stays "99+" while 100 or more are unread.
  await expect(mentionsTab).toHaveAccessibleName(
    before >= 99
      ? /^Mentions, 9\d\+? unread$/
      : before - 1 > 0
        ? `Mentions, ${before - 1} unread`
        : "Mentions",
  );
  await shot(r, "06-reporter-opened-count-cleared");
  await repCtx.close();
});
