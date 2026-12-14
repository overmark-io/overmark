import type { Locator } from "@playwright/test";
import {
  commentButton,
  composer,
  composerField,
  expect,
  fresh,
  joinAsGuest,
  openPin,
  pageButton,
  panel,
  pin,
  signInAccount,
  test,
  thread,
  widget,
} from "./fixtures";

// The widget's part of the Blueprint restyle (restyle design §12, Part C): the code review's
// widget findings (B2, B3, S3, S4, N4, N5) and the shared palette. Each test failed before its
// fix.

/**
 * Waits for entry transitions (`@starting-style`), so boxes and colours are read at rest: every
 * animation in the widget's shadow root, since the toolbar's surface (which enters) is the
 * parent of the `role="toolbar"` element since the grip was added (widget design §14).
 */
const settled = (l: Locator) =>
  l.evaluate((el) =>
    Promise.all(
      (el.getRootNode() as ShadowRoot).getAnimations().map((a) => a.finished.catch(() => null)),
    ),
  );

const toolbar = (page: import("@playwright/test").Page) =>
  widget(page).getByRole("toolbar", { name: "Overmark" });

test.describe("S3 on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the toolbar is inert while a sheet covers it, and back when the sheet closes", async ({
    page,
    state,
  }) => {
    await signInAccount(page, state.people.mod, state.password, "/plain");
    await expect(toolbar(page)).not.toHaveAttribute("inert");

    // The thread sheet: Shift+Tab from the reply field never reaches the toolbar.
    await openPin(page, 2);
    await settled(thread(page));
    await expect(toolbar(page)).toHaveAttribute("inert", "");
    const reply = thread(page).getByRole("combobox", { name: "Reply" });
    await reply.focus();
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Shift+Tab");
      const inToolbar = await toolbar(page).evaluate((el) =>
        el.contains((el.getRootNode() as ShadowRoot).activeElement),
      );
      expect(inToolbar).toBe(false);
    }
    await thread(page).getByRole("button", { name: "Close" }).click();
    await expect(thread(page)).toHaveCount(0);
    await expect(toolbar(page)).not.toHaveAttribute("inert");
    await expect(commentButton(page)).toBeVisible();

    // The panel sheet.
    await pageButton(page).click();
    await expect(panel(page)).toBeVisible();
    await expect(toolbar(page)).toHaveAttribute("inert", "");
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect(toolbar(page)).not.toHaveAttribute("inert");

    // The composer sheet.
    await commentButton(page).click();
    await widget(page).getByRole("button", { name: "Whole page", exact: true }).click();
    await expect(composerField(page)).toBeVisible();
    await expect(toolbar(page)).toHaveAttribute("inert", "");
    await composerField(page).press("Escape");
    await expect(composer(page)).toHaveCount(0);
    await expect(toolbar(page)).not.toHaveAttribute("inert");
  });
});

test("S3: on a wide screen the toolbar stays reachable under the panel and a thread", async ({
  page,
  state,
}) => {
  await signInAccount(page, state.people.mod, state.password, "/plain");
  await pageButton(page).click();
  await expect(panel(page)).toBeVisible();
  await openPin(page, 2);
  await expect(toolbar(page)).not.toHaveAttribute("inert");
});

test.describe("B2 on a coarse tablet (820 px, wide layout)", () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true });

  test("every toolbar button is at least 44 × 44 px; the toolbar grows with them", async ({
    page,
    state,
  }) => {
    await signInAccount(page, state.people.mod, state.password, "/plain");
    await settled(toolbar(page));
    // The wide layout: the toolbar sits in the corner, not centred.
    const tb = await toolbar(page).boundingBox();
    expect(tb && 820 - (tb.x + tb.width)).toBeLessThan(24);
    const buttons = await toolbar(page).getByRole("button").all();
    expect(buttons.length).toBeGreaterThanOrEqual(5);
    for (const b of buttons) {
      const box = await b.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box && tb && box.y >= tb.y && box.y + box.height <= tb.y + tb.height).toBe(true);
    }
    // The panel opens above the taller toolbar, not over it.
    await pageButton(page).click();
    await settled(panel(page));
    const pb = await panel(page).boundingBox();
    const tb2 = await toolbar(page).boundingBox();
    expect(pb && tb2 && pb.y + pb.height <= tb2.y).toBe(true);
    // The unread switch and the inbox segments too.
    await panel(page).getByRole("tab", { name: /Inbox/ }).click();
    for (const seg of await panel(page).locator(".segment, .switch").all())
      expect((await seg.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  });
});

test("B2: on a fine pointer the toolbar buttons stay 36 px", async ({ page, state }) => {
  await joinAsGuest(page, state, fresh(), "Desk");
  await settled(toolbar(page));
  for (const b of await toolbar(page).getByRole("button").all())
    expect(Math.round((await b.boundingBox())?.height ?? 0)).toBe(36);
});

/**
 * Every visible control's target on a fine pointer: its box grown by an absolute `::before`
 * (its own, or its label's for a switch), and the pairs whose targets overlap.
 */
const fineTargets = (root: Locator) =>
  root.evaluate((el) => {
    const grown = (node: Element) => {
      const r = node.getBoundingClientRect();
      const p = getComputedStyle(node, "::before");
      const on = p.content !== "none" && p.position === "absolute";
      const px = (v: string) => (on && v !== "auto" ? Number.parseFloat(v) || 0 : 0);
      return {
        l: r.left + px(p.left),
        t: r.top + px(p.top),
        r: r.right - px(p.right),
        b: r.bottom - px(p.bottom),
      };
    };
    const out: { name: string; w: number; h: number; box: ReturnType<typeof grown> }[] = [];
    for (const c of el.querySelectorAll("button, [role=tab], [role=switch]")) {
      const r = c.getBoundingClientRect();
      if (!r.width || !r.height || c.closest("[inert], .pin, .cluster")) continue;
      let box = grown(c);
      const label = c.closest("label");
      if (label) {
        const lb = grown(label);
        box = {
          l: Math.min(box.l, lb.l),
          t: Math.min(box.t, lb.t),
          r: Math.max(box.r, lb.r),
          b: Math.max(box.b, lb.b),
        };
      }
      const name = (c.getAttribute("aria-label") ?? c.textContent ?? "").trim().slice(0, 30);
      out.push({ name, w: Math.round(box.r - box.l), h: Math.round(box.b - box.t), box });
    }
    const overlaps: string[] = [];
    for (let i = 0; i < out.length; i++)
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i]?.box;
        const b = out[j]?.box;
        if (!a || !b) continue;
        const w = Math.min(a.r, b.r) - Math.max(a.l, b.l);
        const h = Math.min(a.b, b.b) - Math.max(a.t, b.t);
        if (w > 0.5 && h > 0.5) overlaps.push(`${out[i]?.name} × ${out[j]?.name}`);
      }
    return {
      count: out.length,
      under: out.filter((t) => t.w < 40 || t.h < 40).map((t) => `${t.name} ${t.w}×${t.h}`),
      overlaps,
    };
  });

test("review S3: on a fine pointer every toolbar, thread and panel control has a 40 px target; drawn sizes stay", async ({
  page,
  state,
}) => {
  await signInAccount(page, state.people.mod, state.password, "/plain");
  await settled(toolbar(page));
  const bar = await fineTargets(toolbar(page));
  expect(bar.count).toBeGreaterThanOrEqual(5);
  expect(bar.under).toEqual([]);
  expect(bar.overlaps).toEqual([]);
  // Drawn sizes are unchanged: toolbar buttons 36 px, thread header buttons 28 px.
  for (const b of await toolbar(page).getByRole("button").all())
    expect(Math.round((await b.boundingBox())?.height ?? 0)).toBe(36);

  await openPin(page, 2);
  await settled(thread(page));
  const head = await fineTargets(thread(page));
  expect(head.count).toBeGreaterThanOrEqual(5);
  expect(head.under).toEqual([]);
  expect(head.overlaps).toEqual([]);
  const close = thread(page).getByRole("button", { name: "Close" });
  expect(Math.round((await close.boundingBox())?.height ?? 0)).toBe(28);
  await close.click();

  await pageButton(page).click();
  await settled(panel(page));
  const p = await fineTargets(panel(page).locator(".panel-head"));
  expect(p.count).toBeGreaterThanOrEqual(3);
  expect(p.under).toEqual([]);
  expect(p.overlaps).toEqual([]);
});

test("review N6: avatars show two-letter initials, like the dashboard", async ({ page, state }) => {
  await signInAccount(page, state.people.mod, state.password, "/plain");
  // The seeded headline thread: Rita Reporter's comment, Mo Moderator's reply.
  await widget(page).locator(`.pin[data-pin="${state.comments.headline}"]`).click();
  await expect(thread(page)).toContainText("The headline wraps awkwardly");
  const avatars = thread(page).locator(".avatar");
  await expect(avatars).toHaveCount(2);
  await expect(avatars.nth(0)).toHaveText("RR");
  await expect(avatars.nth(1)).toHaveText("MM");
  // Two letters fit in the 24 px circle.
  for (const a of await avatars.all())
    expect(await a.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("B3: every field is 16 px on a fine pointer too, so iOS never zooms", async ({
  page,
  state,
}) => {
  await signInAccount(page, state.people.mod, state.password, "/plain");
  await openPin(page, 2);
  const reply = thread(page).getByRole("combobox", { name: "Reply" });
  expect(await reply.evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
  await thread(page).getByRole("button", { name: "Close" }).click();
  await commentButton(page).click();
  await widget(page).getByRole("button", { name: "Whole page", exact: true }).click();
  expect(await composerField(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
});

test("B3: the guest name field is 16 px", async ({ page, state }) => {
  await page.goto(`${fresh()}#overmark-invite=${state.invites.reporter}`);
  const name = widget(page).getByLabel("Your name");
  await expect(name).toBeVisible();
  expect(await name.evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
});

test("S4: a pin's hit area is 40 px on a fine pointer", async ({ page, state }) => {
  await signInAccount(page, state.people.mod, state.password, "/plain");
  const p = pin(page, 1);
  await expect(p).toBeVisible();
  const box = await p.boundingBox();
  if (!box) throw new Error("no pin");
  // 26 px drawn, the hit area reaches 7 px beyond each edge.
  expect(Math.round(box.width)).toBe(26);
  const hit = await p.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const root = el.getRootNode() as ShadowRoot;
    const at = (x: number, y: number) => root.elementFromPoint(x, y)?.closest(".pin") === el;
    return {
      left: at(r.left - 6, r.top + r.height / 2),
      right: at(r.right + 6, r.top + r.height / 2),
      top: at(r.left + r.width / 2, r.top - 6),
      bottom: at(r.left + r.width / 2, r.bottom + 6),
    };
  });
  expect(hit).toEqual({ left: true, right: true, top: true, bottom: true });
});

test("N4, N5: the composer counter and the times use tabular numbers", async ({ page, state }) => {
  await signInAccount(page, state.people.mod, state.password, "/plain");
  await pageButton(page).click();
  const time = panel(page).locator(".row time").first();
  await expect(time).toBeVisible();
  expect(await time.evaluate((el) => getComputedStyle(el).fontVariantNumeric)).toBe("tabular-nums");
  await page.keyboard.press("Escape");
  await commentButton(page).click();
  await widget(page).getByRole("button", { name: "Whole page", exact: true }).click();
  await composerField(page).fill("x".repeat(9500));
  const count = composer(page).locator(".count");
  await expect(count).toBeVisible();
  expect(await count.evaluate((el) => getComputedStyle(el).fontVariantNumeric)).toBe(
    "tabular-nums",
  );
});

test("the launcher keeps its pin shape with the new mark on a contrasting ground", async ({
  page,
}) => {
  // The launcher needs a project setting the lab tests own, so its rule is read off a probe
  // element inside the widget's root (the stylesheet is the widget's own).
  for (const theme of ["light", "dark"]) {
    await page.goto(`/plain?theme=${theme}`);
    await page.goto("/plain#overmark");
    await expect(widget(page).getByRole("dialog")).toBeVisible();
    const look = await widget(page).evaluate((root) => {
      const b = document.createElement("button");
      b.className = "launcher";
      root.appendChild(b);
      const cs = getComputedStyle(b);
      const out = {
        radius: cs.borderBottomLeftRadius,
        round: cs.borderTopLeftRadius,
        bg: cs.backgroundColor,
        ink: cs.color,
      };
      b.remove();
      return out;
    });
    expect(look).toEqual({
      radius: "6px",
      round: "50%",
      bg: theme === "dark" ? "oklch(0.192 0.004 286)" : "oklch(1 0 0)",
      ink: theme === "dark" ? "oklch(0.932 0.003 286)" : "oklch(0.24 0.004 286)",
    });
  }
  await page.goto("/plain?theme=auto");
});
