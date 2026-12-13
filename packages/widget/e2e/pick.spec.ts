import {
  commentButton,
  commentOn,
  composer,
  composerField,
  expect,
  expectPinAt,
  fresh,
  joinAsGuest,
  pins,
  test,
  widget,
} from "./fixtures";

// Pick mode (widget design §5.1, §11.3 `pick`).

test.describe("pick @cross", () => {
  test("outline follows the pointer; a click selects and the page never sees it", async ({
    page,
    state,
  }) => {
    await joinAsGuest(page, state, fresh(), "Picker");
    await page.evaluate(() => {
      const w = window as unknown as { __clicks: number; __down: number };
      w.__clicks = 0;
      w.__down = 0;
      document.addEventListener("click", () => w.__clicks++);
      document
        .querySelector('[data-testid="subscribe"]')
        ?.addEventListener("pointerdown", () => w.__down++);
    });
    await commentButton(page).click();
    const outline = widget(page).locator(".pick-outline");
    const head = await page.locator("#headline").boundingBox();
    if (!head) throw new Error("no headline");
    await page.mouse.move(head.x + 20, head.y + 10);
    await expect(outline).toBeVisible();
    await expect(widget(page).locator(".pick-chip")).toContainText("h1");
    const box = await outline.boundingBox();
    expect(Math.abs((box?.width ?? 0) - head.width)).toBeLessThan(3);

    const btn = await page.locator('[data-testid="subscribe"]').boundingBox();
    if (!btn) throw new Error("no button");
    await page.mouse.move(btn.x + 10, btn.y + 10);
    await expect(widget(page).locator(".pick-chip")).toContainText("button");
    await page.mouse.click(btn.x + 10, btn.y + 10);
    await expect(composer(page)).toBeVisible();
    const seen = await page.evaluate(() => {
      const w = window as unknown as { __clicks: number; __down: number };
      return { clicks: w.__clicks, down: w.__down };
    });
    expect(seen).toEqual({ clicks: 0, down: 0 });
  });

  test("Escape cancels and returns focus to the Comment button", async ({ page, state }) => {
    await joinAsGuest(page, state, fresh(), "Escaper");
    await commentButton(page).click();
    await expect(widget(page).locator(".hintbar")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(widget(page).locator(".hintbar")).toHaveCount(0);
    await expect(widget(page).locator(".pick-overlay")).toHaveCount(0);
    await expect(commentButton(page)).toBeFocused();
  });

  test("keyboard pick: Tab to an element, Enter selects it; Enter with nothing is the whole page", async ({
    page,
    state,
  }) => {
    const path = fresh();
    await joinAsGuest(page, state, path, "Keys");
    await commentButton(page).click();
    // Focus a page element, as Tab would; the outline follows `document.activeElement`.
    await page.locator('[data-testid="subscribe"]').focus();
    await expect(widget(page).locator(".pick-chip")).toContainText("button");
    await page.keyboard.press("Enter");
    await expect(composerField(page)).toBeFocused();
    await composerField(page).fill("Keyboard pick");
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
    await expect(pins(page)).toHaveCount(1);
    const btn = await page.locator('[data-testid="subscribe"]').boundingBox();
    if (!btn) throw new Error("no button");
    // Keyboard pick: the centre of the element.
    await expectPinAt(page, pins(page).first(), {
      x: btn.x + btn.width / 2,
      y: btn.y + btn.height / 2,
    });

    await commentButton(page).click();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await widget(page).getByRole("button", { name: "Whole page" }).click();
    await expect(composer(page)).toContainText("Comment on the whole page");
    await composerField(page).fill("About the whole page");
    await composer(page).getByRole("button", { name: "Comment", exact: true }).click();
    await widget(page)
      .getByRole("button", { name: /^Comments on this page/ })
      .click();
    await expect(widget(page).locator(".panel")).toContainText("Page comments");
    await expect(widget(page).locator(".panel")).toContainText("About the whole page");
  });

  test("fixed and sticky targets keep their pins on scroll", async ({ page, state }) => {
    await joinAsGuest(page, state, fresh("long"), "Sticky");
    await commentOn(page, page.locator("header.fixed"), "On the fixed header", { x: 300, y: 20 });
    await expect(pins(page)).toHaveCount(1);
    const head = await page.locator("header.fixed").boundingBox();
    if (!head) throw new Error("no header");
    const point = { x: head.x + 300, y: head.y + 20 };
    await expectPinAt(page, pins(page).first(), point);
    await page.mouse.wheel(0, 900);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(800);
    await expectPinAt(page, pins(page).first(), point);
  });

  test("an iframe is picked as the <iframe>", async ({ page, state }) => {
    await joinAsGuest(page, state, fresh("iframe"), "Framer");
    const frame = page.locator("iframe").first();
    await commentButton(page).click();
    const box = await frame.boundingBox();
    if (!box) throw new Error("no frame");
    await page.mouse.move(box.x + 50, box.y + 50);
    await expect(widget(page).locator(".pick-chip")).toContainText("iframe");
    await page.mouse.click(box.x + 50, box.y + 50);
    await expect(composer(page)).toBeVisible();
  });
});
