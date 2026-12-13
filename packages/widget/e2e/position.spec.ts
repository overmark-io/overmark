import type { Locator, Page } from "@playwright/test";
import {
  commentButton,
  type DemoState,
  expect,
  fresh,
  inboxButton,
  joinAsGuest,
  panel,
  signInAccount,
  test,
  widget,
} from "./fixtures";

// The movable toolbar (widget design §14): the default, the site's `data-position`, dragging,
// the keyboard, the menu picker, what hangs off the toolbar at all 12 positions, narrow screens,
// blocked storage, reduced motion; plus the role label and the inbox badge.

const POSITIONS = [
  "top-left",
  "top-center",
  "top-right",
  "right-top",
  "right-center",
  "right-bottom",
  "bottom-left",
  "bottom-center",
  "bottom-right",
  "left-top",
  "left-center",
  "left-bottom",
] as const;

const bar = (page: Page) => widget(page).locator(".toolbar.main");
const grip = (page: Page) => widget(page).locator(".grip");
const announced = (page: Page) => widget(page).locator("[aria-live]");
const more = (page: Page) => widget(page).getByRole("button", { name: "Account and more" });
const menu = (page: Page) => widget(page).locator("#om-account-menu");
const stored = (page: Page, state: DemoState) =>
  page.evaluate((pk) => localStorage.getItem(`overmark:${pk}:t`), state.projects.shop.publicKey);

type Box = { x: number; y: number; width: number; height: number };
const box = async (l: Locator): Promise<Box> => {
  const b = await l.boundingBox();
  if (!b) throw new Error("no box");
  return b;
};
/** Waits for entry transitions, so boxes are read at rest. */
const settled = (l: Locator) =>
  l.evaluate((el) =>
    Promise.all(
      (el.getRootNode() as ShadowRoot).getAnimations().map((a) => a.finished.catch(() => null)),
    ),
  );

/**
 * The grip's box once the toolbar is at rest: no running transition and the same box over two
 * frames. A guest's toolbar fills in after "Comment" shows (Inbox, counts); the dock is aligned
 * to its far edge, so the grip moves while it does, and a press read too early lands on a
 * button, which never drags (the touch test once ended where it started under load).
 */
async function gripAtRest(page: Page): Promise<Box> {
  await settled(bar(page));
  let last = await box(grip(page));
  await expect
    .poll(async () => {
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
      await settled(bar(page));
      const now = await box(grip(page));
      const same = (["x", "y", "width", "height"] as const).every((k) => now[k] === last[k]);
      last = now;
      return same;
    })
    .toBe(true);
  return last;
}

/** Where the toolbar is: side (nearest edge) and alignment along it, from its box. */
async function where(page: Page) {
  await settled(bar(page));
  const b = await box(bar(page));
  const vp = page.viewportSize() ?? { width: 0, height: 0 };
  const d = {
    top: b.y,
    right: vp.width - b.x - b.width,
    bottom: vp.height - b.y - b.height,
    left: b.x,
  };
  // A wide box sits on the top or bottom, a tall one on the left or right.
  const horizontal = b.width > b.height;
  const side = (horizontal ? (["top", "bottom"] as const) : (["left", "right"] as const)).reduce(
    (a, c) => (d[c] < d[a] ? c : a),
  );
  const vertical = side === "left" || side === "right";
  const lo = vertical ? d.top : d.left;
  const hi = vertical ? d.bottom : d.right;
  const at =
    Math.abs(lo - hi) < 2
      ? "center"
      : lo < hi
        ? vertical
          ? "top"
          : "left"
        : vertical
          ? "bottom"
          : "right";
  return { name: `${side}-${at}`, box: b, d };
}

const join = async (page: Page, state: DemoState, query = "") => {
  const path = fresh();
  await page.goto(`${path}${query}#overmark-invite=${state.invites.reporter}`);
  await widget(page).getByLabel("Your name").fill("Mover");
  await widget(page).getByRole("button", { name: "Start commenting" }).click();
  await expect(commentButton(page)).toBeVisible();
  return path;
};

/** Drags the toolbar by its grip, the pointer going to `to`. */
async function drag(page: Page, to: { x: number; y: number }) {
  const g = await gripAtRest(page);
  const from = { x: g.x + g.width / 2, y: g.y + g.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++)
    await page.mouse.move(from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8);
  await page.mouse.up();
}

test("default: bottom right, 16 px from both edges, horizontal, unchanged", async ({
  page,
  state,
}) => {
  await joinAsGuest(page, state, fresh(), "Default");
  const w = await where(page);
  expect(w.name).toBe("bottom-right");
  expect(Math.round(w.d.right)).toBe(16);
  expect(Math.round(w.d.bottom)).toBe(16);
  expect(w.box.width).toBeGreaterThan(w.box.height * 3);
  await expect(widget(page)).not.toHaveClass(/\bv\b/);
  expect(await stored(page, state)).toBeNull();
});

test("data-position on the script tag is honoured; an invalid value falls back silently", async ({
  page,
  state,
}) => {
  await join(page, state, "?position=left-center");
  expect((await where(page)).name).toBe("left-center");
  await expect(widget(page)).toHaveClass(/\bv\b/);

  // A new visitor (no remembered position) on a page whose tag says nonsense.
  await page.context().clearCookies();
  await page.evaluate(() => localStorage.clear());
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") errors.push(m.text());
  });
  await join(page, state, "?position=nowhere");
  expect((await where(page)).name).toBe("bottom-right");
  expect(errors).toEqual([]);
});

test("a person's own position wins over data-position", async ({ page, state }) => {
  await join(page, state, "?position=top-left");
  expect((await where(page)).name).toBe("top-left");
  await grip(page).focus();
  await page.keyboard.press("ArrowDown");
  expect((await where(page)).name).toBe("bottom-left");
  await page.reload();
  await expect(commentButton(page)).toBeVisible();
  expect((await where(page)).name).toBe("bottom-left");
});

test("drag to each side snaps there and persists across reload and navigation", async ({
  page,
  state,
}) => {
  const path = await join(page, state);
  const vp = page.viewportSize() ?? { width: 1280, height: 720 };
  const targets: [string, { x: number; y: number }][] = [
    ["top-center", { x: vp.width / 2, y: 30 }],
    ["left-top", { x: 20, y: 60 }],
    ["right-center", { x: vp.width - 20, y: vp.height / 2 }],
    ["bottom-left", { x: 120, y: vp.height - 20 }],
  ];
  for (const [name, at] of targets) {
    await drag(page, at);
    await expect.poll(async () => (await where(page)).name).toBe(name);
    expect(await stored(page, state)).toBe(name);
    await expect(announced(page)).toContainText("Toolbar moved");
  }
  await page.reload();
  await expect(commentButton(page)).toBeVisible();
  expect((await where(page)).name).toBe("bottom-left");
  // Another page of the same site.
  await page.goto(`${path.replace(/[^/]+$/, "other")}`);
  await page.evaluate(() => (window as unknown as { Overmark: { open(): void } }).Overmark.open());
  await expect(commentButton(page)).toBeVisible();
  expect((await where(page)).name).toBe("bottom-left");
});

test("drag by the grip works; the toolbar follows the pointer mid-drag", async ({
  page,
  state,
}) => {
  await join(page, state);
  await settled(bar(page));
  const g = await box(grip(page));
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2 - 200, g.y + g.height / 2 - 300, { steps: 6 });
  await expect(widget(page)).toHaveClass(/dragging/);
  // It moved with the pointer: 200 px left and 300 px up, give or take a pixel of rounding.
  const mid = await box(grip(page));
  expect(Math.abs(mid.x - (g.x - 200))).toBeLessThan(2);
  expect(Math.abs(mid.y - (g.y - 300))).toBeLessThan(2);
  await page.mouse.move(400, 30, { steps: 6 });
  await page.mouse.up();
  await expect(widget(page)).not.toHaveClass(/dragging/);
  await expect.poll(async () => (await where(page)).name).toMatch(/^top-/);
});

test("a click on a button after a tiny pointer movement still clicks, and nothing moves", async ({
  page,
  state,
}) => {
  await join(page, state);
  await settled(bar(page));
  const before = await box(bar(page));
  const b = await box(inboxButton(page));
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 2, b.y + b.height / 2 + 1);
  await page.mouse.up();
  await expect(panel(page)).toBeVisible();
  expect(await box(bar(page))).toEqual(before);
  expect(await stored(page, state)).toBeNull();
  // A tiny press on the body is no drag either.
  await page.keyboard.press("Escape");
  await page.mouse.move(before.x + 2, before.y + 2);
  await page.mouse.down();
  await page.mouse.move(before.x + 4, before.y + 3);
  await page.mouse.up();
  expect(await box(bar(page))).toEqual(before);
});

test("grip: arrow keys move the toolbar and announce the position", async ({ page, state }) => {
  await join(page, state);
  await grip(page).focus();
  await expect(grip(page)).toHaveAccessibleName(/Move toolbar, now Bottom, right/);
  await page.keyboard.press("ArrowLeft");
  expect((await where(page)).name).toBe("bottom-center");
  await expect(announced(page)).toHaveText("Toolbar moved: Bottom, centre");
  await page.keyboard.press("ArrowUp");
  expect((await where(page)).name).toBe("top-center");
  await expect(announced(page)).toHaveText("Toolbar moved: Top, centre");
  await expect(grip(page)).toBeFocused();
  await expect(grip(page)).toHaveAccessibleName(/now Top, centre/);
});

test("menu picker by keyboard: Move toolbar, a position, announced", async ({ page, state }) => {
  await join(page, state);
  await more(page).focus();
  await page.keyboard.press("Enter");
  await expect(menu(page)).toBeVisible();
  // ↓ to "Move toolbar" (Forget me, Move toolbar, Hide).
  const item = menu(page).getByRole("menuitem", { name: "Move toolbar" });
  while (!(await item.evaluate((el) => el === (el.getRootNode() as ShadowRoot).activeElement)))
    await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  const options = menu(page).getByRole("menuitemradio");
  await expect(options).toHaveCount(12);
  await expect(menu(page).getByRole("menuitemradio", { name: "Bottom, right" })).toBeFocused();
  await expect(menu(page).getByRole("menuitemradio", { name: "Bottom, right" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  // Every option has a real name.
  const names = await options.evaluateAll((els) => els.map((e) => e.textContent?.trim()));
  expect(new Set(names).size).toBe(12);
  expect(names).toContain("Left, middle");
  // ↑ to "Bottom, centre" and Enter.
  await page.keyboard.press("ArrowUp");
  await expect(menu(page).getByRole("menuitemradio", { name: "Bottom, centre" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(announced(page)).toHaveText("Toolbar moved: Bottom, centre");
  expect((await where(page)).name).toBe("bottom-center");
  await expect(menu(page).getByRole("menuitemradio", { name: "Bottom, centre" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(more(page)).toBeFocused();
});

const inView = (b: Box, vp: { width: number; height: number }) =>
  b.x >= 0 && b.y >= 0 && b.x + b.width <= vp.width + 0.5 && b.y + b.height <= vp.height + 0.5;
const overlap = (a: Box, b: Box) =>
  Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0.5 &&
  Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0.5;
/** True when `b` lies on the far side of the toolbar from its edge. */
function away(side: string, t: Box, b: Box) {
  if (side === "bottom") return b.y + b.height <= t.y + 0.5;
  if (side === "top") return b.y >= t.y + t.height - 0.5;
  if (side === "left") return b.x >= t.x + t.width - 0.5;
  return b.x + b.width <= t.x + 0.5;
}

for (const width of [1440, 820]) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("menu, panel and toast stay inside the viewport and open away from the edge at all 12 positions", async ({
      page,
      state,
    }) => {
      test.setTimeout(120_000);
      await join(page, state);
      const vp = { width, height: 900 };
      for (const name of POSITIONS) {
        await page.evaluate(({ pk, n }) => localStorage.setItem(`overmark:${pk}:t`, n), {
          pk: state.projects.shop.publicKey,
          n: name,
        });
        // The invite link on another page while signed in shows a real toast ("already signed in").
        await page.goto(`${fresh()}#overmark-invite=${state.invites.reporter}`);
        const toast = widget(page).locator(".toast");
        await expect(toast).toBeVisible();
        await expect(commentButton(page)).toBeVisible();
        const w = await where(page);
        expect(w.name, name).toBe(name);
        const side = name.split("-")[0] as string;
        const t = w.box;
        expect(inView(t, vp), `${name} toolbar`).toBe(true);
        expect(Math.round(w.d[side as keyof typeof w.d]), `${name} edge`).toBe(16);

        const tb = await box(toast);
        expect(inView(tb, vp), `${name} toast in view`).toBe(true);
        expect(away(side, t, tb), `${name} toast away`).toBe(true);

        await more(page).click();
        await settled(menu(page));
        const m = await box(menu(page));
        expect(inView(m, vp), `${name} menu in view`).toBe(true);
        expect(away(side, t, m), `${name} menu away`).toBe(true);
        expect(overlap(m, t), `${name} menu over toolbar`).toBe(false);
        await page.keyboard.press("Escape");

        await widget(page)
          .getByRole("button", { name: /^(This page|Comments on this page)/ })
          .click();
        await settled(panel(page));
        const p = await box(panel(page));
        expect(inView(p, vp), `${name} panel in view`).toBe(true);
        expect(away(side, t, p), `${name} panel away`).toBe(true);
        await page.keyboard.press("Escape");
        await expect(panel(page)).toHaveCount(0);
      }
    });
  });
}

/**
 * The toast against everything open (widget design §14): inside the view, over none of the
 * toolbar, the ⋯ menu, the panel, layers or the session card, and the top element at its centre.
 */
async function toastClear(page: Page, label: string) {
  const toast = widget(page).locator(".toast");
  await expect(toast, label).toBeVisible();
  await settled(toast);
  const r = await toast.evaluate((t) => {
    const root = t.getRootNode() as ShadowRoot;
    const a = t.getBoundingClientRect();
    const hits: string[] = [];
    for (const s of root.querySelectorAll(".toolbar, .menu, .layer, .card")) {
      const b = s.getBoundingClientRect();
      if (
        b.width &&
        Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
        Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5
      )
        hits.push(s.className);
    }
    const top = root.elementFromPoint((a.left + a.right) / 2, (a.top + a.bottom) / 2);
    return {
      box: { x: a.x, y: a.y, width: a.width, height: a.height },
      hits,
      onTop: !!top && t.contains(top),
      open: root.querySelectorAll(".main .menu, .panel").length,
    };
  });
  const vp = page.viewportSize() ?? { width: 0, height: 0 };
  expect(inView(r.box, vp), `${label}: toast in view`).toBe(true);
  expect(r.hits, `${label}: toast over nothing`).toEqual([]);
  expect(r.onTop, `${label}: toast on top`).toBe(true);
  return r.open;
}

/** Toasts stay until the test is done with them: their timer only runs on a visible page. */
const keepToasts = (page: Page) =>
  page
    .context()
    .addInitScript(() => Object.defineProperty(document, "hidden", { get: () => true }));

const MISSING = "#overmark-thread=c_doesnotexist000";

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test.describe(`toast beside open surfaces at ${width} px`, () => {
    test.use(
      width < 600
        ? { viewport: { width, height }, hasTouch: true, isMobile: true }
        : { viewport: { width, height } },
    );

    test("the toast never covers or hides under the toolbar, the menu or the panel, at all 12 positions", async ({
      page,
      state,
    }) => {
      test.setTimeout(180_000);
      await join(page, state);
      await keepToasts(page);
      for (const name of POSITIONS) {
        await page.evaluate(({ pk, n }) => localStorage.setItem(`overmark:${pk}:t`, n), {
          pk: state.projects.shop.publicKey,
          n: name,
        });
        // A toast, then the menu opens (the invite link again: "already signed in").
        await page.goto(`${fresh()}#overmark-invite=${state.invites.reporter}`);
        await expect(widget(page).locator(".toast")).toBeVisible();
        await toastClear(page, `${name} toast alone`);
        await more(page).click();
        await settled(menu(page));
        expect(await toastClear(page, `${name} toast, then menu`)).toBe(1);
        await page.keyboard.press("Escape");
        // Then the panel opens while the toast shows.
        await widget(page)
          .getByRole("button", { name: /^(This page|Comments on this page)/ })
          .click();
        await settled(panel(page));
        expect(await toastClear(page, `${name} toast, then panel`)).toBe(1);
        // A toast while the panel is open (a thread link that is gone opens the panel and says so).
        await page.goto(`${fresh()}${MISSING}`);
        await expect(widget(page).getByText("That comment isn’t available here.")).toBeVisible();
        await settled(panel(page));
        expect(await toastClear(page, `${name} panel, then toast`)).toBe(1);
        // Wide: the menu over the open panel as well.
        if (width >= 600) {
          await more(page).click();
          await settled(menu(page));
          expect(await toastClear(page, `${name} panel and menu`)).toBe(2);
          await page.keyboard.press("Escape");
        }
      }
    });
  });
}

test.describe("narrow (390 px)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("a stored left/right position shows at the bottom without overwriting it; top works; sheets stay sheets", async ({
    page,
    state,
  }) => {
    await join(page, state);
    expect((await where(page)).name).toBe("bottom-center");
    await page.evaluate(
      (pk) => localStorage.setItem(`overmark:${pk}:t`, "left-center"),
      state.projects.shop.publicKey,
    );
    await page.reload();
    await expect(commentButton(page)).toBeVisible();
    await expect(widget(page)).not.toHaveClass(/\bv\b/);
    const w = await where(page);
    expect(w.box.y + w.box.height).toBeGreaterThan(844 - 80);
    expect(await stored(page, state)).toBe("left-center");

    await page.evaluate(
      (pk) => localStorage.setItem(`overmark:${pk}:t`, "top-right"),
      state.projects.shop.publicKey,
    );
    await page.reload();
    await expect(commentButton(page)).toBeVisible();
    const top = await where(page);
    expect(top.d.top).toBeLessThan(20);
    // The panel is still a bottom sheet, full width.
    await widget(page)
      .getByRole("button", { name: /^(This page|Comments on this page)/ })
      .click();
    await settled(panel(page));
    const p = await box(panel(page));
    expect(Math.round(p.width)).toBe(390);
    expect(Math.round(p.y + p.height)).toBe(844);
    await page.keyboard.press("Escape");
  });

  test("dragging works with touch", async ({ page, state }) => {
    await join(page, state);
    const b = await gripAtRest(page);
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    // The press lands on the grip, not on a button beside it.
    expect(
      await page.evaluate(
        ([px, py]) => {
          const host = document.querySelector("[data-overmark]");
          const hit = host?.shadowRoot?.elementFromPoint(px as number, py as number);
          return hit?.closest(".grip") ? "grip" : (hit?.className ?? null);
        },
        [x, y],
      ),
    ).toBe("grip");
    // Touch drag with pointer events (Playwright's touchscreen has no move; CDP does).
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", px: number, py: number) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x: px, y: py }],
      });
    await touch("touchStart", x, y);
    for (let i = 1; i <= 8; i++) await touch("touchMove", x, y - (y - 40) * (i / 8));
    await touch("touchEnd", x, 40);
    await expect.poll(async () => (await where(page)).d.top).toBeLessThan(20);
    expect(await stored(page, state)).toMatch(/^top-/);
  });
});

test.describe("storage blocked", () => {
  test("the toolbar still moves; it is simply not remembered", async ({ browser, state }) => {
    const ctx = await browser.newContext();
    await ctx.addInitScript(() => {
      const thrower = () => {
        throw new DOMException("blocked", "SecurityError");
      };
      for (const k of ["localStorage", "sessionStorage"])
        Object.defineProperty(window, k, { get: thrower, configurable: true });
    });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${fresh()}#overmark-invite=${state.invites.reporter}`);
    await widget(page).getByLabel("Your name").fill("Blocked");
    await widget(page).getByRole("button", { name: "Start commenting" }).click();
    await expect(commentButton(page)).toBeVisible();
    await grip(page).focus();
    await page.keyboard.press("ArrowUp");
    expect((await where(page)).name).toBe("top-right");
    expect(errors).toEqual([]);
    await ctx.close();
  });
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("the snap and the entries take 1 ms and do not move", async ({ page, state }) => {
    await join(page, state);
    await drag(page, { x: 640, y: 20 });
    const dock = widget(page).locator(".dock");
    const t = await dock.evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(t.split(",").every((d) => Number.parseFloat(d) <= 0.001)).toBe(true);
    await expect.poll(async () => (await where(page)).name).toBe("top-center");
  });
});

test("the account block shows the role name, not the role id", async ({ page, state }) => {
  await signInAccount(page, state.people.owner, state.password, "/plain");
  await more(page).click();
  await expect(menu(page).locator(".menu-role")).toHaveText("Owner");
  await page.keyboard.press("Escape");
});

for (const [email, word] of [
  ["admin", "Admin"],
  ["padmin", "Project admin"],
  ["mod", "Moderator"],
  ["reporter", "Reporter"],
] as const) {
  test(`role label: ${word}`, async ({ page, state }) => {
    await signInAccount(page, state.people[email], state.password, "/plain");
    await more(page).click();
    await expect(menu(page).locator(".menu-role")).toHaveText(word);
  });
}

test("guest role label", async ({ page, state }) => {
  await join(page, state);
  await more(page).click();
  await expect(menu(page).locator(".menu-role")).toHaveText("Guest");
});

for (const pos of ["bottom-right", "left-center"] as const) {
  test(`the inbox badge sits at the icon's corner without hiding it (1, 2, 3 digits, ${pos})`, async ({
    page,
    state,
  }) => {
    for (const total of [3, 32, 140]) {
      await page.route("**/api/v1/w/*/inbox/counts", (r) =>
        r.fulfill({ json: { mine: total, following: 0, mentions: 0, total } }),
      );
      await page.goto(`${fresh()}?position=${pos}#overmark-invite=${state.invites.reporter}`);
      // Signed in from the first round on: the stored session opens the toolbar.
      if (total === 3) {
        await widget(page).getByLabel("Your name").fill("Badge");
        await widget(page).getByRole("button", { name: "Start commenting" }).click();
      }
      const badge = widget(page).locator(".toolbar .badge");
      await expect(badge).toHaveText(total >= 100 ? "99+" : String(total));
      const icon = await box(inboxButton(page).locator("svg"));
      const b = await box(badge);
      // At most a quarter of the icon is covered, and the badge's centre is outside the icon.
      const w = Math.max(0, Math.min(icon.x + icon.width, b.x + b.width) - Math.max(icon.x, b.x));
      const h = Math.max(0, Math.min(icon.y + icon.height, b.y + b.height) - Math.max(icon.y, b.y));
      expect((w * h) / (icon.width * icon.height), `${total}`).toBeLessThanOrEqual(0.25);
      // Inside the toolbar, not clipped by the viewport.
      const t = await box(bar(page));
      expect(b.x + b.width).toBeLessThanOrEqual(t.x + t.width + 6);
      await page.unroute("**/api/v1/w/*/inbox/counts");
    }
  });
}
