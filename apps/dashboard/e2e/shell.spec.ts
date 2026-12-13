import { expect, signIn, test } from "./fixtures";

// Dashboard design §11.3 `shell`: switcher, create organization when allowed, the reporter's
// reduced sidebar, the moderator's project tabs, the instance-admin bar in Other Co, and a theme
// that persists without a flash. At desktop, tablet and phone widths.

import type { Page } from "@playwright/test";

/** The visible navigation: the sidebar from 1024 px, else the drawer (opened here). */
const nav = async (page: Page) => {
  await expect(page.locator("#content")).toBeVisible();
  const toggle = page.getByRole("button", { name: "Open navigation" });
  if (await toggle.isVisible()) {
    await toggle.click();
    return page.getByRole("dialog", { name: "Navigation" });
  }
  return page.locator("[data-slot=sidebar-container]");
};

test.describe("@responsive shell", () => {
  test("switcher lists organizations and switches; Other Co shows the instance-admin bar", async ({
    page,
    state,
  }) => {
    await signIn(page, state.people.owner, state.password);
    await page.goto(`/o/${state.orgs.demo}/projects`);
    const n = await nav(page);
    await n.getByRole("button", { name: "Organization: Demo Agency, switch" }).click();
    const menu = page.getByRole("menu", { name: "Organizations" });
    await expect(menu.getByRole("menuitemradio", { name: /Demo Agency/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(menu.getByRole("menuitem", { name: "New organization" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "All organizations" })).toBeVisible();
    await menu.getByRole("menuitemradio", { name: /Demo Agency/ }).click();
    await expect(page).toHaveURL(new RegExp(`/o/${state.orgs.demo}/projects$`));
    await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();

    await page.goto(`/o/${state.other.orgId}/projects`);
    await expect(page.getByText(/You’re viewing\s+Other Co\s+as instance admin/)).toBeVisible();
    await expect(page.getByRole("main").getByRole("link", { name: "Other Site" })).toBeVisible();
  });

  test("create organization (instance admin), then it is current", async ({ page, state }) => {
    await signIn(page, state.people.owner, state.password);
    await page.goto("/inbox");
    const n = await nav(page);
    await n.getByRole("button", { name: /^Organization:/ }).click();
    await page
      .getByRole("menu", { name: "Organizations" })
      .getByRole("menuitem", { name: "New organization" })
      .click();
    const dialog = page.getByRole("dialog", { name: "New organization" });
    await expect(dialog.getByLabel("Name")).toBeVisible();
    await dialog.getByRole("button", { name: "Create organization" }).click();
    await expect(dialog.getByText("Enter a name.")).toBeVisible();
    const name = `Studio ${Date.now().toString(36)}`;
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/o\/[^/]+\/projects$/);
    await expect(page.getByText(`Created ${name}`)).toBeVisible();
    // The dialog has closed (after its exit) before the navigation is looked for.
    await expect(dialog).toHaveCount(0);
    const after = await nav(page);
    await expect(
      after.getByRole("button", { name: `Organization: ${name}, switch` }),
    ).toBeVisible();
  });

  test("a reporter gets the reduced app: no switcher, no settings, no +, Comments tab only", async ({
    page,
    state,
  }) => {
    await signIn(page, state.people.reporter, state.password);
    await page.goto(`/p/${state.projects.shop.id}/comments`);
    await expect(page.getByRole("navigation", { name: "Project" })).toHaveText("Comments");
    const n = await nav(page);
    await expect(n.getByRole("link", { name: "Shop" })).toBeVisible();
    await expect(n.getByRole("button", { name: /^Organization:/ })).toHaveCount(0);
    await expect(n.getByRole("link", { name: "Settings" })).toHaveCount(0);
    await expect(n.getByRole("button", { name: "New project" })).toHaveCount(0);
    await expect(n.getByRole("link", { name: "Instance" })).toHaveCount(0);
    await page.goto(`/p/${state.projects.shop.id}/settings`);
    await expect(page.getByText("You don’t have access to this.")).toBeVisible();
  });

  test("a moderator's tabs; the owner's tabs", async ({ page, state }) => {
    await signIn(page, state.people.mod, state.password);
    await page.goto(`/p/${state.projects.shop.id}`);
    await expect(page).toHaveURL(/\/comments$/);
    await expect(page.getByRole("navigation", { name: "Project" })).toHaveText("Comments");
    await page.context().clearCookies();
    await signIn(page, state.people.owner, state.password);
    await page.goto(`/p/${state.projects.shop.id}/comments`);
    // Integrations with `can.webhooks` (MCP and webhooks design §4.2).
    await expect(page.getByRole("navigation", { name: "Project" })).toHaveText(
      "CommentsInstallPeopleSettingsIntegrations",
    );
  });

  test("theme: Dark persists through reload without a flash; System clears it", async ({
    page,
    state,
  }) => {
    await signIn(page, state.people.admin, state.password);
    await page.goto("/account");
    const account = page.getByRole("button", { name: /^Account:/ });
    (await account.first().isVisible())
      ? await account.first().click()
      : await account.last().click();
    await page.getByRole("menuitemradio", { name: "Dark" }).last().click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    // The server paints it into the document: present before any script runs.
    const html = await (await page.request.get("/account")).text();
    expect(html).toContain('data-theme="dark"');
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    // The neutral dark canvas, oklch(0.165 0.004 286). Browsers report the computed colour in its
    // own notation; a 1 px canvas turns it into sRGB bytes.
    const bg = await page.evaluate(() => {
      const ctx = document.createElement("canvas").getContext("2d");
      if (!ctx) return "";
      ctx.fillStyle = getComputedStyle(document.body).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return `rgb(${r}, ${g}, ${b})`;
    });
    expect(bg).toBe("rgb(14, 14, 16)");
    (await page
      .getByRole("button", { name: /^Account:/ })
      .first()
      .isVisible())
      ? await page
          .getByRole("button", { name: /^Account:/ })
          .first()
          .click()
      : await page
          .getByRole("button", { name: /^Account:/ })
          .last()
          .click();
    await page.getByRole("menuitemradio", { name: "System" }).last().click();
    await expect(page.locator("html")).not.toHaveAttribute("data-theme", /.*/);
  });

  test("the drawer and menus are keyboard operable; focus returns", async ({
    page,
    state,
  }, info) => {
    test.skip(info.project.name !== "chromium-phone", "drawer is narrow-only");
    await signIn(page, state.people.owner, state.password);
    await page.goto("/inbox");
    const toggle = page.getByRole("button", { name: "Open navigation" });
    await toggle.focus();
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    await expect(drawer).toBeVisible();
    await expect(page.getByRole("button", { name: "Close navigation" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(toggle).toBeFocused();
  });
});

// Review H1: a dialog sits in the middle of the viewport at desktop and tablet widths (Chromium
// and WebKit); on phones it is a bottom sheet across the full width.
test.describe("@cross dialog position", () => {
  for (const vp of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "tablet", width: 820, height: 1180 },
    { name: "phone", width: 390, height: 844 },
  ] as const) {
    test(`dialogs are centred (${vp.name})`, async ({ page, state }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await signIn(page, state.people.owner, state.password);
      await page.goto(`/o/${state.orgs.demo}/settings/members`);
      await page.getByRole("button", { name: "Invite admin" }).click();
      const dialog = page.getByRole("dialog", { name: /Invite/ });
      await expect(dialog).toBeVisible();
      // Wait for the opening transition (translate/scale) to finish.
      await page.waitForTimeout(400);
      const box = await dialog.boundingBox();
      if (!box) throw new Error("no dialog box");
      if (vp.name === "phone") {
        expect(Math.round(box.x)).toBe(0);
        expect(Math.round(box.width)).toBe(vp.width);
        expect(Math.abs(box.y + box.height - vp.height)).toBeLessThanOrEqual(1);
      } else {
        const left = box.x;
        const right = vp.width - (box.x + box.width);
        const top = box.y;
        const bottom = vp.height - (box.y + box.height);
        expect(left).toBeGreaterThan(16);
        expect(Math.abs(left - right)).toBeLessThanOrEqual(2);
        expect(Math.abs(top - bottom)).toBeLessThanOrEqual(2);
      }
    });
  }
});
