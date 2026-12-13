import type { Page } from "@playwright/test";
import { expect, signIn, test } from "./fixtures";

// Dashboard design §11.3 `safety`: names and values from the API render as text, nothing runs
// (`window.__xss`), no CSP violation on any screen, the security headers of SA8, and (part C)
// hostile comments, replies, names, page titles, selectors, console logs, metadata and
// `javascript:` URLs on the comment screens and the inbox.

const HOSTILE = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>';

async function watchCsp(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      (window as unknown as { __csp: string[] }).__csp.push(
        `${e.violatedDirective} ${e.blockedURI}`,
      );
    });
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
}

test.describe("@cross safety", () => {
  test("hostile names render as text; no script runs; no CSP violation on part A and B screens", async ({
    page,
    browser,
    state,
  }) => {
    // 21 screens, each waited to network idle: about 26 s on Chromium, but 43–45 s on WebKit and
    // Firefox on a CI runner (every screen did reach idle), so the default 45 s is too short.
    test.slow();
    // A hostile organization name, project name and person name, created through the API.
    const admin = await browser.newContext({ baseURL: state.instance });
    const ap = await admin.newPage();
    await signIn(ap, state.people.owner, state.password);
    const headers = { origin: state.instance };
    const org = await (
      await ap.request.post("/api/v1/organizations", {
        data: { name: HOSTILE.slice(0, 80) },
        headers,
      })
    ).json();
    const project = await (
      await ap.request.post(`/api/v1/organizations/${org.organization.id}/projects`, {
        data: { name: `<b onmouseover=alert(1)>P</b>` },
        headers,
      })
    ).json();
    await admin.close();

    const violations = await watchCsp(page);
    await signIn(page, state.people.owner, state.password);
    // Part B screens: settings, members, keys, audit, project tabs, instance admin. Hostile
    // values reach them as an organization, project, API key and invite email.
    const ap2 = await (await browser.newContext({ baseURL: state.instance })).newPage();
    await signIn(ap2, state.people.owner, state.password);
    await ap2.request.post(`/api/v1/organizations/${org.organization.id}/api-keys`, {
      data: { name: "<svg onload=x>" },
      headers,
    });
    await ap2.request.post(`/api/v1/projects/${project.project.id}/invites`, {
      data: { type: "link", role: "reporter" },
      headers,
    });
    await ap2.context().close();
    for (const path of [
      "/inbox",
      `/o/${org.organization.id}/projects`,
      `/p/${project.project.id}/comments`,
      "/account",
      "/account/sessions",
      "/account/notifications",
      `/o/${org.organization.id}/settings`,
      `/o/${org.organization.id}/settings/members`,
      `/o/${org.organization.id}/settings/api-keys`,
      `/o/${org.organization.id}/settings/branding`,
      `/o/${org.organization.id}/settings/branding/preview`,
      `/o/${org.organization.id}/settings/audit`,
      `/p/${project.project.id}/install`,
      `/p/${project.project.id}/settings`,
      `/p/${project.project.id}/people`,
      `/p/${state.projects.shop.id}/people`,
      "/admin/settings",
      "/admin/organizations",
      "/admin/audit",
    ]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      expect(
        await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
      ).toBeUndefined();
      expect(await page.locator("main img, nav img, main script").count()).toBe(0);
    }
    // The organization's name as text in the main region (the projects screen has no eyebrow
    // since S7; the members section names it).
    await page.goto(`/o/${org.organization.id}/settings/members`);
    await expect(
      page.getByRole("main").getByText(HOSTILE.slice(0, 80), { exact: false }).first(),
    ).toBeVisible();
    await page.goto(`/o/${org.organization.id}/projects`);
    await expect(
      page.getByRole("button", { name: `Organization: ${HOSTILE.slice(0, 80)}, switch` }),
    ).toBeVisible();
    await page.goto(`/p/${project.project.id}/comments`);
    await expect(page.getByRole("main").getByText("<b onmouseover=alert(1)>P</b>")).toBeVisible();
    await page.goto(`/o/${org.organization.id}/settings/api-keys`);
    await expect(page.getByRole("main").getByText("<svg onload=x>")).toBeVisible();
    // The seeded hostile guest on Shop is text, with its Guest chip.
    await page.goto(`/p/${state.projects.shop.id}/people`);
    await expect(
      page.getByRole("row", { name: /<img src=x onerror/ }).getByText("Guest", { exact: true }),
    ).toBeVisible();
    // Radix layers under the CSP (restyle design §2.4): the scroll lock of a modal, menus,
    // the phone navigation sheet. Each must leave no violation and no <style> element.
    await page.goto("/inbox");
    const account = page.getByRole("button", { name: /^Account:/ }).first();
    await account.click();
    await expect(page.getByRole("menu", { name: "Account" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /^Organization:/ }).click();
    await page
      .getByRole("menu", { name: "Organizations" })
      .getByRole("menuitem", { name: "New organization" })
      .click();
    const create = page.getByRole("dialog", { name: "New organization" });
    await expect(create).toBeVisible();
    expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe("hidden");
    await page.keyboard.press("Escape");
    await expect(create).toBeHidden();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open navigation" }).click();
    await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Navigation" })).toBeHidden();
    expect(await page.locator("style").count()).toBe(0);
    await page.setViewportSize({ width: 1280, height: 720 });
    for (const path of [
      "/sign-in",
      "/sign-up",
      "/forgot-password",
      `/invite#${state.invites.moderator}`,
    ]) {
      await page.context().clearCookies();
      await page.goto(path);
      await page.waitForLoadState("networkidle");
    }
    expect(await violations()).toEqual([]);
  });

  test("hostile comments render as text on the list, the thread and the inbox; nothing runs", async ({
    page,
    browser,
    state,
  }) => {
    const violations = await watchCsp(page);
    const EVIL =
      '<script>window.__xss=11</script><img src=x onerror="window.__xss=12"><a href="javascript:window.__xss=13">x</a>';
    // A fresh project with a hostile name, a guest with a hostile name, a reporter mentioned.
    const ownerCtx = await browser.newContext({ baseURL: state.instance });
    const op = await ownerCtx.newPage();
    await signIn(op, state.people.owner, state.password);
    const headers = { origin: state.instance };
    const post = async (path: string, data: unknown) => {
      const r = await op.request.post(`/api/v1${path}`, { data, headers });
      if (!r.ok()) throw new Error(`${path} ${r.status()} ${await r.text()}`);
      return r.json();
    };
    const { project } = await post(`/organizations/${state.orgs.demo}/projects`, {
      name: `<svg onload=alert(1)>${EVIL}`.slice(0, 80),
      allowedDomains: [new URL(state.host).host],
      settings: { access: { whoCanComment: "anyone" } },
    });
    const me = await (await op.request.get("/api/v1/me")).json();
    // A guest with a hostile name comments through the widget API (public project).
    const gs = await op.request.post(`/api/v1/w/${project.publicKey}/session`, {
      data: { name: `Admin ✔ <img src=x onerror="window.__xss=14">` },
      headers: { origin: state.host },
    });
    const guestToken = (await gs.json()).token as string;
    const gc = await op.request.post(`/api/v1/w/${project.publicKey}/comments`, {
      data: {
        body: `${EVIL} javascript:window.__xss=15 https://example.com/?q=<svg/onload=alert(1)> data:text/html,<b>x</b>`,
        url: `${state.host}/p/plain/evil?next=javascript:alert(1)`,
        pageTitle: `${EVIL} title`,
        anchor: {
          selector: `#x, img[onerror="window.__xss=16"]`,
          xpath: "//script | //*[@onerror]",
          textSnippet: EVIL,
          offsetX: 0.5,
          offsetY: 0.5,
        },
        userAgent: `<script>window.__xss=17</script> Mozilla/5.0`,
        consoleLogs: [{ level: "error", message: EVIL, source: "<b>evil.js</b>" }],
        metadata: { note: EVIL, "a.b": "<img src=x>" },
      },
      headers: { origin: state.host, authorization: `Bearer ${guestToken}` },
    });
    if (!gc.ok()) throw new Error(`guest comment ${gc.status()} ${await gc.text()}`);
    const hostile = (await gc.json()).comment as { id: string };
    await post(`/comments/${hostile.id}/replies`, {
      body: `@[user:${me.user.id}] ${EVIL} reply <iframe srcdoc="<script>parent.__xss=18</script>">`,
    });
    await ownerCtx.close();

    await signIn(page, state.people.owner, state.password);
    const check = async () => {
      await page.waitForLoadState("networkidle");
      expect(
        await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
      ).toBeUndefined();
      expect(
        await page.locator("main img, main script, main iframe, main svg[onload]").count(),
      ).toBe(0);
      const hrefs = await page
        .locator("a[href]")
        .evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
      expect(hrefs.filter((h) => !/^https?:/.test(h))).toEqual([]);
    };
    await page.goto(`/p/${project.id}/comments`);
    await expect(page.getByRole("list", { name: "Comments" })).toContainText(EVIL);
    await check();
    await page.goto(`/p/${project.id}/comments/${hostile.id}`);
    const t = page.getByRole("region", { name: "Thread" });
    await expect(t.getByText(`${EVIL} title`)).toBeVisible();
    await expect(t.getByText("Guest").first()).toBeVisible();
    await t.getByText("Element details").click();
    // The console is its own section, open at once (screenshots design §7.4).
    await expect(t.getByRole("region", { name: "Console" })).toBeVisible();
    await t.getByText("Metadata").click();
    await expect(t.getByText(`#x, img[onerror="window.__xss=16"]`).first()).toBeVisible();
    await expect(t.getByText("<b>evil.js</b>")).toBeVisible();
    // The one link in the body is the parsed http(s) part; javascript: and data: stay text.
    const bodyLinks = await t
      .locator("[data-slot=comment-body] a")
      .evaluateAll((as) => as.map((a) => a.getAttribute("href")));
    expect(bodyLinks).toEqual(["https://example.com/?q="]);
    await check();
    // Open on site is built from the normalised URL only (http, the host page, the thread).
    const [popup] = await Promise.all([
      page.context().waitForEvent("page"),
      t.getByRole("button", { name: "Open on site" }).click(),
    ]);
    expect(popup.url()).toMatch(new RegExp(`^${state.host}/p/plain/evil`));
    await popup.close();
    // The owner replied, so the thread is in Following (a self-mention is ignored by the server).
    await page.goto(`/inbox/${hostile.id}?list=following`);
    await expect(page.getByRole("list", { name: "Following" })).toContainText(EVIL.slice(0, 30));
    await check();
    expect(await violations()).toEqual([]);
  });

  test("a thread with a screenshot and the open viewer: no CSP violation, no <style> (screenshots §10.5)", async ({
    page,
    state,
  }) => {
    const violations = await watchCsp(page);
    await signIn(page, state.people.mod, state.password);
    await page.goto(`/p/${state.projects.shop.id}/comments/${state.screenshot.commentId}`);
    const f = page.locator("figure[data-screenshot]");
    const img = f.getByRole("img");
    await expect
      .poll(() => img.evaluate((i) => (i as HTMLImageElement).naturalWidth))
      .toBe(state.screenshot.width);
    await f.getByRole("button", { name: "Open screenshot" }).click();
    const v = page.getByRole("dialog", { name: "Screenshot" });
    await expect(v.locator("[data-stage] img")).toBeVisible();
    await page.keyboard.press("+");
    await page.keyboard.press("ArrowRight");
    await expect(v.locator("[data-highlight]")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(v).toHaveCount(0);
    expect(await page.locator("style").count()).toBe(0);
    expect(await violations()).toEqual([]);
  });

  test("SA8 headers on documents and assets; frames are refused", async ({ page }) => {
    const doc = await page.request.get("/p/x/comments");
    expect(doc.headers()["content-security-policy"]).toContain("script-src 'self'");
    expect(doc.headers()["content-security-policy"]).not.toContain("unsafe-inline");
    expect(doc.headers()["x-frame-options"]).toBe("DENY");
    expect(doc.headers()["cross-origin-opener-policy"]).toBe("same-origin");
    expect(doc.headers()["referrer-policy"]).toBe("same-origin");
    const html = await doc.text();
    const asset = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1] ?? "";
    const a = await page.request.get(asset);
    expect(a.headers()["x-content-type-options"]).toBe("nosniff");
    expect(a.headers()["cache-control"]).toContain("immutable");
    const widget = await page.request.get("/w.js");
    expect(widget.headers()["content-security-policy"]).toBeUndefined();
  });
});
