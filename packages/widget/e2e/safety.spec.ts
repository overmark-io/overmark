import {
  collectErrors,
  expect,
  joinAsGuest,
  pageButton,
  panel,
  test,
  thread,
  widget,
} from "./fixtures";

// Rendering safety (widget design §9, §11.3 `safety`): bodies, names, page titles, selectors,
// XPaths and snippets with markup and script are seeded; nothing runs and nothing is parsed
// as HTML.

test.describe("safety @cross", () => {
  test("seeded markup and script stay text; nothing executes", async ({ page, state }) => {
    const errors = collectErrors(page);
    await page.addInitScript(() => {
      // Any attempt to run seeded script sets this; `alert` would block.
      (window as unknown as { alert: () => void }).alert = () => {
        (window as unknown as { __xss: number }).__xss = 99;
      };
    });
    await joinAsGuest(page, state, "/plain", "Safety Guest");
    await pageButton(page).click();
    const row = panel(page).locator(".row").filter({ hasText: "onerror" });
    await expect(row).toBeVisible();
    // The name and body are text: no <img> inside the widget at all.
    await expect(row).toContainText('<img src=x onerror="window.__xss=1">');
    await expect(row.locator(".chip")).toHaveText("Guest");
    await row.click();
    await expect(thread(page)).toContainText('<img src=x onerror="window.__xss=1">');
    // Opening the thread marks it read (POST …/read). Navigating while that request is in
    // flight cancels it, and WebKit logs a cancelled cross-origin fetch as "Fetch API cannot load
    // … due to access control checks" (seen locally in .xano/tmp/s7-fixes). The row loses its
    // unread mark once the request is done.
    await expect(row).not.toHaveClass(/is-unread/);

    // The hostile page: title, selector, XPath and snippet with markup; replies too.
    await page.goto("/p/plain/hostile");
    await expect(widget(page).locator('[role="toolbar"]')).toBeVisible();
    await pageButton(page).click();
    const hostile = panel(page).locator(".row").filter({ hasText: "javascript:" });
    await expect(hostile).toBeVisible();
    await hostile.click();
    const t = thread(page);
    await expect(t).toContainText("<script>window.__xss=2</script>");
    await expect(t).toContainText('<iframe srcdoc="<script>parent.__xss=7</script>">');
    // `javascript:` stays text; only the https URL is a link, with a checked href.
    const links = t.locator("a");
    const hrefs = await links.evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
    for (const h of hrefs) expect(h).toMatch(/^https?:\/\//);
    expect(hrefs.some((h) => h.startsWith("https://example.com/"))).toBe(true);
    await expect(t.locator('a[href^="javascript"]')).toHaveCount(0);

    const parsed = await page.evaluate(() => {
      const root = document.querySelector("[data-overmark]")?.shadowRoot;
      return {
        xss: (window as unknown as { __xss?: number }).__xss ?? null,
        tags: root ? [...root.querySelectorAll("img, script, iframe, b, svg[onload]")].length : -1,
        pageImgs: [...document.querySelectorAll("img[onerror]")].length,
      };
    });
    expect(parsed).toEqual({ xss: null, tags: 0, pageImgs: 0 });
    expect(errors).toEqual([]);
  });
});
