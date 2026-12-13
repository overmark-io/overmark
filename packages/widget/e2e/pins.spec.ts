import {
  collectErrors,
  commentOn,
  expect,
  expectPinAt,
  fresh,
  joinAsGuest,
  pageButton,
  panel,
  pin,
  pins,
  test,
  widget,
} from "./fixtures";

// Pins (widget design §6, §11.3 `pins`): placement, following, hiding, groups, clustering,
// late content.

test.describe("pins @cross", () => {
  test("a new pin survives a reload, a scroll and a resize, on its point", async ({
    page,
    state,
  }) => {
    const errors = collectErrors(page);
    await joinAsGuest(page, state, fresh(), "Pinner");
    const target = page.locator('[data-testid="hero-copy"]');
    await commentOn(page, target, "Pin me", { x: 40, y: 10 });
    const at = async () => {
      const b = await target.boundingBox();
      if (!b) throw new Error("no target");
      return { x: b.x + 40, y: b.y + 10 };
    };
    await expectPinAt(page, pins(page).first(), await at());
    await page.reload();
    await expect(pins(page)).toHaveCount(1);
    await expectPinAt(page, pins(page).first(), await at());
    await page.mouse.wheel(0, 120);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(100);
    await expectPinAt(page, pins(page).first(), await at());
    await page.setViewportSize({ width: 900, height: 700 });
    // The offset is a fraction of the box: on a new width the point is where the fraction says.
    await expect(pins(page).first()).toBeVisible();
    const b = await target.boundingBox();
    if (!b) throw new Error("no target");
    const p = await pins(page).first().boundingBox();
    if (!p) throw new Error("no pin");
    expect(p.x).toBeGreaterThanOrEqual(b.x - 1);
    expect(p.x).toBeLessThanOrEqual(b.x + b.width);
    expect(errors).toEqual([]);
  });

  test("seeded pins sit on their elements; not-found, page and other-version groups are listed", async ({
    page,
    state,
  }) => {
    await joinAsGuest(page, state, "/plain", "Looker");
    const head = await page.locator("#headline").boundingBox();
    if (!head) throw new Error("no headline");
    await expectPinAt(page, pin(page, 1), {
      x: head.x + 0.3 * head.width,
      y: head.y + 0.5 * head.height,
    });
    await pageButton(page).click();
    await expect(panel(page)).toContainText("Not found on the page");
    await expect(panel(page)).toContainText("This was on a banner that is gone now.");
    await expect(panel(page)).toContainText("Page comments");
    await expect(panel(page)).toContainText("Other versions of this page");
    await expect(panel(page)).toContainText("?v=2");
    // A resolved thread is hidden until "Show resolved".
    await expect(panel(page)).not.toContainText("1 kg bags");
    await panel(page).getByRole("switch", { name: "Show resolved" }).check();
    await expect(panel(page)).toContainText("1 kg bags");
  });

  test("follows a nested scroller and hides when scrolled out of it", async ({ page, state }) => {
    await joinAsGuest(page, state, "/long", "Scroller");
    const item = page.locator('[data-testid="item-12"]');
    // "Item 12 has a typo." is the third thread on /long.
    const p = pin(page, 3);
    await item.scrollIntoViewIfNeeded();
    const b = await item.boundingBox();
    if (!b) throw new Error("no item");
    await expectPinAt(page, p, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    await page.locator("#scroller").evaluate((el) => {
      el.scrollTop = 2000;
    });
    await expect(p).toBeHidden();
  });

  test("hides under the fixed header", async ({ page, state }) => {
    await joinAsGuest(page, state, "/long", "Header");
    const p = pin(page, 3);
    await page.locator('[data-testid="item-12"]').scrollIntoViewIfNeeded();
    await expect(p).toBeVisible();
    // Scroll the page so the item sits under the 56 px fixed header.
    const top = await page
      .locator('[data-testid="item-12"]')
      .evaluate((el) => el.getBoundingClientRect().top);
    await page.evaluate((dy) => scrollBy(0, dy), top - 20);
    await expect(p).toBeHidden();
  });

  test("four pins within 20 px cluster into one badge that lists them", async ({ page, state }) => {
    await joinAsGuest(page, state, "/long", "Cluster");
    await page.locator("#cluster").scrollIntoViewIfNeeded();
    const badge = widget(page).locator(".cluster");
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText("4");
    await badge.click();
    const list = widget(page).locator(".cluster-list");
    await expect(list.locator(".row")).toHaveCount(4);
    await list.locator(".row").first().click();
    await expect(widget(page).locator(".thread")).toContainText("Cluster comment 1.");
  });

  test("content rendered 400 ms late attaches", async ({ page, state }) => {
    await joinAsGuest(page, state, "/spa/a", "Late");
    await expect(pins(page)).toHaveCount(1);
    const late = await page.locator("#late").boundingBox();
    if (!late) throw new Error("no late");
    await expectPinAt(page, pins(page).first(), {
      x: late.x + late.width / 2,
      y: late.y + late.height / 2,
    });
  });

  test("an element removed from the page moves its thread to the detached list", async ({
    page,
    state,
  }) => {
    await joinAsGuest(page, state, fresh(), "Remover");
    await commentOn(page, page.locator('[data-testid="bean-3"]'), "About Cerrado");
    await expect(pins(page)).toHaveCount(1);
    await page.reload();
    await expect(pins(page)).toHaveCount(1);
    await page.evaluate(() => document.querySelector('[data-testid="bean-3"]')?.remove());
    await expect(pins(page)).toHaveCount(0);
    await pageButton(page).click();
    await expect(panel(page)).toContainText("Not found on the page");
    await expect(panel(page)).toContainText("About Cerrado");
  });
});
