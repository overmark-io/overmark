import {
  collectErrors,
  commentOn,
  composerField,
  expect,
  expectPinAt,
  fresh,
  joinAsGuest,
  openPin,
  pageButton,
  panel,
  pins,
  test,
  thread,
  widget,
} from "./fixtures";

// Hostile, right-to-left and CSP pages (widget design §3.3–§3.5, §11.3 `hostile`, `rtl`, `csp`).

/** Geometry once entry animations have finished (all are 160 ms or less). */
const geometry = (sel: string) => async (page: import("@playwright/test").Page) =>
  widget(page)
    .locator(sel)
    .first()
    .evaluate(async (el) => {
      await Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {})));
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        w: r.width,
        h: r.height,
        right: innerWidth - r.right,
        bottom: innerHeight - r.bottom,
        font: cs.fontSize,
        bg: cs.backgroundColor,
      };
    });

test.describe("hostile @cross", () => {
  test("toolbar, panel and pins match /plain; typing works; page handlers never fire", async ({
    browser,
    state,
  }) => {
    const plainCtx = await browser.newContext();
    const plain = await plainCtx.newPage();
    await joinAsGuest(plain, state, fresh(), "Plain");
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const errors = collectErrors(page);
    await joinAsGuest(page, state, fresh("hostile"), "Hostile");

    expect(await geometry(".toolbar")(page)).toEqual(await geometry(".toolbar")(plain));
    await pageButton(page).click();
    await pageButton(plain).click();
    expect(await geometry(".panel")(page)).toEqual(await geometry(".panel")(plain));
    await pageButton(page).click();

    const before = await page.evaluate(() => {
      const w = window as unknown as { __pageKeys: number; __pageClicks?: number };
      return { keys: w.__pageKeys, clicks: w.__pageClicks ?? 0 };
    });
    await commentOn(page, page.locator("#headline"), "Typed on a hostile page");
    const after = await page.evaluate(() => {
      const w = window as unknown as { __pageKeys: number; __pageClicks?: number };
      return { keys: w.__pageKeys, clicks: w.__pageClicks ?? 0 };
    });
    expect(after).toEqual(before);
    await expect(pins(page)).toHaveCount(1);
    const pinBox = await pins(page).first().boundingBox();
    expect(Math.round(pinBox?.width ?? 0)).toBe(26);
    await openPin(page, 1);
    // toJSON patches on Array and String did not corrupt the request.
    await expect(thread(page)).toContainText("Typed on a hostile page");
    expect(errors).toEqual([]);
    await plainCtx.close();
    await ctx.close();
  });
});

test.describe("rtl @cross", () => {
  test("docks left; pins correct; Arabic bodies render right to left", async ({ page, state }) => {
    await joinAsGuest(page, state, "/rtl", "RTL");
    const tb = await widget(page).locator(".toolbar").boundingBox();
    expect(tb?.x).toBe(16);
    const h1 = await page.locator("h1").boundingBox();
    if (!h1) throw new Error("no h1");
    await expectPinAt(page, pins(page).first(), {
      x: h1.x + h1.width / 2,
      y: h1.y + h1.height / 2,
    });
    await openPin(page, 1);
    const body = thread(page).locator(".entry .body").first();
    await expect(body).toHaveAttribute("dir", "auto");
    expect(await body.evaluate((el) => getComputedStyle(el).direction)).toBe("rtl");
  });
});

test.describe("csp @cross", () => {
  test("the /csp page opens, signs a guest in and comments; the only violation is the screenshot's one data: image", async ({
    page,
    state,
  }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __csp: string[] };
      w.__csp = [];
      document.addEventListener("securitypolicyviolation", (e) =>
        w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`),
      );
    });
    const path = fresh("csp");
    await joinAsGuest(page, state, path, "CSP");
    await commentOn(page, page.locator("#headline"), "Under a strict policy");
    await expect(pins(page)).toHaveCount(1);
    await pageButton(page).click();
    await expect(panel(page)).toContainText("Under a strict policy");
    // Screenshots design §4.5, §10.4: without `img-src data:` the capture tries once and the page
    // reports exactly that one `data:` image; nothing else (Trusted Types, styles, connect).
    expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([
      "img-src data",
    ]);
    // The stylesheet applied (constructable stylesheet under `default-src 'none'`).
    const bg = await widget(page)
      .locator(".toolbar")
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).not.toBe("rgba(0, 0, 0, 0)");
  });
});

test("the composer keeps typed text intact on a hostile page (focus trap)", async ({
  page,
  state,
}) => {
  await joinAsGuest(page, state, fresh("hostile"), "Trap");
  await widget(page).getByRole("button", { name: "Comment on this page" }).click();
  await widget(page).getByRole("button", { name: "Whole page" }).click();
  await composerField(page).pressSequentially("abc");
  await expect(composerField(page)).toHaveValue("abc");
  await expect(composerField(page)).toBeFocused();
});
