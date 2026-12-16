import type { Browser, Page } from "@playwright/test";
import { expect, signIn, test } from "./fixtures";

// Restyle design §6.4, §9 (Part B): the review findings that a browser can check. Hit areas
// meet the floor (40 px on fine pointers, 44 px on coarse ones) on a sample of controls;
// "Element details" shows a drawn affordance on touch (visual B1); the members and people
// screens do not shift when their data arrives (code S7); type-to-confirm starts empty each
// time (code B4).

/**
 * The effective hit box of a control: the union of its own box and its `::before`/`::after` box (review S3:
 * an extension with only vertical insets resolves `left`/`right` to pixel offsets, so the width
 * has to come from the pseudo's own left and width, not from subtracting insets).
 */
async function hitBox(page: Page, selector: string) {
  const el = page.locator(selector).first();
  await expect(el).toBeVisible();
  // Icon buttons gain their tooltip when its chunk arrives: measure a settled, laid-out box.
  await page.waitForLoadState("networkidle");
  await expect.poll(async () => (await el.boundingBox())?.height ?? 0).toBeGreaterThan(0);
  // Measured in a retry loop: a button replaced in between reads as detached (0×0) once.
  let box = { width: 0, height: 0 };
  await expect
    .poll(async () => {
      box = await el.evaluate((node) => {
        const r = node.getBoundingClientRect();
        // Offsets from the element's own box; buttons extend with `::before`, switches with
        // `::after` (review S1).
        let [x0, y0, x1, y1] = [0, 0, r.width, r.height];
        for (const pseudo of ["::before", "::after"]) {
          const b = getComputedStyle(node, pseudo);
          if (b.content === "none" || b.position !== "absolute") continue;
          const px = (v: string) => Number.parseFloat(v) || 0;
          const left = px(b.left);
          const top = px(b.top);
          x0 = Math.min(x0, left);
          y0 = Math.min(y0, top);
          x1 = Math.max(x1, left + px(b.width));
          y1 = Math.max(y1, top + px(b.height));
        }
        const width = x1 - x0;
        const height = y1 - y0;
        return { width: Math.round(width), height: Math.round(height) };
      });
      return box.height;
    })
    .toBeGreaterThan(0);
  return box;
}

async function contextFor(browser: Browser, baseURL: string, coarse: boolean) {
  const ctx = await browser.newContext({
    baseURL,
    viewport: coarse ? { width: 820, height: 1180 } : { width: 1440, height: 900 },
    hasTouch: coarse,
    isMobile: false,
  });
  return ctx.newPage();
}

for (const coarse of [false, true]) {
  const floor = coarse ? 44 : 40;
  test(`hit areas are at least ${floor} px on ${coarse ? "coarse" : "fine"} pointers`, async ({
    browser,
    state,
  }, info) => {
    test.skip(info.project.name !== "chromium", "pointer emulated per context");
    const page = await contextFor(browser, state.instance, coarse);
    // Chromium reports `pointer: coarse` for touch contexts only on mobile; emulate the media.
    await page.emulateMedia({});
    if (coarse) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setEmulatedMedia", {
        features: [
          { name: "pointer", value: "coarse" },
          { name: "hover", value: "none" },
          { name: "any-pointer", value: "coarse" },
        ],
      });
    }
    await signIn(page, state.people.owner, state.password);
    const shop = state.projects.shop.id;
    const checks: [string, string][] = [];
    await page.goto(`/p/${shop}/comments/${state.comments.diagnostics}`);
    await expect(page.getByRole("button", { name: "Element details" })).toBeVisible();
    checks.push(
      ["status segment", "[data-slot=toggle-group-item]"],
      ["Resolve", "[data-thread] [data-slot=button][data-variant=resolve]"],
      ["More actions", "[aria-label='More actions']"],
      ["Element details", "[data-slot=collapsible-trigger]"],
      ["Open on site", "[data-variant=link]"],
      ["project tab", "nav[aria-label=Project] a"],
    );
    const out: string[] = [];
    // Width and height are each checked against the floor (review S3: the width check compared
    // the width with itself and never failed).
    const measure = async () => {
      for (const [name, sel] of checks.splice(0)) {
        const box = await hitBox(page, sel);
        if (box.width < floor) out.push(`${name} width ${box.width}`);
        if (box.height < floor) out.push(`${name} height ${box.height}`);
      }
    };
    checks.push(["Assign", "[data-thread] [aria-label^='Assign']"]);
    await measure();
    await page.goto(`/o/${state.orgs.demo}/settings/members`);
    await expect(page.getByRole("button", { name: /^Actions for / }).first()).toBeVisible();
    checks.push(
      ["row menu", "[aria-label^='Actions for ']"],
      ["Invite admin", "main [data-slot=button][data-variant=default]"],
    );
    await measure();
    const rowMenu = await hitBox(page, "[aria-label^='Actions for ']");
    if (rowMenu.width < floor) out.push(`row menu width ${rowMenu.width}`);
    // Review S3: the colour swatch and the role select in the members table.
    await page.goto(`/o/${state.orgs.demo}/settings/branding`);
    checks.push(["colour swatch", "input[type=color]"]);
    await measure();
    await page.goto(`/p/${shop}/people`);
    await expect(page.getByRole("combobox", { name: /^Role of / }).first()).toBeVisible();
    checks.push(["role select", "select[aria-label^='Role of ']"]);
    await measure();
    // Review S1: the switch on every settings row.
    await page.goto(`/p/${shop}/settings`);
    await expect(page.locator("[data-slot=switch]").first()).toBeVisible();
    checks.push(["switch", "[data-slot=switch]"]);
    await measure();
    if (coarse) {
      // On a phone "Assign" hides its name: the icon alone still gets the full target.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/p/${shop}/comments/${state.comments.diagnostics}`);
      checks.push(["Assign on a phone", "[data-thread] [aria-label^='Assign']"]);
      await measure();
    }
    expect(out).toEqual([]);
    await page.context().close();
  });
}

test("Element details: a drawn chevron on touch; the values are code surfaces, not <pre> (B1)", async ({
  browser,
  state,
}, info) => {
  test.skip(info.project.name !== "chromium", "touch emulated per context");
  const ctx = await browser.newContext({
    baseURL: state.instance,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await ctx.newPage();
  await signIn(page, state.people.owner, state.password);
  // An anchored comment (the seeded headline), so Element details holds selector and XPath.
  await page.goto(`/p/${state.projects.shop.id}/comments/${state.comments.headline}`);
  const trigger = page.getByRole("button", { name: "Element details" });
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  // The affordance is an icon inside the button, visible at this width.
  await expect(trigger.locator("svg")).toBeVisible();
  const box = await trigger.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  await trigger.tap();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("button", { name: "Copy selector" })).toBeVisible();
  expect(await page.locator("main pre, main details, main summary").count()).toBe(0);
  await ctx.close();
});

for (const [name, path] of [
  ["members", (s: { orgs: { demo: string } }) => `/o/${s.orgs.demo}/settings/members`],
  ["people", (s: { projects: { shop: { id: string } } }) => `/p/${s.projects.shop.id}/people`],
] as const) {
  for (const width of [390, 1440]) {
    test(`no layout shift on ${name} at ${width} px (code S7)`, async ({
      browser,
      state,
    }, info) => {
      test.skip(info.project.name !== "chromium", "one engine measures CLS");
      const ctx = await browser.newContext({
        baseURL: state.instance,
        viewport: { width, height: width < 640 ? 844 : 900 },
        hasTouch: width < 640,
        isMobile: width < 640,
      });
      const page = await ctx.newPage();
      await signIn(page, state.people.owner, state.password);
      await page.addInitScript(() => {
        (window as unknown as { __cls: number }).__cls = 0;
        new PerformanceObserver((list) => {
          for (const e of list.getEntries() as (PerformanceEntry & {
            value: number;
            hadRecentInput: boolean;
          })[]) {
            if (!e.hadRecentInput) (window as unknown as { __cls: number }).__cls += e.value;
          }
        }).observe({ type: "layout-shift", buffered: true });
      });
      // Slow the section requests a little, so their skeletons are on screen first.
      await page.route(
        /\/api\/v1\/(organizations|projects)\/[^/]+\/(members|invites)/,
        async (r) => {
          await new Promise((res) => setTimeout(res, 300));
          await r.fallback();
        },
      );
      await page.goto(path(state as never));
      await expect(page.getByRole("heading", { name: "Invites" })).toBeVisible();
      await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
      await page.waitForTimeout(300);
      const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
      expect(cls).toBeLessThan(0.01);
      await ctx.close();
    });
  }
}

for (const width of [390, 1440]) {
  test(`no layout shift on Organization → General at ${width} px (review N9)`, async ({
    browser,
    state,
  }, info) => {
    test.skip(info.project.name !== "chromium", "one engine measures CLS");
    const ctx = await browser.newContext({
      baseURL: state.instance,
      viewport: { width, height: width < 640 ? 844 : 900 },
      hasTouch: width < 640,
      isMobile: width < 640,
    });
    const page = await ctx.newPage();
    await signIn(page, state.people.owner, state.password);
    await page.addInitScript(() => {
      (window as unknown as { __cls: number }).__cls = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as (PerformanceEntry & {
          value: number;
          hadRecentInput: boolean;
        })[]) {
          if (!e.hadRecentInput) (window as unknown as { __cls: number }).__cls += e.value;
        }
      }).observe({ type: "layout-shift", buffered: true });
    });
    // The organization and its members arrive late, so the skeletons are drawn first.
    await page.route(/\/api\/v1\/organizations\/[^/]+(\/members)?$/, async (r) => {
      await new Promise((res) => setTimeout(res, 400));
      await r.fallback();
    });
    await page.goto(`/o/${state.orgs.demo}/settings`);
    await expect(page.getByRole("heading", { name: "Transfer ownership" })).toBeVisible();
    await expect(page.getByLabel("Short name")).toBeVisible();
    await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
    await page.waitForTimeout(300);
    const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
    expect(cls).toBeLessThan(0.001);
    await ctx.close();
  });
}

test("type-to-confirm starts empty and disabled every time it opens (code B4)", async ({
  page,
  state,
}, info) => {
  test.skip(info.project.name !== "chromium", "behaviour, one engine");
  await signIn(page, state.people.owner, state.password);
  await page.goto(`/o/${state.orgs.demo}/settings`);
  await page.getByRole("button", { name: "Delete organization…" }).click();
  const dialog = page.getByRole("alertdialog", { name: /^Delete / });
  const del = dialog.getByRole("button", { name: "Delete organization" });
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("textbox").fill("Demo Agency");
  await expect(del).not.toHaveAttribute("aria-disabled", "true");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Delete organization…" }).click();
  await expect(dialog.getByRole("textbox")).toHaveValue("");
  await expect(del).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
});
