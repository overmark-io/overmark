import { commentButton, expect, rest, test, widget } from "./fixtures";
import { instanceUrl } from "./harness-config";

// Loading and triggers (widget design §1, §2, §11.3 `loading`).

const appRequests = (page: import("@playwright/test").Page) => {
  const urls: string[] = [];
  const instance = new URL(instanceUrl()).origin;
  page.on("request", (r) => {
    if (new URL(r.url()).origin === instance) urls.push(new URL(r.url()).pathname);
  });
  return urls;
};

test.describe("loading @cross", () => {
  test("nothing but w.js loads until a trigger; each trigger opens the widget", async ({
    page,
  }) => {
    const urls = appRequests(page);
    await page.goto("/plain");
    await page.waitForTimeout(1800);
    expect(urls).toEqual(["/w.js"]);

    // Element trigger
    await page.locator("#report-bug").click();
    await expect(widget(page).getByRole("dialog")).toBeVisible();
    expect(urls.some((u) => /^\/w\/app\.[0-9a-f]{16}\.js$/.test(u))).toBe(true);
    await widget(page).getByRole("button", { name: "Close" }).click();
    await expect(widget(page).getByRole("dialog")).toHaveCount(0);

    // #overmark link: opens and leaves the address bar
    await page.locator("#hash-link").click();
    await expect(widget(page).getByRole("dialog")).toBeVisible();
    expect(page.url()).not.toContain("#overmark");
    await widget(page).getByRole("button", { name: "Close" }).click();

    // JavaScript API
    await page.evaluate(() =>
      (window as unknown as { Overmark: { open(): void } }).Overmark.open(),
    );
    await expect(widget(page).getByRole("dialog")).toBeVisible();
    await widget(page).getByRole("button", { name: "Close" }).click();

    // Hotkey
    await page.locator("body").click({ position: { x: 5, y: 300 } });
    await page.keyboard.press("Alt+Shift+KeyO");
    await expect(widget(page).getByRole("dialog")).toBeVisible();
  });

  test("a stale loader recovers when its bundle is gone", async ({ page }) => {
    let failed = false;
    await page.route(/\/w\/app\.[0-9a-f]{16}\.js$/, (r) => {
      if (failed) return r.fallback();
      failed = true;
      // Not cacheable: in a real upgrade the fresh loader names another bundle, but here the
      // URL is the same and WebKit would otherwise reuse this 404.
      return r.fulfill({ status: 404, body: "gone", headers: { "cache-control": "no-store" } });
    });
    await page.goto("/plain#overmark");
    await expect(widget(page).getByRole("dialog")).toBeVisible();
    expect(failed).toBe(true);
  });
});

test.describe
  .serial("loading settings", () => {
    test("a trigger the project switched off does nothing; the cache keeps the loader quiet", async ({
      page,
      state,
    }) => {
      const owner = await rest(state, state.people.owner);
      await owner("PATCH", `/projects/${state.projects.lab.id}`, {
        settings: { triggers: { element: false } },
      });
      try {
        const urls = appRequests(page);
        await page.goto("/lab/plain");
        // The hotkey loads the bundle and writes the trigger cache.
        await page.keyboard.press("Alt+Shift+KeyO");
        await expect(widget(page).getByRole("dialog")).toBeVisible();
        await widget(page).getByRole("button", { name: "Close" }).click();
        await page.locator("#report-bug").click();
        await page.waitForTimeout(500);
        await expect(widget(page).getByRole("dialog")).toHaveCount(0);
        // A new page load: the cached settings say element triggers are off, so clicking it
        // loads nothing.
        urls.length = 0;
        await page.goto("/lab/plain");
        await page.locator("#report-bug").click();
        await page.waitForTimeout(800);
        expect(urls.filter((u) => u.startsWith("/w/"))).toEqual([]);
      } finally {
        await owner("PATCH", `/projects/${state.projects.lab.id}`, {
          settings: { triggers: { element: true } },
        });
      }
    });
  });

test("the toolbar keys C, I and P act with focus in the toolbar", async ({ page, state }) => {
  await page.goto(`/plain#overmark-invite=${state.invites.reporter}`);
  await widget(page).getByLabel("Your name").fill("Keys");
  await widget(page).getByRole("button", { name: "Start commenting" }).click();
  await expect(commentButton(page)).toBeFocused();
  await page.keyboard.press("p");
  await expect(widget(page).locator(".panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(widget(page).locator(".panel")).toHaveCount(0);
  // Focus returns to what opened the panel: the button that had focus when P was pressed.
  await expect(commentButton(page)).toBeFocused();
  await page.keyboard.press("i");
  await expect(widget(page).getByRole("tab", { name: /Inbox/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(widget(page).locator(".panel")).toHaveCount(0);
  await expect(commentButton(page)).toBeFocused();
  await page.keyboard.press("c");
  await expect(widget(page).locator(".hintbar")).toBeVisible();
});
