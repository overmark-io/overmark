import { createRequire } from "node:module";
import type { Browser, Page } from "@playwright/test";
import { expect, signIn, test } from "./fixtures";

// Dashboard design §11.3 `a11y`: axe-core on every screen in both themes (no serious or critical
// violation), and a keyboard-only walk: skip link, sidebar, list, thread, dialog open and focus
// return. The documents' CSP forbids inline scripts, so axe runs in a context that bypasses it.

const axeSource = createRequire(import.meta.url)("axe-core").source as string;

async function axe(page: Page): Promise<string[]> {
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
    const r = await w.axe.run(document, {
      resultTypes: ["violations"],
      runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"],
    });
    return r.violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => `${v.id}: ${JSON.stringify(v.nodes.map((n) => n.target).slice(0, 3))}`);
  });
}

async function ctxFor(browser: Browser, scheme: "light" | "dark", baseURL: string) {
  const ctx = await browser.newContext({ colorScheme: scheme, bypassCSP: true, baseURL });
  return ctx.newPage();
}

for (const scheme of ["light", "dark"] as const) {
  test(`axe: no serious or critical violation on any screen (${scheme})`, async ({
    browser,
    state,
  }) => {
    test.slow();
    const page = await ctxFor(browser, scheme, state.instance);
    const shop = state.projects.shop.id;
    const screens = [
      "/inbox",
      "/inbox?list=mentions",
      `/inbox/${state.comments.subscribe}`,
      `/p/${shop}/comments`,
      `/p/${shop}/comments/${state.comments.diagnostics}`,
      `/p/${shop}/comments/${state.comments.long}`,
      `/p/${shop}/install`,
      `/p/${shop}/settings`,
      `/p/${shop}/people`,
      `/p/${shop}/integrations`,
      `/p/${shop}/integrations/webhooks/${state.webhooks.shopEndpointId}`,
      `/o/${state.orgs.demo}/projects`,
      `/o/${state.orgs.demo}/settings`,
      `/o/${state.orgs.demo}/settings/members`,
      `/o/${state.orgs.demo}/settings/api-keys`,
      `/o/${state.orgs.demo}/settings/agents`,
      `/o/${state.orgs.demo}/settings/branding`,
      `/o/${state.orgs.demo}/settings/branding/preview`,
      `/o/${state.orgs.demo}/settings/audit`,
      "/account",
      "/account/sessions",
      "/account/notifications",
      "/admin/settings",
      "/admin/organizations",
      "/admin/audit",
      "/not-a-page",
    ];
    const found: string[] = [];
    for (const path of ["/sign-in", "/forgot-password"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      for (const v of await axe(page)) found.push(`${path} ${v}`);
    }
    await signIn(page, state.people.owner, state.password);
    for (const path of screens) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expect(page.locator("h1").first(), path).toBeAttached();
      for (const v of await axe(page)) found.push(`${path} ${v}`);
    }
    expect(found).toEqual([]);
    await page.context().close();
  });
}

test("keyboard only: skip link, sidebar, list, thread, dialog and focus return", async ({
  page,
  state,
}) => {
  await signIn(page, state.people.owner, state.password);
  await page.goto(`/p/${state.projects.shop.id}/comments`);
  await expect(page.getByRole("list", { name: "Comments" })).toBeVisible();
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#content")).toBeFocused();

  // Into the list by Tab, then open a row with Enter.
  const firstRow = page.getByRole("list", { name: "Comments" }).getByRole("link").first();
  for (let i = 0; i < 40 && !(await firstRow.evaluate((e) => e === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
  }
  await expect(firstRow).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/comments\/[^/?]+/);
  const t = page.getByRole("region", { name: "Thread" });
  await expect(t.getByRole("button", { name: "More actions" })).toBeVisible();

  // A menu by keyboard; a dialog opened from it returns focus to the menu's trigger.
  const more = t.getByRole("button", { name: "More actions" });
  await more.focus();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("menu", { name: "More actions" }).getByRole("menuitemcheckbox").first(),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await page.keyboard.press("?");
  // `?` only works with focus in the main region outside fields: the button counts.
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
  await expect(more).toBeFocused();

  // The sidebar is reachable and marks the current item.
  await expect(
    page.locator("[data-slot=sidebar-container]").getByRole("link", { name: "Shop" }),
  ).toHaveAttribute("aria-current", "page");
});

test("reduced motion: no transition longer than 1 ms on menus, dialogs and the sheet", async ({
  browser,
  state,
}) => {
  const ctx = await browser.newContext({ reducedMotion: "reduce", baseURL: state.instance });
  const page = await ctx.newPage();
  await signIn(page, state.people.owner, state.password);
  await page.goto(`/p/${state.projects.shop.id}/comments`);
  await expect(page.getByRole("list", { name: "Comments" })).toBeVisible();
  // Old primitives (still on the Part B screens) and the shadcn parts (restyle design §10.2),
  // each with its menu or dialog open. Every new selector must match: a missing element fails.
  const check = (selectors: string[], required: boolean) =>
    page.evaluate(
      ({ selectors, required }) => {
        const ms = (v: string) =>
          Math.max(
            ...v.split(",").map((d) => Number.parseFloat(d) * (d.trim().endsWith("ms") ? 1 : 1000)),
          );
        const out: string[] = [];
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (!el) {
            if (required) out.push(`${sel} missing`);
            continue;
          }
          const cs = getComputedStyle(el);
          if (ms(cs.transitionDuration) > 1) out.push(`${sel} ${cs.transitionDuration}`);
          if (ms(cs.animationDuration) > 1) out.push(`${sel} animation ${cs.animationDuration}`);
        }
        return out;
      },
      { selectors, required },
    );
  const slow = [
    ...(await check(
      [
        "[data-slot=sidebar-menu-button]",
        "[data-slot=sidebar-group-action]",
        "[data-slot=toggle-group-item]",
        "[data-row]",
        "[data-slot=button]",
      ],
      true,
    )),
  ];
  // Project tabs are navigation links styled as tabs; the inbox's are Radix Tabs.
  await page.goto("/inbox");
  await expect(page.getByRole("tablist", { name: "Inbox lists" })).toBeVisible();
  slow.push(...(await check(["[data-slot=tabs-trigger]", "[data-slot=switch]"], true)));
  await page.goto(`/p/${state.projects.shop.id}/comments`);
  await expect(page.getByRole("list", { name: "Comments" })).toBeVisible();
  // A thread's menu and the assignee popover.
  await page.getByRole("list", { name: "Comments" }).getByRole("link").first().click();
  const t = page.getByRole("region", { name: "Thread" });
  await t.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menu", { name: "More actions" })).toBeVisible();
  slow.push(...(await check(["[data-slot=dropdown-menu-content]"], true)));
  await page.keyboard.press("Escape");
  await t.getByRole("button", { name: /^(Assign|Assigned to)/ }).click();
  await expect(
    page.getByRole("dialog", { name: "Assign to" }).getByRole("option").first(),
  ).toBeVisible();
  slow.push(...(await check(["[data-slot=popover-content]", "[data-slot=command-item]"], true)));
  await page.keyboard.press("Escape");
  await t.getByRole("button", { name: "Element details" }).click();
  slow.push(...(await check(["[data-slot=collapsible-trigger] svg"], true)));
  await page.getByRole("button", { name: /^Account:/ }).click();
  await expect(page.getByRole("menu", { name: "Account" })).toBeVisible();
  slow.push(
    ...(await check(["[data-slot=dropdown-menu-content]", "[data-slot=dropdown-menu-item]"], true)),
  );
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Organization:/ }).click();
  await page.getByRole("menuitem", { name: "New organization" }).click();
  await expect(page.getByRole("dialog", { name: "New organization" })).toBeVisible();
  slow.push(
    ...(await check(
      ["[data-slot=dialog-content]", "[data-slot=dialog-overlay]", "[data-slot=button]"],
      true,
    )),
  );
  expect(slow).toEqual([]);
  await ctx.close();
});
