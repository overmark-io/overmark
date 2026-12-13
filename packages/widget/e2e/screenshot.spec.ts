import type { Page } from "@playwright/test";
import {
  commentButton,
  composer,
  composerField,
  type DemoState,
  expect,
  fresh,
  joinAsGuest,
  pins,
  rest,
  signInAccount,
  test,
  thread,
  widget,
} from "./fixtures";

// Screenshots (screenshots design §10.4): capture on /shots and what the stored image holds,
// removing before sending, the lightbox, upload failure, the strict-CSP fallback, console
// capture, the project switch, and a big page. Pixels are read from the stored image through the
// API and decoded in the page.

const shotSlot = (page: Page) => composer(page).locator(".shot");
const send = (page: Page) => composer(page).getByRole("button", { name: "Comment", exact: true });

/** Violations of the page's CSP, recorded from the first script on. */
async function recordCsp(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) =>
      w.__csp.push(`${e.violatedDirective} ${String(e.blockedURI).slice(0, 4)}`),
    );
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
}

/** Pick mode, then a click on `selector` (at `dx`, `dy` in its box). */
async function pickAt(page: Page, selector: string, dx = 6, dy = 6) {
  await commentButton(page).click();
  await expect(widget(page).locator(".hintbar")).toBeVisible();
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`${selector} has no box`);
  await page.mouse.move(box.x + dx, box.y + dy);
  await page.mouse.click(box.x + dx, box.y + dy);
  await expect(composerField(page)).toBeFocused();
}

/** Waits for the composer's screenshot to be taken; returns the slot's text. */
async function shotReady(page: Page) {
  const text = () =>
    shotSlot(page)
      .textContent()
      .then((t) => (t ?? "").replace(/\s+/g, " ").trim());
  await expect.poll(text, { timeout: 15_000 }).not.toMatch(/^$|Taking screenshot/);
  return text();
}

/** Sends the composer and returns the created comment from the response. */
async function sendAndRead(page: Page, text: string) {
  await composerField(page).fill(text);
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/comments") && r.request().method() === "POST"),
    send(page).click(),
  ]);
  expect(res.status()).toBe(201);
  return (await res.json()).comment as {
    id: string;
    screenshot: {
      id: string;
      width: number;
      height: number;
      highlight: { x: number; y: number; w: number; h: number } | null;
      point: { x: number; y: number } | null;
    } | null;
    consoleLogs: { level: string; message: string; source?: string }[];
  };
}

/** The stored image's pixels at CSS points of the original viewport (decoded in the page). */
async function storedPixels(
  page: Page,
  state: DemoState,
  attachmentId: string,
  points: Record<string, [number, number]>,
) {
  const token = await page.evaluate(
    (pk) => JSON.parse(localStorage.getItem(`overmark:${pk}:s`) ?? "{}").t as string,
    state.projects.shop.publicKey,
  );
  const url = `${state.instance}/api/v1/w/${state.projects.shop.publicKey}/attachments/${attachmentId}`;
  return page.evaluate(
    async ({ url, token, points }) => {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      const bmp = await createImageBitmap(await res.blob());
      const c = document.createElement("canvas");
      c.width = bmp.width;
      c.height = bmp.height;
      const g = c.getContext("2d") as CanvasRenderingContext2D;
      g.drawImage(bmp, 0, 0);
      const s = bmp.width / innerWidth;
      const out: Record<string, number[]> = { size: [bmp.width, bmp.height, s] };
      for (const [k, [x, y]] of Object.entries(points)) {
        out[k] = Array.from(g.getImageData(Math.round(x * s), Math.round(y * s), 1, 1).data).slice(
          0,
          3,
        );
      }
      return out;
    },
    { url, token, points },
  );
}

const near = (rgb: number[] | undefined, want: number[], tol = 40) =>
  !!rgb && rgb.every((v, i) => Math.abs(v - (want[i] as number)) <= tol);

/** Centre of an element in viewport coordinates. */
async function centre(page: Page, selector: string): Promise<[number, number]> {
  const b = await page.locator(selector).boundingBox();
  if (!b) throw new Error(`${selector} has no box`);
  return [b.x + b.width / 2, b.y + b.height / 2];
}

test.describe("screenshots @cross", () => {
  test("pick on /shots: preview, send, the thread's thumbnail; the stored image is the viewport", async ({
    page,
    state,
  }) => {
    const errors: string[] = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await joinAsGuest(page, state, fresh("shots"), "Shooter");
    await page.evaluate(() => scrollTo(0, 60));
    await pickAt(page, "#marker");
    expect(await shotReady(page)).toContain("Passwords and form fields are hidden.");
    await expect(shotSlot(page).getByRole("button", { name: "Preview screenshot" })).toBeVisible();
    await expect(shotSlot(page).getByRole("button", { name: "Remove screenshot" })).toBeVisible();
    const view = await page.evaluate(() => ({
      w: innerWidth,
      h: innerHeight,
      dpr: devicePixelRatio,
    }));
    const c = await sendAndRead(page, "With a screenshot");
    expect(c.screenshot).not.toBeNull();
    expect(c.screenshot?.width).toBe(Math.floor(view.w * Math.min(view.dpr, 2)));
    expect(c.screenshot?.height).toBe(Math.floor(view.h * Math.min(view.dpr, 2)));
    expect(c.screenshot?.highlight?.w).toBeGreaterThan(0);
    expect(c.screenshot?.point).not.toBeNull();
    await pins(page).first().click();
    const thumb = thread(page).getByRole("button", { name: "Open screenshot" });
    await expect(thumb).toBeVisible();
    await expect(thumb).not.toHaveClass(/loading/);
    expect(errors).toEqual([]);
  });

  test("pixels: masks, the widget left out, fixed and sticky in place, the marker where it was, foreign images grey", async ({
    page,
    state,
  }) => {
    await joinAsGuest(page, state, fresh("shots"), "Pixels");
    await page.evaluate(() => scrollTo(0, 40));
    await pickAt(page, "#marker");
    await shotReady(page);
    // Read where things are now: the page has not moved since the pick.
    const at = {
      pw: await centre(page, "#pw"),
      name: await centre(page, "#name"),
      card: await centre(page, "#card"),
      priv: await centre(page, "#private"),
      // Inside the mask's ::before badge and its attr() ::after (review R1).
      privBefore: await page
        .locator("#private")
        .boundingBox()
        .then((b) => [(b?.x ?? 0) + 32, (b?.y ?? 0) + 20] as [number, number]),
      privAfter: await page
        .locator("#private")
        .boundingBox()
        .then((b) => [(b?.x ?? 0) + (b?.width ?? 0) - 24, (b?.y ?? 0) + 20] as [number, number]),
      header: [400, 20] as [number, number],
      side: await centre(page, "#sticky-side"),
      marker: await centre(page, "#marker"),
      foreign: await centre(page, "#foreign-img"),
      canvas: await centre(page, "#paint"),
      toolbar: await widget(page)
        .locator(".toolbar")
        .boundingBox()
        .then((b) => [(b?.x ?? 0) + 20, (b?.y ?? 0) + (b?.height ?? 0) / 2] as [number, number]),
    };
    const c = await sendAndRead(page, "Pixels");
    const px = await storedPixels(page, state, c.screenshot?.id ?? "", at);
    // The mask's stripes are #c4c7cc and #b0b4ba.
    for (const k of ["pw", "name", "card", "priv", "privBefore", "privAfter"])
      expect([k, near(px[k], [188, 191, 195], 24)]).toEqual([k, true]);
    expect(near(px.header, [221, 34, 34])).toBe(true);
    expect(near(px.side, [26, 127, 55])).toBe(true);
    expect(near(px.marker, [29, 78, 216])).toBe(true);
    expect(near(px.foreign, [217, 219, 222], 12)).toBe(true);
    expect(near(px.canvas, [245, 158, 11])).toBe(true);
    // Under the toolbar: the page's background, not the widget.
    expect(near(px.toolbar, [251, 250, 247], 12)).toBe(true);
  });

  test("with maskInputs off, ordinary fields are readable; passwords and cards never", async ({
    page,
    state,
  }) => {
    const owner = await rest(state, state.people.owner);
    // Lab project: its own invite, its settings changed and restored by this test only.
    const lab = await owner<{ link: string }>(
      "POST",
      `/projects/${state.projects.lab.id}/invites`,
      {
        type: "link",
        role: "reporter",
        maxUses: 5,
      },
    );
    await owner("PATCH", `/projects/${state.projects.lab.id}`, {
      settings: { capture: { maskInputs: false } },
    });
    try {
      await page.goto(`/lab/shots#overmark-invite=${lab.link.split("#")[1]}`);
      await widget(page).getByLabel("Your name").fill("Unmasked");
      await widget(page).getByRole("button", { name: "Start commenting" }).click();
      await expect(commentButton(page)).toBeVisible();
      await pickAt(page, "#marker");
      expect(await shotReady(page)).toContain("Passwords are hidden.");
      const name = await page.locator("#name").boundingBox();
      const pw = await centre(page, "#pw");
      const c = await sendAndRead(page, "Unmasked");
      const token = await page.evaluate(
        (pk) => JSON.parse(localStorage.getItem(`overmark:${pk}:s`) ?? "{}").t as string,
        state.projects.lab.publicKey,
      );
      const url = `${state.instance}/api/v1/w/${state.projects.lab.publicKey}/attachments/${c.screenshot?.id}`;
      const r = await page.evaluate(
        async ({ url, token, name, pw }) => {
          const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
          const bmp = await createImageBitmap(await res.blob());
          const cv = document.createElement("canvas");
          cv.width = bmp.width;
          cv.height = bmp.height;
          const g = cv.getContext("2d") as CanvasRenderingContext2D;
          g.drawImage(bmp, 0, 0);
          const s = bmp.width / innerWidth;
          // The name field shows dark text on white: some pixel in its box is dark.
          const d = g.getImageData(
            Math.round((name.x + 8) * s),
            Math.round((name.y + 6) * s),
            Math.round((name.width - 16) * s),
            Math.round((name.height - 12) * s),
          ).data;
          let dark = 0;
          for (let i = 0; i < d.length; i += 4) if ((d[i] as number) < 90) dark++;
          return {
            dark,
            pw: Array.from(g.getImageData(pw[0] * s, pw[1] * s, 1, 1).data).slice(0, 3),
          };
        },
        { url, token, name: name as NonNullable<typeof name>, pw },
      );
      expect(r.dark).toBeGreaterThan(10);
      expect(near(r.pw, [188, 191, 195], 24)).toBe(true);
    } finally {
      await owner("PATCH", `/projects/${state.projects.lab.id}`, {
        settings: { capture: { maskInputs: true } },
      });
    }
  });

  test("/csp (no img-src data:): sent without a screenshot, one violation, then no more attempts", async ({
    page,
    state,
  }) => {
    const csp = await recordCsp(page);
    const path = fresh("csp");
    await joinAsGuest(page, state, path, "Strict");
    await pickAt(page, "#headline");
    expect(await shotReady(page)).toBe("Screenshots aren’t available on this site.");
    const c = await sendAndRead(page, "Under a strict policy");
    expect(c.screenshot).toBeNull();
    expect(await csp()).toEqual(["img-src data"]);
    // A second comment in the same browser makes no attempt and adds no report.
    await page.reload();
    await expect(commentButton(page)).toBeVisible();
    await pickAt(page, "#headline");
    expect(await shotReady(page)).toBe("Screenshots aren’t available on this site.");
    await sendAndRead(page, "Second");
    expect(await csp()).toEqual([]);
  });

  test("/csp-shots (img-src data:): the screenshot is taken with no violation", async ({
    page,
    state,
  }) => {
    const csp = await recordCsp(page);
    await joinAsGuest(page, state, fresh("csp-shots"), "Allowed");
    await pickAt(page, "#headline");
    expect(await shotReady(page)).toContain("Screenshot");
    const c = await sendAndRead(page, "With data: allowed");
    expect(c.screenshot).not.toBeNull();
    await pins(page).first().click();
    await expect(thread(page).getByRole("button", { name: "Open screenshot" })).not.toHaveClass(
      /loading/,
    );
    expect(await csp()).toEqual([]);
  });

  test("console: an error before the bundle, console.error, a rejection and a broken image, redacted", async ({
    page,
    state,
  }) => {
    // Before the widget's bundle exists: only the loader is listening.
    const path = fresh("shots");
    await page.goto(path);
    await page.waitForFunction(() => "Overmark" in window);
    await page.evaluate(() => {
      setTimeout(() => {
        throw new Error("early boom for ada@example.com");
      });
    });
    await page.waitForTimeout(100);
    expect(await page.locator("script[src*='/w/app.']").count()).toBe(0);
    // The invite link opened on the page loads the bundle (hashchange).
    await page.goto(`${path}#overmark-invite=${state.invites.reporter}`);
    await widget(page).getByLabel("Your name").fill("Console");
    await widget(page).getByRole("button", { name: "Start commenting" }).click();
    await expect(commentButton(page)).toBeVisible();
    await page.evaluate(() => {
      console.error("Request failed: https://api.test/orders?token=abc123&page=2");
      void Promise.reject(new TypeError("fetch failed"));
      const img = document.createElement("img");
      img.src = "/missing.png";
      document.body.append(img);
    });
    await page.waitForTimeout(300);
    await pickAt(page, "#marker");
    await shotReady(page);
    const c = await sendAndRead(page, "Console");
    const text = c.consoleLogs.map((l) => `${l.level} ${l.message}`).join("\n");
    expect(text).toContain("early boom for [email]");
    expect(text).toContain("https://api.test/orders?token=[redacted]&page=2");
    expect(text).toContain("Unhandled rejection: TypeError: fetch failed");
    expect(text).toMatch(/Failed to load img: http:\/\/127\.0\.0\.1:\d+\/missing\.png/);
    expect(text).not.toContain("abc123");
    expect(text).not.toContain("ada@example.com");
  });
});

test("remove before sending: no upload, no screenshot; added back it goes", async ({
  page,
  state,
}) => {
  await joinAsGuest(page, state, fresh("shots"), "Remover");
  const uploads: string[] = [];
  page.on("request", (r) => r.url().endsWith("/uploads") && uploads.push(r.method()));
  await pickAt(page, "#marker");
  await shotReady(page);
  await shotSlot(page).getByRole("button", { name: "Remove screenshot" }).click();
  await expect(shotSlot(page)).toContainText("Screenshot removed");
  // Focus moved to "Add it back" (the button it was on is gone).
  await expect(shotSlot(page).getByRole("button", { name: "Add it back" })).toBeFocused();
  const c = await sendAndRead(page, "No picture");
  expect(c.screenshot).toBeNull();
  expect(uploads).toEqual([]);
  await pickAt(page, "#headline");
  await shotReady(page);
  await shotSlot(page).getByRole("button", { name: "Remove screenshot" }).click();
  await shotSlot(page).getByRole("button", { name: "Add it back" }).click();
  await expect(shotSlot(page).getByRole("button", { name: "Preview screenshot" })).toBeVisible();
  const d = await sendAndRead(page, "Picture again");
  expect(d.screenshot).not.toBeNull();
});

test("lightbox: opens from the thread, zooms with keys, Escape closes, focus returns; axe is clean", async ({
  page,
  state,
}) => {
  await joinAsGuest(page, state, fresh("shots"), "Viewer");
  await pickAt(page, "#marker");
  await shotReady(page);
  // The composer's preview opens the same lightbox.
  await shotSlot(page).getByRole("button", { name: "Preview screenshot" }).click();
  const viewer = widget(page).getByRole("dialog", { name: "Screenshot" });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(shotSlot(page).getByRole("button", { name: "Preview screenshot" })).toBeFocused();
  await sendAndRead(page, "Look");
  await pins(page).first().click();
  const thumb = thread(page).getByRole("button", { name: "Open screenshot" });
  await expect(thumb).not.toHaveClass(/loading/);
  await thumb.click();
  await expect(viewer).toBeVisible();
  const zoom = viewer.locator(".viewer-zoom");
  const before = (await zoom.textContent()) ?? "";
  await page.keyboard.press("+");
  await expect(zoom).not.toHaveText(before);
  await page.keyboard.press("0");
  await expect(zoom).toHaveText(before);
  await viewer.getByRole("button", { name: "Show highlight" }).click();
  await expect(viewer.getByRole("button", { name: "Show highlight" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  // Tab stays inside the dialog.
  for (let i = 0; i < 8; i++) await page.keyboard.press("Tab");
  expect(
    await viewer.evaluate((v) => v.contains((v.getRootNode() as ShadowRoot).activeElement)),
  ).toBe(true);
  // axe over the shadow root with the dialog open.
  const { createRequire } = await import("node:module");
  await page.addScriptTag({ content: createRequire(import.meta.url)("axe-core").source as string });
  const violations = await page.evaluate(async () => {
    const w = window as unknown as {
      axe: {
        run(c: unknown, o: unknown): Promise<{ violations: { id: string; impact: string }[] }>;
      };
    };
    const r = await w.axe.run(
      { include: [["[data-overmark]"]] },
      { resultTypes: ["violations"], runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] },
    );
    return r.violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => v.id);
  });
  expect(violations).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(thumb).toBeFocused();
});

test("lightbox pointer use: a click on the image stays, a drag keeps the keys, the dark area closes; the page does not scroll", async ({
  page,
  state,
}) => {
  await joinAsGuest(page, state, fresh("shots"), "Pointer");
  await pickAt(page, "#marker");
  await shotReady(page);
  await sendAndRead(page, "Pointer use");
  await pins(page).first().click();
  const thumb = thread(page).getByRole("button", { name: "Open screenshot" });
  await expect(thumb).not.toHaveClass(/loading/);
  await thumb.click();
  const viewer = widget(page).getByRole("dialog", { name: "Screenshot" });
  await expect(viewer).toBeVisible();
  const img = viewer.getByRole("img", { name: "Screenshot of the page" });
  await expect(img).toBeVisible();
  const box = await img.boundingBox();
  if (!box) throw new Error("no image box");
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  // One click on the image: still open (review R2).
  await page.mouse.click(cx, cy);
  await expect(viewer).toBeVisible();
  // A double-click zooms to 100 % (or back to fit), instead of closing.
  const zoom = viewer.locator(".viewer-zoom");
  const fit = (await zoom.textContent()) ?? "";
  await page.mouse.dblclick(cx, cy);
  await expect(viewer).toBeVisible();
  if (fit !== "100 %") await expect(zoom).toHaveText("100 %");
  await page.keyboard.press("0");
  await expect(zoom).toHaveText(fit);
  // A drag on the image keeps focus inside the dialog: + zooms, Tab stays (review R3).
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 40, cy + 30, { steps: 4 });
  await page.mouse.up();
  await expect(viewer).toBeVisible();
  expect(
    await viewer.evaluate((v) => v.contains((v.getRootNode() as ShadowRoot).activeElement)),
  ).toBe(true);
  await page.keyboard.press("+");
  await expect(zoom).not.toHaveText(fit);
  await page.keyboard.press("Tab");
  expect(
    await viewer.evaluate((v) => v.contains((v.getRootNode() as ShadowRoot).activeElement)),
  ).toBe(true);
  // A wheel over the tool row does not scroll the page behind (review R13).
  await page.evaluate(() => scrollTo(0, 0));
  const bar = await viewer.locator(".viewer-bar").boundingBox();
  await page.mouse.move((bar?.x ?? 0) + 200, (bar?.y ?? 0) + (bar?.height ?? 0) / 2);
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  // After a press and drag, Escape still closes and focus returns to the thumbnail.
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 30, cy, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(thumb).toBeFocused();
  // A click on the dark area around the image closes.
  await thumb.click();
  await expect(viewer).toBeVisible();
  const stage = await viewer.locator(".viewer-stage").boundingBox();
  const fitted = await img.boundingBox();
  if (!stage || !fitted) throw new Error("no stage box");
  // The widest empty band beside or below the fitted image.
  const right = stage.x + stage.width - (fitted.x + fitted.width);
  const below = stage.y + stage.height - (fitted.y + fitted.height);
  if (right >= below) await page.mouse.click(stage.x + stage.width - right / 2, stage.y + 40);
  else await page.mouse.click(stage.x + 40, stage.y + stage.height - below / 2);
  await expect(viewer).toHaveCount(0);
});

test("lightbox Remove: the author (a guest) removes the screenshot after confirming; staff see it, other reporters do not", async ({
  page,
  state,
}) => {
  await joinAsGuest(page, state, fresh("shots"), "Owner of it");
  await pickAt(page, "#marker");
  await shotReady(page);
  const c = await sendAndRead(page, "Remove me later");
  await pins(page).first().click();
  const thumb = thread(page).getByRole("button", { name: "Open screenshot" });
  await expect(thumb).not.toHaveClass(/loading/);
  await thumb.click();
  const viewer = widget(page).getByRole("dialog", { name: "Screenshot" });
  const removeBtn = viewer.getByRole("button", { name: "Remove screenshot" });
  await expect(removeBtn).toBeVisible();
  // Asks first; Cancel (focused) and Escape leave it as it was.
  await removeBtn.click();
  const ask = viewer.getByRole("group", { name: "Remove the screenshot?" });
  await expect(ask).toBeVisible();
  await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(ask).toBeHidden();
  await expect(viewer).toBeVisible();
  await expect(removeBtn).toBeFocused();
  // A failure stays in the question, the screenshot stays.
  await page.route("**/screenshot", (r) =>
    r.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "busy", message: "Busy." } }),
    }),
  );
  await removeBtn.click();
  await ask.getByRole("button", { name: "Remove screenshot" }).click();
  await expect(ask.getByRole("alert")).not.toBeEmpty();
  await expect(viewer).toBeVisible();
  await page.unroute("**/screenshot");
  // Then it goes: DELETE on the widget route, the dialog closes, the thumbnail is gone, it is
  // announced, focus lands in the thread.
  const [res] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith(`/comments/${c.id}/screenshot`) && r.request().method() === "DELETE",
    ),
    ask.getByRole("button", { name: "Remove screenshot" }).click(),
  ]);
  expect(res.status()).toBe(204);
  expect(res.url()).toContain("/api/v1/w/");
  await expect(viewer).toHaveCount(0);
  await expect(thread(page).getByRole("button", { name: "Open screenshot" })).toHaveCount(0);
  await expect(
    widget(page).locator("[aria-live]").filter({ hasText: "Screenshot removed" }),
  ).toHaveCount(1);
  expect(
    await thread(page).evaluate((t) => t.contains((t.getRootNode() as ShadowRoot).activeElement)),
  ).toBe(true);
  // The server agrees.
  const owner = await rest(state, state.people.owner);
  const after = await owner<{ comment: { screenshot: unknown } }>("GET", `/comments/${c.id}`);
  expect(after.comment.screenshot).toBeNull();
});

test("lightbox Remove is offered only to who may remove: staff yes, another reporter no", async ({
  page,
  browser,
  state,
}) => {
  await joinAsGuest(page, state, fresh("shots"), "First reporter");
  await pickAt(page, "#marker");
  await shotReady(page);
  const c = await sendAndRead(page, "Mine, not yours");
  const offered = async (p: Page) => {
    await p.goto(`/plain?overmark-thread=${c.id}`);
    const thumb = thread(p).getByRole("button", { name: "Open screenshot" });
    await expect(thumb).not.toHaveClass(/loading/);
    await thumb.click();
    const viewer = widget(p).getByRole("dialog", { name: "Screenshot" });
    await expect(viewer.getByRole("button", { name: "Close" })).toBeVisible();
    return viewer.getByRole("button", { name: "Remove screenshot" }).count();
  };
  // Another guest of the same invite sees the thread (reporters see all on Shop), no Remove.
  const a = await browser.newContext();
  const b = await browser.newContext();
  try {
    const other = await a.newPage();
    await joinAsGuest(other, state, "/plain", "Second reporter");
    expect(await offered(other)).toBe(0);
    // A moderator may.
    const mod = await b.newPage();
    await signInAccount(mod, state.people.mod, state.password, "/plain");
    expect(await offered(mod)).toBe(1);
  } finally {
    await a.close();
    await b.close();
  }
});

test("an upload that fails (503): the comment is sent without the screenshot and says so", async ({
  page,
  state,
}) => {
  await joinAsGuest(page, state, fresh("shots"), "Unlucky");
  await page.route("**/uploads", (r) =>
    r.fulfill({
      status: 503,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ error: { code: "storage_unavailable", message: "x" } }),
    }),
  );
  await pickAt(page, "#marker");
  await shotReady(page);
  const c = await sendAndRead(page, "Without, sadly");
  expect(c.screenshot).toBeNull();
  await expect(widget(page).locator(".toast")).toHaveText("Sent without the screenshot.");
});

test("project switch off: no capture, no chunk until a thread with a screenshot opens", async ({
  page,
  state,
}) => {
  const owner = await rest(state, state.people.owner);
  const lab = await owner<{ link: string }>("POST", `/projects/${state.projects.lab.id}/invites`, {
    type: "link",
    role: "reporter",
    maxUses: 5,
  });
  await owner("PATCH", `/projects/${state.projects.lab.id}`, {
    settings: { capture: { screenshots: false, console: false } },
  });
  try {
    const chunks: string[] = [];
    page.on("request", (r) => r.url().includes("/w/capture.") && chunks.push(r.url()));
    await page.goto(`/lab/shots#overmark-invite=${lab.link.split("#")[1]}`);
    await widget(page).getByLabel("Your name").fill("Switched off");
    await widget(page).getByRole("button", { name: "Start commenting" }).click();
    await expect(commentButton(page)).toBeVisible();
    await page.evaluate(() => console.error("not sent"));
    await pickAt(page, "#marker");
    await expect(shotSlot(page)).toHaveCount(0);
    const c = await sendAndRead(page, "Nothing captured");
    expect(c.screenshot).toBeNull();
    expect(c.consoleLogs).toEqual([]);
    expect(chunks).toEqual([]);
  } finally {
    await owner("PATCH", `/projects/${state.projects.lab.id}`, {
      settings: { capture: { screenshots: true, console: true } },
    });
  }
});

test("the seeded screenshot shows in its thread; the chunk loads only then", async ({
  page,
  state,
}) => {
  const chunks: string[] = [];
  page.on("request", (r) => r.url().includes("/w/capture.") && chunks.push(r.url()));
  const s = (state as unknown as { screenshot: { commentId: string } }).screenshot;
  await joinAsGuest(page, state, "/plain", "Seed reader");
  expect(chunks).toEqual([]);
  // A thread link (SA9) opens the seeded whole-page comment.
  await page.goto(`/plain?overmark-thread=${s.commentId}`);
  await expect(thread(page).getByRole("button", { name: "Open screenshot" })).toBeVisible();
  await expect(thread(page).getByRole("button", { name: "Open screenshot" })).not.toHaveClass(
    /loading/,
  );
  expect(chunks.length).toBe(1);
});

test("a big page: capture on /long, scrolled, finishes in under 3 s (Chromium)", async ({
  page,
  state,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "timing is measured on Chromium");
  await joinAsGuest(page, state, fresh("long"), "Long");
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight / 2));
  await commentButton(page).click();
  await page.mouse.move(400, 300);
  await page.mouse.click(400, 300);
  const t0 = Date.now();
  expect(await shotReady(page)).toContain("Screenshot");
  expect(Date.now() - t0).toBeLessThan(3000);
});

test("every demo page captures: original and clone stay paired (a mismatch drops the shot)", async ({
  page,
  state,
}) => {
  await joinAsGuest(page, state, fresh("plain"), "Pages");
  for (const name of ["plain", "long", "hostile", "rtl", "iframe", "spa", "shots", "csp-shots"]) {
    await page.goto(fresh(name));
    await expect(commentButton(page)).toBeVisible();
    await commentButton(page).click();
    await widget(page).getByRole("button", { name: "Whole page" }).click();
    expect([name, await shotReady(page)]).toEqual([
      name,
      expect.stringContaining("Passwords and form fields are hidden."),
    ]);
    await composer(page).getByText("Cancel", { exact: true }).click();
  }
});
