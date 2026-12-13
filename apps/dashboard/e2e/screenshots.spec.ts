import type { Page } from "@playwright/test";
import {
  apiAs,
  collectErrors,
  commentWithScreenshot,
  expect,
  freshMember,
  freshProject,
  signIn,
  test,
} from "./fixtures";

// Screenshots design §10.5 (part C): the screenshot figure in the thread's context card with its
// highlight, the zoomable viewer, Download, removing a screenshot (viewer and thread menu), a
// failed image load with Retry, and the ConsoleLog section that replaced the console table.

const thread = (page: Page) =>
  page
    .getByRole("region", { name: "Thread" })
    .or(page.getByRole("dialog", { name: "Thread" }))
    .first();

const figure = (page: Page) => thread(page).locator("figure[data-screenshot]");

/** The viewer image's scale, as the viewer writes it. */
const zoomOf = async (page: Page) => Number(await viewerImage(page).getAttribute("data-zoom"));

const viewer = (page: Page) => page.getByRole("dialog", { name: "Screenshot" });
const viewerImage = (page: Page) => viewer(page).locator("[data-stage] img");

/**
 * The fit scale for the stage as it is laid out now (lib/zoom.ts fitScale): the whole image,
 * never past its own pixels. Read from the stage's layout size each time, so a stage that
 * settles a little later (fonts, the footer wrapping) is compared with its own fit.
 */
const fitNow = (page: Page, img: { width: number; height: number }) =>
  viewer(page)
    .locator("[data-stage]")
    .evaluate((el, i) => Math.min(el.clientWidth / i.width, el.clientHeight / i.height, 1), img);

test.describe("@cross screenshots", () => {
  test("the seeded screenshot: highlight on the figure, toggle, viewer zoom and pan, Escape, Download", async ({
    page,
    state,
  }) => {
    const errors = collectErrors(page);
    await signIn(page, state.people.mod, state.password);
    const shot = state.screenshot;
    await page.goto(`/p/${state.projects.shop.id}/comments/${shot.commentId}`);
    const f = figure(page);
    const img = f.getByRole("img", { name: /^Screenshot of .* when the comment was written$/ });
    await expect(img).toBeVisible();
    // The bytes arrived and decoded: a real image, same origin, with the cookie.
    await expect
      .poll(() => img.evaluate((i) => (i as HTMLImageElement).naturalWidth))
      .toBe(shot.width);
    expect(await img.getAttribute("src")).toBe(`/api/v1/attachments/${shot.attachmentId}`);
    // The highlight sits where its fractions say, over the drawn image.
    const box = await img.boundingBox();
    const hl = await f.locator("[data-highlight]").boundingBox();
    if (!box || !hl) throw new Error("no boxes");
    expect(Math.abs(hl.x - (box.x + shot.highlight.x * box.width))).toBeLessThan(2);
    expect(Math.abs(hl.y - (box.y + shot.highlight.y * box.height))).toBeLessThan(2);
    expect(Math.abs(hl.width - shot.highlight.w * box.width)).toBeLessThan(2);
    await expect(f.locator("[data-pin]")).toBeVisible();
    await expect(f.getByText(`${shot.width} × ${shot.height}`, { exact: false })).toBeVisible();
    // Toggle off and on.
    const toggle = f.getByRole("button", { name: "Highlight" });
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await toggle.click();
    await expect(f.locator("[data-highlight]")).toHaveCount(0);
    await toggle.click();
    await expect(f.locator("[data-highlight]")).toHaveCount(1);

    // The viewer, opened from the keyboard so focus has somewhere to return in every engine.
    const open = f.getByRole("button", { name: "Open screenshot" });
    await open.focus();
    await page.keyboard.press("Enter");
    const v = viewer(page);
    await expect(v).toBeVisible();
    await expect(v.getByRole("button", { name: "Close" })).toBeFocused();
    await expect(viewerImage(page)).toBeVisible();
    // It opens at fit (data-zoom is written to 4 decimals).
    await expect
      .poll(async () => (await zoomOf(page)) - (await fitNow(page, shot)))
      .toBeCloseTo(0, 3);
    const fit = await zoomOf(page);
    expect(fit).toBeGreaterThan(0);
    expect(fit).toBeLessThanOrEqual(1);
    await expect(v.locator("[data-highlight]")).toBeVisible();
    // Keys: 1 = 100 %, + zooms in, 0 = fit.
    await page.keyboard.press("1");
    await expect.poll(() => zoomOf(page)).toBe(1);
    await page.keyboard.press("+");
    await expect.poll(() => zoomOf(page)).toBeCloseTo(1.25, 3);
    await expect(v.locator("output")).toHaveText("125 %");
    // Arrow keys pan.
    const before = await viewerImage(page).evaluate((i) => (i as HTMLElement).style.transform);
    await page.keyboard.press("ArrowLeft");
    await expect
      .poll(() => viewerImage(page).evaluate((i) => (i as HTMLElement).style.transform))
      .not.toBe(before);
    await page.keyboard.press("0");
    await expect
      .poll(async () => (await zoomOf(page)) - (await fitNow(page, shot)))
      .toBeCloseTo(0, 3);
    // Buttons.
    await v.getByRole("button", { name: "Zoom in" }).click();
    await expect
      .poll(async () => (await zoomOf(page)) - (await fitNow(page, shot)) * 1.25)
      .toBeCloseTo(0, 3);
    await v.getByRole("button", { name: "Zoom out" }).click();
    await expect
      .poll(async () => (await zoomOf(page)) - (await fitNow(page, shot)))
      .toBeCloseTo(0, 3);
    await v.getByRole("button", { name: "100 %" }).click();
    await expect.poll(() => zoomOf(page)).toBe(1);
    // Drag pans at 100 % (the image is larger than the stage on this viewport's height).
    const stage = await v.locator("[data-stage]").boundingBox();
    if (!stage) throw new Error("no stage");
    const t0 = await viewerImage(page).evaluate((i) => (i as HTMLElement).style.transform);
    await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
    await page.mouse.down();
    await page.mouse.move(stage.x + stage.width / 2 + 60, stage.y + stage.height / 2 + 60, {
      steps: 4,
    });
    await page.mouse.up();
    await expect
      .poll(() => viewerImage(page).evaluate((i) => (i as HTMLElement).style.transform))
      .not.toBe(t0);
    // The highlight toggle is shared with the figure.
    await v.getByRole("button", { name: "Highlight" }).click();
    await expect(v.locator("[data-highlight]")).toHaveCount(0);
    // Download: a same-origin link with the file name.
    const download = v.getByRole("link", { name: "Download" });
    await expect(download).toHaveAttribute("href", `/api/v1/attachments/${shot.attachmentId}`);
    await expect(download).toHaveAttribute("download", `overmark-${shot.commentId}.png`);
    // A moderator may remove it.
    await expect(v.getByRole("button", { name: /Remove screenshot/ })).toBeVisible();
    // Escape closes; focus returns to what opened it.
    await page.keyboard.press("Escape");
    await expect(v).toHaveCount(0);
    await expect(open).toBeFocused();
    await expect(f.locator("[data-highlight]")).toHaveCount(0);
    // With an icon button's tooltip showing (keyboard focus on "Zoom out"), one Escape still
    // closes the viewer (review R14).
    await page.keyboard.press("Enter");
    await expect(v).toBeVisible();
    await page.keyboard.press("1");
    await v.getByRole("button", { name: "Zoom out" }).focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(v.getByRole("button", { name: "Zoom out" })).toBeFocused();
    const fine = await page.evaluate(
      () => matchMedia("(hover: hover) and (pointer: fine)").matches,
    );
    if (fine) await expect(page.getByRole("tooltip", { name: "Zoom out" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(v).toHaveCount(0);
    await expect(open).toBeFocused();
    expect(errors).toEqual([]);
  });

  test("ConsoleLog: counts, filter, Show all, Show more, Copy console; no <pre> dump", async ({
    page,
    state,
  }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __copied: string[] };
      w.__copied = [];
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (t: string) => {
            w.__copied.push(t);
          },
        },
      });
    });
    const project = await freshProject(page, state);
    const owner = await apiAs(page, state, state.people.owner);
    const long = `Unhandled rejection: ${"at render (app.js:1:1)\n".repeat(20)}`;
    const { comment } = (await owner.post(`/projects/${project.id}/comments`, {
      body: "Console checks",
      url: `${state.host}/plain`,
      consoleLogs: [
        { level: "error", message: "First error", source: `${state.host}/a.js:1:2` },
        { level: "warn", message: "Slow network detected (×4)" },
        { level: "error", message: long },
        { level: "info", message: "Info line" },
        { level: "error", message: "Fourth" },
        { level: "error", message: "Fifth" },
        { level: "warn", message: "Seventh" },
      ],
    })) as { comment: { id: string } };
    await owner.close();
    await signIn(page, state.people.owner, state.password);
    await page.goto(`/p/${project.id}/comments/${comment.id}`);
    const t = thread(page);
    const log = t.getByRole("region", { name: "Console" });
    await expect(log).toBeVisible();
    await expect(log.getByText("4 errors")).toBeVisible();
    await expect(log.getByText("2 warnings")).toBeVisible();
    const list = log.getByRole("list", { name: "Console" });
    // Seven entries start as five.
    await expect(list.getByRole("listitem")).toHaveCount(5);
    await log.getByRole("button", { name: "Show all 7" }).click();
    await expect(list.getByRole("listitem")).toHaveCount(7);
    // The repeat count is a badge, not part of the message.
    await expect(list.getByText("×4", { exact: true })).toBeVisible();
    // The long message is clamped with Show more.
    const more = list.getByRole("button", { name: "Show more" });
    await expect(more).toHaveCount(1);
    await more.click();
    await expect(list.getByRole("button", { name: "Show less" })).toBeVisible();
    // Filter.
    await log.getByRole("radio", { name: "Warnings" }).click();
    await expect(list.getByRole("listitem")).toHaveCount(2);
    await log.getByRole("radio", { name: "Errors" }).click();
    await expect(list.getByRole("listitem")).toHaveCount(4);
    // Copy copies what is shown, one line each.
    await log.getByRole("button", { name: "Copy console" }).click();
    await expect(log.getByText("Copied")).toBeAttached();
    const copied = await page.evaluate(
      () => (window as unknown as { __copied: string[] }).__copied,
    );
    // One entry per shown row (the long message keeps its own line breaks).
    expect(copied.at(-1)?.match(/^\[(error|warn|info)\]/gm)).toEqual([
      "[error]",
      "[error]",
      "[error]",
      "[error]",
    ]);
    expect(copied.at(-1)).toContain(`[error] First error (${state.host}/a.js:1:2)`);
    await log.getByRole("radio", { name: "All" }).click();
    // No console inside Element details any more, and no <pre> or table anywhere for it.
    expect(await page.locator("main pre, main table").count()).toBe(0);
  });
});

test.describe("screenshots", () => {
  test("remove: from the viewer as moderator, from the menu as the author; a reporter on another's has no action", async ({
    page,
    state,
  }) => {
    const errors = collectErrors(page);
    const project = await freshProject(page, state);
    const rep = await freshMember(page, state, project.id, "reporter", "Rhea Reporter");
    const first = await commentWithScreenshot(rep.page, state, project.id);
    const second = await commentWithScreenshot(rep.page, state, project.id, {
      body: "Second screenshot comment",
    });
    // Another reporter sees both (invited-only projects show reporters every comment) but may
    // remove neither.
    const other = await freshMember(page, state, project.id, "reporter", "Otto Other");
    await other.page.goto(`/p/${project.id}/comments/${first}`);
    const ot = thread(other.page);
    await expect(figure(other.page).getByRole("img")).toBeVisible();
    await ot.getByRole("button", { name: "More actions" }).click();
    await expect(
      other.page.getByRole("menu", { name: "More actions" }).getByRole("menuitem", {
        name: /Remove screenshot/,
      }),
    ).toHaveCount(0);
    await other.page.keyboard.press("Escape");
    await figure(other.page).getByRole("button", { name: "Open screenshot" }).click();
    await expect(viewer(other.page)).toBeVisible();
    await expect(viewer(other.page).getByRole("button", { name: /Remove screenshot/ })).toHaveCount(
      0,
    );
    await other.page.context().close();

    // The moderator removes the first through the viewer.
    const mod = await freshMember(page, state, project.id, "moderator", "Mo Moderator");
    const p = mod.page;
    await p.goto(`/p/${project.id}/comments/${first}`);
    const list = p.getByRole("list", { name: "Comments" });
    const firstRow = list.locator(`li[data-id="${first}"]`);
    await expect(firstRow.locator("[data-has-screenshot]")).toHaveCount(1);
    await expect(firstRow.getByRole("link")).toContainText("has a screenshot");
    await figure(p).getByRole("button", { name: "Open screenshot" }).click();
    await viewer(p)
      .getByRole("button", { name: /Remove screenshot/ })
      .click();
    const confirm = p.getByRole("alertdialog", { name: "Remove the screenshot?" });
    await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    const removed = p.waitForResponse(
      (r) => r.request().method() === "DELETE" && r.url().endsWith(`/comments/${first}/screenshot`),
    );
    await confirm.getByRole("button", { name: "Remove screenshot" }).click();
    expect((await removed).status()).toBe(204);
    await expect(p.getByText("Screenshot removed")).toBeVisible();
    await expect(confirm).toHaveCount(0);
    await expect(viewer(p)).toHaveCount(0);
    await expect(figure(p)).toHaveCount(0);
    await expect(firstRow.locator("[data-has-screenshot]")).toHaveCount(0);
    // Focus did not drop to <body>.
    expect(await p.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
    // Gone on the server too.
    const after = await (await p.request.get(`/api/v1/comments/${first}`)).json();
    expect(after.comment.screenshot).toBeNull();
    await p.context().close();

    // The author removes the second from the thread's menu.
    await rep.page.goto(`/p/${project.id}/comments/${second}`);
    const rt = thread(rep.page);
    await expect(figure(rep.page).getByRole("img")).toBeVisible();
    await rt.getByRole("button", { name: "More actions" }).click();
    await rep.page
      .getByRole("menu", { name: "More actions" })
      .getByRole("menuitem", { name: /Remove screenshot/ })
      .click();
    await rep.page
      .getByRole("alertdialog", { name: "Remove the screenshot?" })
      .getByRole("button", { name: "Remove screenshot" })
      .click();
    await expect(figure(rep.page)).toHaveCount(0);
    await expect(rt.getByRole("button", { name: "More actions" })).toBeFocused();
    await rep.page.context().close();
    expect(errors).toEqual([]);
  });

  test("a failed image load shows Retry, and Retry loads it", async ({ page, state }) => {
    // The aborted request is the browser's own console line; nothing else may be logged.
    const errors = collectErrors(page, [/Failed to load resource/]);
    await signIn(page, state.people.mod, state.password);
    let fail = true;
    await page.route("**/api/v1/attachments/**", async (r) => {
      if (fail) await r.abort();
      else await r.fallback();
    });
    await page.goto(`/p/${state.projects.shop.id}/comments/${state.screenshot.commentId}`);
    const f = figure(page);
    await expect(f.getByText("Couldn’t load the screenshot.")).toBeVisible();
    fail = false;
    await f.getByRole("button", { name: "Retry" }).click();
    const img = f.getByRole("img");
    await expect(img).toBeVisible();
    await expect
      .poll(() => img.evaluate((i) => (i as HTMLImageElement).naturalWidth))
      .toBe(state.screenshot.width);
    await page.unrouteAll();
    expect(errors).toEqual([]);
  });
});
