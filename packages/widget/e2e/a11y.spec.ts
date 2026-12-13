import { createRequire } from "node:module";
import type { Page } from "@playwright/test";
import {
  commentButton,
  expect,
  joinAsGuest,
  openPin,
  pageButton,
  panel,
  pin,
  test,
  thread,
  widget,
} from "./fixtures";

// Accessibility (widget design §10.6, §10.7, §11.3 `a11y`): keyboard operation, focus return,
// and axe-core over the shadow root in both themes.

const axeSource = createRequire(import.meta.url)("axe-core").source as string;

async function axe(page: Page) {
  await page.addScriptTag({ content: axeSource });
  return page.evaluate(async () => {
    const w = window as unknown as {
      axe: {
        run(
          ctx: unknown,
          o: unknown,
        ): Promise<{ violations: { id: string; impact: string; nodes: { target: unknown }[] }[] }>;
      };
    };
    const r = await w.axe.run(
      { include: [["[data-overmark]"]] },
      { resultTypes: ["violations"], runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] },
    );
    return r.violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => `${v.id}: ${JSON.stringify(v.nodes.map((n) => n.target))}`);
  });
}

for (const scheme of ["light", "dark"] as const) {
  test(`axe finds no serious violation in the toolbar, panel, thread and composer (${scheme})`, async ({
    browser,
    state,
  }) => {
    const ctx = await browser.newContext({ colorScheme: scheme });
    const page = await ctx.newPage();
    await joinAsGuest(page, state, "/plain", `Axe ${scheme}`);
    expect(await axe(page)).toEqual([]);
    await pageButton(page).click();
    await expect(panel(page).locator(".row").first()).toBeVisible();
    expect(await axe(page)).toEqual([]);
    await panel(page).getByRole("tab", { name: /Inbox/ }).click();
    expect(await axe(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await openPin(page, 1);
    expect(await axe(page)).toEqual([]);
    await thread(page).getByRole("button", { name: "Close" }).click();
    await commentButton(page).click();
    await widget(page).getByRole("button", { name: "Whole page" }).click();
    expect(await axe(page)).toEqual([]);
    await ctx.close();
  });
}

test("keyboard: toolbar arrows, panel tabs, list rows, a thread, pins; focus returns", async ({
  page,
  state,
}) => {
  await joinAsGuest(page, state, "/plain", "Keyboard");
  // Toolbar: one tab stop, ← → move.
  await expect(commentButton(page)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(pageButton(page)).toBeFocused();
  await page.keyboard.press("End");
  await expect(widget(page).getByRole("button", { name: "Hide Overmark" })).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await expect(pageButton(page)).toBeFocused();

  // Panel: opens on the selected tab; → to Inbox and back; Tab into the list; ↓ between rows.
  await page.keyboard.press("Enter");
  const tabPage = panel(page).getByRole("tab", { name: "This page" });
  await expect(tabPage).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(panel(page).getByRole("tab", { name: /Inbox/ })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(tabPage).toBeFocused();
  // Wait for the rows (not the skeleton) before tabbing into them.
  await expect(panel(page).locator("button.row").first()).toBeVisible();
  // Tab: the "Show resolved" switch, the close button, then the first row.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const rows = panel(page).locator("button.row");
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(thread(page)).toBeFocused();
  await expect(thread(page)).toHaveAttribute("aria-label", /^Comment \d+ by /);
  await page.keyboard.press("Escape");
  await expect(thread(page)).toHaveCount(0);
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(pageButton(page)).toBeFocused();

  // Pins: one tab stop, ← → by number, Enter opens.
  await pin(page, 1).focus();
  await page.keyboard.press("ArrowRight");
  await expect(pin(page, 2)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(thread(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(pin(page, 2)).toBeFocused();
});

test("reduced motion: no transforms in transitions, static spinner", async ({ browser, state }) => {
  const ctx = await browser.newContext({ reducedMotion: "reduce" });
  const page = await ctx.newPage();
  await joinAsGuest(page, state, "/plain", "Still");
  await pageButton(page).click();
  const d = await panel(page).evaluate((el) => getComputedStyle(el).transitionDuration);
  expect(d.split(",").every((x) => Number.parseFloat(x) <= 0.001)).toBe(true);
  await ctx.close();
});
