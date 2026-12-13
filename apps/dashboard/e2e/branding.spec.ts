import type { Page } from "@playwright/test";
import {
  apiAs,
  collectErrors,
  expect,
  freshEmail,
  joinByEmail,
  signIn,
  test,
  testPng,
  unique,
} from "./fixtures";

// Notifications design §10.3 `branding`: a logo uploaded, shown in the field and the sample,
// replaced and removed with a confirm; SVG and oversize files refused before sending; a project's
// name and logo override; the email preview loads every template in its sandboxed frame and
// follows the branding select. Each test works in an organization of its own.

async function ownOrg(page: Page, state: Parameters<typeof apiAs>[1]) {
  const ownerEmail = freshEmail("brand");
  const root = await apiAs(page, state, state.people.owner);
  const { organization } = await root.post("/organizations", { name: unique("Brand Org") });
  const before = Date.now();
  await root.post(`/organizations/${organization.id}/invites`, {
    type: "email",
    email: ownerEmail,
    role: "admin",
  });
  const joined = await joinByEmail(page, state, ownerEmail, before, "Bea Brand");
  const me = await (await joined.request.get("/api/v1/me")).json();
  await root.post(`/organizations/${organization.id}/transfer`, { userId: me.user.id });
  const { project } = await root.post(`/organizations/${organization.id}/projects`, {
    name: unique("Brand Shop"),
  });
  const rootMe = await root.get("/me");
  await root.del(`/organizations/${organization.id}/members/${rootMe.user.id}`);
  await root.close();
  const cookies = await joined.context().cookies();
  await joined.context().close();
  await page.context().addCookies(cookies);
  return { orgId: organization.id as string, project: project as { id: string; name: string } };
}

const file = (name: string, mimeType: string, buffer: Buffer) => ({ name, mimeType, buffer });

test.describe("@cross branding: logo and preview", () => {
  test("upload, see it in the field and the sample, replace, remove; bad files refused first", async ({
    page,
    state,
  }) => {
    const errors = collectErrors(page);
    const { orgId } = await ownOrg(page, state);
    await page.goto(`/o/${orgId}/settings/branding`);
    const input = page.locator("input[type=file]");
    await expect(page.getByRole("button", { name: "Upload logo" })).toBeVisible();

    // Refused in the browser: no request goes out.
    let puts = 0;
    page.on("request", (r) => {
      if (r.method() === "PUT" && r.url().endsWith("/branding/logo")) puts++;
    });
    await input.setInputFiles(
      file("logo.svg", "image/svg+xml", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")),
    );
    await expect(
      page.getByText("Use a PNG, JPEG or WebP image. SVG isn’t supported."),
    ).toBeVisible();
    const big = Buffer.concat([testPng(16, 16), Buffer.alloc(300 * 1024)]);
    await input.setInputFiles(file("big.png", "image/png", big));
    await expect(
      page.getByText(/^This file is 30\d KB\. Use an image of at most 256 KB\.$/),
    ).toBeVisible();
    expect(puts).toBe(0);

    await input.setInputFiles(file("logo.png", "image/png", testPng(400, 80)));
    await expect(page.getByText(/^PNG · 400 × 80 · /)).toBeVisible();
    const current = page.getByRole("img", { name: "Current logo" });
    await expect(current).toBeVisible();
    await expect.poll(() => current.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(400);
    const sample = page.getByRole("figure", { name: "Email preview" }).getByRole("img");
    await expect(sample).toBeVisible();
    const first = await current.getAttribute("src");
    expect(first).toMatch(/^\/api\/v1\/logos\/[A-Za-z0-9_-]+$/);

    await input.setInputFiles(file("logo2.png", "image/png", testPng(200, 40)));
    await expect(page.getByText(/^PNG · 200 × 40 · /)).toBeVisible();
    expect(await current.getAttribute("src")).not.toBe(first);

    await page.getByRole("button", { name: "Remove", exact: true }).click();
    const confirm = page.getByRole("alertdialog", { name: "Remove logo?" });
    await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    await confirm.getByRole("button", { name: "Remove logo" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(page.getByRole("img", { name: "Current logo" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Upload logo" })).toBeVisible();
    // The old file is gone at once.
    expect((await page.request.get(first as string)).status()).toBe(404);
    expect(errors).toEqual([]);
  });

  test("a project overrides the brand name and the logo", async ({ page, state }) => {
    const { orgId, project } = await ownOrg(page, state);
    await page.goto(`/o/${orgId}/settings/branding`);
    await page.getByLabel("Brand name").fill("Acme Agency");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Branding saved")).toBeVisible();

    await page.goto(`/p/${project.id}/settings`);
    const name = page.getByLabel("Brand name");
    await expect(name).toHaveValue("");
    await expect(name).toHaveAttribute("placeholder", "Acme Agency");
    await name.fill("Client Co");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Branding saved")).toBeVisible();
    await page
      .locator("input[type=file]")
      .setInputFiles(file("p.png", "image/png", testPng(120, 40)));
    await expect(page.getByText(/^PNG · 120 × 40 · /)).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Brand name")).toHaveValue("Client Co");
    await expect(page.getByRole("img", { name: "Current logo" })).toBeVisible();
    await page.getByRole("button", { name: "Use organization’s" }).last().click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove logo" }).click();
    await expect(page.getByRole("img", { name: "Current logo" })).toHaveCount(0);
  });

  test("preview: every template loads in a sandboxed frame; the branding select switches", async ({
    page,
    state,
  }) => {
    test.slow();
    const errors = collectErrors(page);
    const { orgId, project } = await ownOrg(page, state);
    // Playwright injects its snapshot script into every frame. Ignore only the browser's
    // sandbox refusal for a preview actually requested by this test while tracing.
    const { project: config, retry } = test.info();
    const trace = config.use.trace;
    const blockedSnapshots = new Set<string>();
    if (trace === "on" || (trace === "on-first-retry" && retry === 1)) {
      const prefix = `${state.instance}/api/v1/organizations/${orgId}/email-previews/`;
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.url().startsWith(prefix)) {
          blockedSnapshots.add(
            `Blocked script execution in '${request.url()}' because the document's frame is sandboxed and the 'allow-scripts' permission is not set.`,
          );
        }
      });
    }
    // A project brand name, so the select visibly changes the sender.
    await page.request.put(`/api/v1/projects/${project.id}/branding`, {
      data: { brandName: "Client Co" },
      headers: { origin: state.instance },
    });
    await page.goto(`/o/${orgId}/settings/branding`);
    await page.getByRole("link", { name: "Preview emails" }).click();
    await expect(page).toHaveURL(new RegExp(`/o/${orgId}/settings/branding/preview`));
    const frame = page.locator("iframe[title='Email preview']");
    await expect(frame).toHaveAttribute("sandbox", "");
    const desktop = (page.viewportSize()?.width ?? 1440) >= 1024;
    const options = desktop
      ? page.getByRole("radiogroup").getByRole("radio")
      : page.getByLabel("Email", { exact: true }).locator("option");
    const n = await options.count();
    expect(n).toBe(13);
    const body = page.frameLocator("iframe[title='Email preview']").locator("body");
    await expect(body).not.toBeEmpty();
    for (let i = 1; i < n; i++) {
      const loaded = page.waitForResponse(
        (r) => r.url().includes("/email-previews/") && r.url().includes(".html"),
      );
      if (desktop) await options.nth(i).click();
      else await page.getByLabel("Email", { exact: true }).selectOption({ index: i });
      expect((await loaded).status()).toBe(200);
      await expect(body).not.toBeEmpty();
    }
    await page.getByRole("tab", { name: "Text" }).click();
    await expect(frame).toHaveAttribute("src", /\.txt$/);
    await page.getByRole("tab", { name: "HTML" }).click();
    if (desktop) await page.getByRole("radio", { name: "Reply", exact: true }).click();
    else await page.getByLabel("Email", { exact: true }).selectOption({ label: "Reply" });
    // The organization sets no name here: the sender is Overmark until a project overrides it.
    const from = page.locator("dl dd").first();
    await expect(from).toHaveText("Overmark");
    await page.getByLabel("Branding").selectOption({ label: project.name });
    await expect(frame).toHaveAttribute("src", new RegExp(`projectId=${project.id}`));
    await expect(from).toHaveText("Client Co");
    await expect(
      page.frameLocator("iframe[title='Email preview']").getByText("Client Co").first(),
    ).toBeVisible();
    expect(errors.filter((error) => !blockedSnapshots.has(error))).toEqual([]);
  });
});

test("a project admin has no logo field and no preview", async ({ page, state }) => {
  await signIn(page, state.people.padmin, state.password);
  await page.goto(`/o/${state.orgs.demo}/settings/branding/preview`);
  await expect(page.getByText("You don’t have access to this.")).toBeVisible();
  await page.goto(`/p/${state.projects.shop.id}/settings`);
  await expect(page.getByRole("heading", { name: "How the widget opens" })).toBeVisible();
  await expect(page.locator("input[type=file]")).toHaveCount(0);
});
