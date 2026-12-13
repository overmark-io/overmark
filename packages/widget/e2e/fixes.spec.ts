import type { Locator, Page } from "@playwright/test";
import {
  commentButton,
  commentOn,
  composer,
  composerField,
  expect,
  fresh,
  joinAsGuest,
  openPin,
  pageButton,
  panel,
  pins,
  rest,
  signInAccount,
  test,
  thread,
  widget,
} from "./fixtures";

// Fixes from the widget review (.xano/docs/2026-11-16-widget-review.md, deviations C1–C14 of the
// widget design): each test failed before its fix.

const failPost = (page: Page) =>
  page.route("**/api/v1/w/*/comments", (r) =>
    r.request().method() === "POST" ? r.fulfill({ status: 500, body: "{}" }) : r.fallback(),
  );

/** Waits for a layer's entry transition (`@starting-style`), so boxes are measured at rest. */
const settled = (l: Locator) =>
  l.evaluate((el) =>
    Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => null))),
  );

const announced = (page: Page) => widget(page).locator("[aria-live]");

const inside = async (outer: Locator, inner: Locator) => {
  const o = await outer.boundingBox();
  const boxes = await inner.evaluateAll((els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, label: e.getAttribute("aria-label") };
    }),
  );
  if (!o) throw new Error("no outer box");
  return boxes.map((b) => ({
    label: b.label,
    inside:
      b.w > 0 &&
      b.x >= o.x - 0.5 &&
      b.y >= o.y - 0.5 &&
      b.x + b.w <= o.x + o.width + 0.5 &&
      b.y + b.h <= o.y + o.height + 0.5,
  }));
};

test.describe("H1: a new comment that fails to send", () => {
  test("element: the red pin opens a Not sent row with the text; Retry sends it, Discard drops it", async ({
    page,
    state,
  }) => {
    await joinAsGuest(page, state, fresh(), "Failing");
    await failPost(page);
    await commentOn(page, page.locator("#headline"), "Kept on failure");
    await expect(widget(page).locator(".pin.s-failed")).toBeVisible();
    await expect(announced(page)).toContainText("Comment not sent");
    await widget(page).locator(".pin.s-failed").click();
    const row = panel(page).locator(".row.local.failed");
    await expect(row).toContainText("Kept on failure");
    await expect(row).toContainText("Not sent · Couldn’t reach Overmark. Try again.");
    await expect(row.getByRole("button", { name: "Retry" })).toBeFocused();
    await page.unroute("**/api/v1/w/*/comments");
    await row.getByRole("button", { name: "Retry" }).click();
    await expect(panel(page).locator(".row.local")).toHaveCount(0);
    await expect(pins(page)).toHaveCount(1);
    await expect(panel(page).locator(".row")).toContainText(["Kept on failure"]);

    // A second failure, discarded.
    await failPost(page);
    await commentOn(page, page.locator('[data-testid="bean-1"]'), "Drop me");
    await widget(page).locator(".pin.s-failed").click();
    await panel(page).locator(".row.local").getByRole("button", { name: "Discard" }).click();
    await expect(panel(page).locator(".row.local")).toHaveCount(0);
    await expect(widget(page).locator(".pin.s-failed")).toHaveCount(0);
  });

  test("whole page: the Not sent row appears on its own, and the draft is kept until it is sent", async ({
    page,
    state,
  }) => {
    await joinAsGuest(page, state, fresh(), "Whole");
    await failPost(page);
    await commentButton(page).click();
    await widget(page).getByRole("button", { name: "Whole page", exact: true }).click();
    await composerField(page).fill("The whole page text");
    await composer(page).getByRole("button", { name: "Comment", exact: true }).click();
    const row = panel(page).locator(".row.local.failed");
    await expect(row).toContainText("The whole page text");
    await expect(row).toContainText("Not sent");
    await expect(announced(page)).toContainText("Comment not sent");
    // Reopening the composer still has the text.
    await commentButton(page).click();
    await widget(page).getByRole("button", { name: "Whole page", exact: true }).click();
    await expect(composerField(page)).toHaveValue("The whole page text");
    await composer(page).getByRole("button", { name: "Cancel" }).first().click();
    // Sent on retry: the row goes and the draft with it.
    await page.unroute("**/api/v1/w/*/comments");
    // The panel stayed open beside the composer.
    await expect(panel(page)).toBeVisible();
    await panel(page).locator(".row.local").getByRole("button", { name: "Retry" }).click();
    await expect(panel(page).locator(".row.local")).toHaveCount(0);
    await expect(panel(page)).toContainText("The whole page text");
    await commentButton(page).click();
    await widget(page).getByRole("button", { name: "Whole page", exact: true }).click();
    await expect(composerField(page)).toHaveValue("");
  });
});

for (const width of [820, 1440]) {
  test(`H2: every thread-header button lies inside the popover for an assigned thread (${width})`, async ({
    page,
    state,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await signInAccount(page, state.people.mod, state.password, "/plain");
    await openPin(page, 2);
    const t = thread(page);
    await expect(t.getByRole("button", { name: "Assigned to Mo Moderator" })).toBeVisible();
    const boxes = await inside(t, t.locator(".thread-head button"));
    expect(boxes.length).toBe(5);
    expect(boxes.filter((b) => !b.inside)).toEqual([]);
    await t.getByRole("button", { name: "Close" }).click();
    await expect(thread(page)).toHaveCount(0);
  });
}

test.describe("H3: on a phone, a page wider than the screen @cross", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("/long: the invite card and the toolbar are on screen, in the narrow layout", async ({
    page,
    state,
  }) => {
    await page.goto(`/long#overmark-invite=${state.invites.reporter}`);
    const card = widget(page).locator(".card");
    await expect(card).toBeVisible();
    await settled(card);
    // The document is wider than the screen (its table).
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeGreaterThan(900);
    const onScreen = async (l: Locator) => {
      const b = await l.boundingBox();
      const vv = await page.evaluate(() => [
        visualViewport?.width ?? 0,
        visualViewport?.height ?? 0,
      ]);
      expect(b).not.toBeNull();
      if (!b) return;
      expect(b.x).toBeGreaterThanOrEqual(-0.5);
      expect(b.y).toBeGreaterThanOrEqual(-0.5);
      expect(b.x + b.width).toBeLessThanOrEqual((vv[0] ?? 0) + 0.5);
      expect(b.y + b.height).toBeLessThanOrEqual((vv[1] ?? 0) + 0.5);
    };
    await onScreen(card);
    expect((await card.boundingBox())?.width).toBeLessThanOrEqual(390);
    await widget(page).getByLabel("Your name").fill("Phone");
    await widget(page).getByLabel("Your name").press("Enter");
    const toolbar = widget(page).locator(".toolbar");
    await expect(toolbar).toBeVisible();
    await settled(toolbar);
    await onScreen(toolbar);
    await expect(widget(page)).toHaveClass(/narrow/);
    // The panel is a bottom sheet the width of the screen.
    await pageButton(page).click();
    await settled(panel(page));
    await onScreen(panel(page));
    expect((await panel(page).boundingBox())?.width).toBeLessThanOrEqual(390.5);
  });
});

test("M1: an invite link opened on a page that is already open is taken, and leaves the address bar", async ({
  page,
  state,
}) => {
  await page.goto("/plain");
  await page.waitForTimeout(300);
  await page.goto(`/plain#overmark-invite=${state.invites.reporter}`);
  await expect(widget(page).getByLabel("Your name")).toBeVisible();
  expect(page.url()).not.toContain("overmark-invite");
});

test("M1: also when the widget is already running (signed out)", async ({ page, state }) => {
  await page.goto("/plain");
  await page.evaluate(() => (window as unknown as { Overmark: { open(): void } }).Overmark.open());
  await expect(widget(page).getByText("Comments by invitation")).toBeVisible();
  await page.evaluate((t) => {
    location.hash = `overmark-invite=${t}`;
  }, state.invites.reporter);
  await expect(widget(page).getByLabel("Your name")).toBeVisible();
  expect(page.url()).not.toContain("overmark-invite");
});

test("M2: a pin whose element is replaced comes back on a page that never stops changing", async ({
  page,
  state,
}) => {
  const path = fresh();
  await joinAsGuest(page, state, path, "Churn");
  await commentOn(page, page.locator("#headline"), "Churn");
  await page.reload();
  await expect(pins(page)).toHaveCount(1);
  await expect(pins(page).first()).toBeVisible();
  await page.evaluate(() => {
    const box = document.createElement("div");
    document.body.appendChild(box);
    setInterval(() => {
      box.textContent = `tick ${Date.now()}`;
    }, 100);
    const p = document.getElementById("headline");
    p?.replaceWith(p.cloneNode(true));
  });
  // Past the tracker's 1 s safety tick, which hides a pin whose element left the page; the
  // re-attachment must have happened while the page kept changing.
  await page.waitForTimeout(2000);
  await expect(pins(page).first()).toBeVisible({ timeout: 500 });
  const head = await page.locator("#headline").boundingBox();
  const p = await pins(page).first().boundingBox();
  expect(head && p && Math.abs(p.x - (head.x + 0.5 * head.width)) < head.width).toBe(true);
});

test("M3: the assignee menu works by keyboard, is not clipped, and Escape closes the menu first", async ({
  page,
  state,
}) => {
  await signInAccount(page, state.people.mod, state.password, "/plain");
  await openPin(page, 2);
  const t = thread(page);
  const assign = t.getByRole("button", { name: "Assigned to Mo Moderator" });
  await assign.focus();
  // People load after the menu opens: focus must still reach the first item.
  await page.route("**/api/v1/w/*/people*", async (r) => {
    await new Promise((res) => setTimeout(res, 400));
    await r.fallback();
  });
  await page.keyboard.press("Enter");
  const menu = widget(page).getByRole("menu");
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem").nth(1)).toBeFocused();
  // Every item is inside the visible part of the menu, and the menu inside the viewport.
  const vp = page.viewportSize();
  const mb = await menu.boundingBox();
  expect(mb && vp && mb.y + mb.height <= vp.height && mb.y >= 0).toBe(true);
  const scroll = await menu.evaluate((m) => m.scrollHeight - m.clientHeight);
  expect(scroll).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(t).toBeVisible();
  await expect(assign).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(thread(page)).toHaveCount(0);
});

test.describe("M3 at phone size", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("the assignee menu stays on screen, opening upwards when there is no room below", async ({
    page,
    state,
  }) => {
    await signInAccount(page, state.people.mod, state.password, "/plain");
    await openPin(page, 2);
    await thread(page).getByRole("button", { name: "Assigned to Mo Moderator" }).click();
    const menu = widget(page).getByRole("menu");
    await expect(menu.getByRole("menuitem").first()).toBeVisible();
    const mb = await menu.boundingBox();
    expect(mb).not.toBeNull();
    if (!mb) return;
    expect(mb.y).toBeGreaterThanOrEqual(0);
    expect(mb.y + mb.height).toBeLessThanOrEqual(844);
  });
});

test("M4: the loading toolbar shows at once after a trigger while /config is slow", async ({
  page,
}) => {
  await page.route("**/api/v1/w/*/config", async (r) => {
    await new Promise((res) => setTimeout(res, 2500));
    await r.fallback();
  });
  await page.goto("/plain");
  await page.locator("#report-bug").click();
  await expect(widget(page).locator(".toolbar[aria-busy=true]")).toContainText("Loading Overmark", {
    timeout: 1500,
  });
  await expect(widget(page).getByText("Comments by invitation")).toBeVisible({ timeout: 6000 });
});

test("M5: a /config that never answers says Can't reach Overmark, not the allowed-domains card", async ({
  page,
}) => {
  test.setTimeout(40_000);
  await page.route("**/api/v1/w/*/config", () => {});
  await page.goto("/plain");
  await page.locator("#report-bug").click();
  await expect(widget(page).getByText("Can’t reach Overmark")).toBeVisible({ timeout: 20_000 });
  await expect(widget(page).getByText("isn’t switched on")).toHaveCount(0);
  await expect(widget(page).getByRole("button", { name: "Retry" })).toBeVisible();
});

test.describe("M6 and L4 on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("Forget me is readable; touch targets are at least 44 px", async ({ page, state }) => {
    await joinAsGuest(page, state, fresh(), "Forget");
    await widget(page).getByRole("button", { name: "Account and more" }).click();
    await widget(page).getByRole("menuitem", { name: "Forget me on this browser" }).click();
    const forget = widget(page).getByRole("menuitem", { name: "Forget me", exact: true });
    await expect(forget).toBeVisible();
    const fits = await forget.evaluate((b) => b.scrollWidth <= b.clientWidth + 1);
    expect(fits).toBe(true);
    expect((await forget.boundingBox())?.width).toBeGreaterThan(60);
    await page.keyboard.press("Escape");
    // L4: panel tabs and inbox segments.
    await pageButton(page).click();
    await settled(panel(page));
    for (const tab of await panel(page).getByRole("tab").all())
      expect((await tab.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await panel(page).getByRole("tab", { name: /Inbox/ }).click();
    for (const seg of await panel(page).locator(".segment").all())
      expect((await seg.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  });

  test("L4: the reply field and the thread header's buttons are at least 44 px", async ({
    page,
    state,
  }) => {
    await signInAccount(page, state.people.mod, state.password, "/plain");
    await openPin(page, 2);
    const t = thread(page);
    await settled(t);
    expect(
      (await t.getByRole("combobox", { name: "Reply" }).boundingBox())?.height,
    ).toBeGreaterThanOrEqual(44);
    for (const b of await t.locator(".thread-head button").all()) {
      const box = await b.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.height).toBeGreaterThanOrEqual(44);
    }
  });
});

test("L1: with more than 60 pins on screen, a page modal hides all of them", async ({
  page,
  state,
}) => {
  test.setTimeout(60_000);
  const path = fresh("long");
  const owner = await rest(state, state.people.owner);
  const url = `${state.host}${path}`;
  for (let i = 1; i <= 40; i++) {
    for (const [x, y] of [
      [0.2, 0.5],
      [0.8, 0.5],
    ] as const) {
      await owner("POST", `/projects/${state.projects.shop.id}/comments`, {
        body: `Pin ${i}`,
        url,
        anchor: {
          selector: `[data-testid="item-${i}"]`,
          xpath: `//*[@data-testid="item-${i}"]`,
          textSnippet: `Item ${i}`,
          offsetX: x,
          offsetY: y,
        },
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 1800 });
  await joinAsGuest(page, state, path, "Many");
  // The scroller shows all 40 items, two pins each.
  await page.evaluate(() => {
    const s = document.getElementById("scroller");
    if (s) s.style.height = "1200px";
    window.scrollTo(0, 0);
  });
  await expect
    .poll(
      () =>
        pins(page).evaluateAll(
          (ps) => ps.filter((p) => getComputedStyle(p).visibility === "visible").length,
        ),
      { timeout: 15_000 },
    )
    .toBeGreaterThan(60);
  await page.evaluate(() => {
    const m = document.createElement("div");
    m.id = "page-modal";
    Object.assign(m.style, {
      position: "fixed",
      inset: "0",
      background: "rgba(0,0,0,.4)",
      zIndex: "100",
    });
    document.body.append(m);
  });
  await expect
    .poll(
      () =>
        pins(page).evaluateAll(
          (ps) => ps.filter((p) => getComputedStyle(p).visibility === "visible").length,
        ),
      { timeout: 5000 },
    )
    .toBe(0);
});

test("L2: with storage blocked, an invite link still signs a guest in", async ({
  browser,
  state,
}) => {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => {
    const blocked = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    for (const name of ["localStorage", "sessionStorage"])
      Object.defineProperty(window, name, { get: blocked, configurable: true });
  });
  const page = await ctx.newPage();
  await page.goto(`/plain#overmark-invite=${state.invites.reporter}`);
  await widget(page).getByLabel("Your name").fill("No storage");
  await widget(page).getByRole("button", { name: "Start commenting" }).click();
  await expect(commentButton(page)).toBeVisible();
  expect(page.url()).not.toContain("overmark-invite");
  await ctx.close();
});

test("L3: a sign-in popup cut off by the page's COOP leaves a line that names it", async ({
  page,
}) => {
  await page.goto("/plain");
  await page.evaluate(() => (window as unknown as { Overmark: { open(): void } }).Overmark.open());
  const button = widget(page).getByRole("button", { name: "Sign in with Overmark" });
  await expect(button).toBeVisible();
  // What `Cross-Origin-Opener-Policy: same-origin` does to the opener: the handle reads closed.
  await page.evaluate(() => {
    const open = window.open.bind(window);
    window.open = (...a: Parameters<typeof window.open>) => {
      const w = open(...a);
      w?.close();
      return w;
    };
  });
  await button.click();
  await expect(widget(page).locator(".card-error")).toContainText("Cross-Origin-Opener-Policy");
});

test.describe("L5 at phone size", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("the mention list in the reply box stays below the thread header", async ({
    page,
    state,
  }) => {
    // A short thread: the list is taller than the room above the reply field.
    const path = fresh();
    await signInAccount(page, state.people.mod, state.password, path);
    await commentButton(page).click();
    await widget(page).getByRole("button", { name: "Whole page", exact: true }).click();
    await composerField(page).fill("Short");
    await composer(page).getByRole("button", { name: "Comment", exact: true }).click();
    await pageButton(page).click();
    await panel(page).getByRole("button", { name: /Short/ }).click();
    const t = thread(page);
    await expect(t.locator(".skeleton-replies")).toHaveCount(0);
    await t.getByRole("combobox", { name: "Reply" }).fill("@");
    const list = t.locator(".mention-list");
    await expect(list.getByRole("option").first()).toBeVisible();
    const head = await t.locator(".thread-head").boundingBox();
    const lb = await list.boundingBox();
    expect(head && lb && lb.y >= head.y + head.height - 0.5).toBe(true);
    await t.getByRole("button", { name: "Close" }).click();
    await expect(thread(page)).toHaveCount(0);
  });
});

test("L7: a second tab keeps its composer text when the first tab forgets the session", async ({
  browser,
  state,
}) => {
  const ctx = await browser.newContext();
  const a = await ctx.newPage();
  const path = fresh();
  await joinAsGuest(a, state, path, "Two tabs");
  const b = await ctx.newPage();
  await b.goto(path);
  await expect(commentButton(b)).toBeVisible();
  await commentButton(b).click();
  await widget(b).getByRole("button", { name: "Whole page", exact: true }).click();
  await composerField(b).fill("Half-written");
  await widget(a).getByRole("button", { name: "Account and more" }).click();
  await widget(a).getByRole("menuitem", { name: "Forget me on this browser" }).click();
  await widget(a).getByRole("menuitem", { name: "Forget me", exact: true }).click();
  await expect(widget(b).locator(".composer")).toContainText(
    "You’re signed out. Your text is kept.",
  );
  await expect(composerField(b)).toHaveValue("Half-written");
  await ctx.close();
});

test("L11: the demo's theme switch is a cookie, so seeded pins stay on this page", async ({
  page,
  state,
}) => {
  await page.goto("/plain?theme=dark");
  expect(new URL(page.url()).search).toBe("");
  expect(await page.locator("[data-overmark]").count()).toBe(0);
  expect(await page.locator("script[data-theme=dark]").count()).toBe(1);
  await joinAsGuest(page, state, "/plain", "Dark");
  await pageButton(page).click();
  await expect(panel(page).locator(".group-title").first()).toHaveText("On this page");
  await page.goto("/plain?theme=auto");
  expect(await page.locator("script[data-theme]").count()).toBe(0);
});

test("SA9: thread link opens the thread at its pin, and leaves the address bar", async ({
  page,
  state,
}) => {
  await signInAccount(page, state.people.mod, state.password);
  const id = state.comments.headline;
  await page.goto(`/plain#overmark-thread=${id}`);
  await expect(thread(page)).toBeVisible();
  await expect(thread(page)).toContainText("The headline wraps awkwardly");
  // At its pin: the selected pin is the headline's, and the thread is not docked to the panel.
  await expect(widget(page).locator(`.pin[data-pin="${id}"]`)).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  expect(page.url()).not.toContain("overmark-thread");
  expect(page.url()).toMatch(/\/plain$/);

  // An id this session cannot see opens nothing and says so.
  await page.goto("/plain#overmark-thread=c_doesnotexist000");
  await expect(widget(page).getByText("That comment isn’t available here.")).toBeVisible();
  await expect(thread(page)).toHaveCount(0);
});
