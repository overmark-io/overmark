import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, signIn, test } from "./fixtures";

// Dashboard design §11.3 `visual`: screenshots of key screens × 3 widths × 2 themes into
// `test-results/shots` for review. Not compared (no pixel baselines). OVERMARK_SHOTS_DIR sends
// them elsewhere (the part C review keeps its set under .xano/tmp/dash-c/shots).

const WIDTHS = [
  { name: "phone", width: 390, height: 844 },
  { name: "tablet", width: 820, height: 1180 },
  { name: "desktop", width: 1440, height: 900 },
] as const;

const out =
  process.env.OVERMARK_SHOTS_DIR ?? join(import.meta.dirname, "..", "test-results", "shots");

async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator("[aria-busy='true']")).toHaveCount(0, { timeout: 10_000 });
}

test.describe("visual", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "screenshots on Chromium");
  for (const scheme of ["light", "dark"] as const) {
    for (const w of WIDTHS) {
      test(`key screens at ${w.name} (${scheme})`, async ({ browser, state }, info) => {
        test.skip(info.project.name !== "chromium", "one project takes the screenshots");
        test.slow();
        mkdirSync(out, { recursive: true });
        const ctx = await browser.newContext({
          baseURL: state.instance,
          colorScheme: scheme,
          viewport: { width: w.width, height: w.height },
          hasTouch: w.name !== "desktop",
          isMobile: w.name === "phone",
          deviceScaleFactor: 1,
        });
        const page = await ctx.newPage();
        const shot = async (name: string) => {
          await settle(page);
          await page.screenshot({ path: join(out, `${name}-${w.name}-${scheme}.png`) });
        };
        const shop = state.projects.shop.id;
        await page.goto("/sign-in");
        await shot("01-sign-in");
        await signIn(page, state.people.mod, state.password);
        await page.goto(`/p/${shop}/comments`);
        await shot("02-comments-list");
        await page.goto(
          `/p/${shop}/comments?status=open,in_progress,resolved&page=%2Fdash%2Fpricing`,
        );
        await shot("03-comments-filtered");
        await page.goto(`/p/${shop}/comments/${state.comments.diagnostics}`);
        await shot("04-thread-context");
        await page.goto(`/p/${shop}/comments/${state.comments.long}`);
        const field = page.getByRole("combobox", { name: "Reply" });
        await field.fill("Thanks @");
        await expect(page.getByRole("listbox", { name: "People to mention" })).toBeVisible();
        await shot("05-thread-replies-mention");
        await page.goto(`/p/${shop}/comments?q=zzzz-nothing`);
        await shot("06-comments-empty-filtered");
        await page.route("**/api/v1/projects/*/comments?*", (r) => r.abort());
        await page.goto(`/p/${shop}/comments?q=error-state`);
        await expect(page.getByText("Couldn’t load this.", { exact: false })).toBeVisible({
          timeout: 15_000,
        });
        await shot("07-comments-error");
        await page.unrouteAll();
        await page.route("**/api/v1/projects/*/comments?*", async (r) => {
          await new Promise((res) => setTimeout(res, 4000));
          await r.fallback();
        });
        await page.goto(`/p/${shop}/comments?q=loading`);
        await page.waitForTimeout(700);
        await page.screenshot({ path: join(out, `08-comments-loading-${w.name}-${scheme}.png`) });
        await page.unrouteAll({ behavior: "ignoreErrors" });
        await page.context().clearCookies();
        await signIn(page, state.people.reporter, state.password);
        await page.goto("/inbox?list=mentions");
        await shot("09-inbox-mentions");
        await page.goto("/inbox");
        await shot("10-inbox-reporter-mine");
        await page.goto(`/p/${shop}/comments/${state.comments.bean}`);
        await shot("11-reporter-thread-readonly");
        await page.context().clearCookies();
        await signIn(page, state.people.owner, state.password);
        for (const [name, path] of [
          ["12-org-projects", `/o/${state.orgs.demo}/projects`],
          ["13-org-members", `/o/${state.orgs.demo}/settings/members`],
          ["14-org-api-keys", `/o/${state.orgs.demo}/settings/api-keys`],
          ["15-org-audit", `/o/${state.orgs.demo}/settings/audit`],
          ["16-project-install", `/p/${shop}/install`],
          ["17-project-settings", `/p/${shop}/settings`],
          ["18-project-people", `/p/${shop}/people`],
          ["19-account", "/account"],
          ["20-sessions", "/account/sessions"],
          ["21-admin-settings", "/admin/settings"],
          ["22-inbox-owner-empty", "/inbox?unread=1&list=mentions"],
          ["27-org-agents", `/o/${state.orgs.demo}/settings/agents`],
          ["28-project-integrations", `/p/${shop}/integrations`],
          [
            "29-webhook-detail",
            `/p/${shop}/integrations/webhooks/${state.webhooks.shopEndpointId}`,
          ],
        ] as const) {
          await page.goto(path);
          await shot(name);
        }
        // One open dialog (review H1: dialogs sat in the top-left corner).
        await page.goto(`/o/${state.orgs.demo}/settings/members`);
        await page.getByRole("button", { name: "Invite admin" }).click();
        await expect(page.getByRole("dialog", { name: /Invite/ })).toBeVisible();
        await page.waitForTimeout(400);
        await shot("23-dialog-invite");
        await page.keyboard.press("Escape");
        // Screenshots design §10.5: the thread with a screenshot and its console, the console
        // section scrolled into view, the viewer.
        await page.context().clearCookies();
        await signIn(page, state.people.mod, state.password);
        await page.goto(`/p/${shop}/comments/${state.screenshot.commentId}`);
        const figureImg = page.locator("figure[data-screenshot] img");
        await expect
          .poll(() => figureImg.evaluate((i) => (i as HTMLImageElement).naturalWidth))
          .toBeGreaterThan(0);
        await shot("24-thread-screenshot");
        await page
          .getByRole("region", { name: "Console" })
          .evaluate((el) => el.scrollIntoView({ block: "center" }));
        await shot("25-thread-console");
        await page.getByRole("button", { name: "Open screenshot" }).click();
        await expect(page.locator("[data-stage] img")).toBeVisible();
        await page.waitForTimeout(400);
        await shot("26-screenshot-viewer");
        await page.keyboard.press("1");
        await page.waitForTimeout(300);
        await shot("27-screenshot-viewer-100");
        await ctx.close();
      });
    }
  }
});
