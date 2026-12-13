import { apiAs, collectErrors, expect, signIn, test, unique } from "./fixtures";

// Dashboard design §11.3 `project`: create, the domains editor with its scheme rule messages,
// the snippet per settings, the check field's verdicts, "seen on" after loading a host page,
// settings save, the hotkey recorder, delete with the typed name. Each test makes its own
// project in Demo Agency as the owner.

test.describe("project screens", () => {
  test("create from the sidebar, then domains, snippet, check and seen on", async ({
    page,
    browser,
    state,
  }) => {
    const errors = collectErrors(page);
    await signIn(page, state.people.owner, state.password);
    await page.goto(`/o/${state.orgs.demo}/projects`);
    await page
      .locator("[data-slot=sidebar-container]")
      .getByRole("button", { name: "New project" })
      .click();
    const dialog = page.getByRole("dialog", { name: "New project" });
    await dialog.getByRole("button", { name: "Create project" }).click();
    await expect(dialog.getByText("Use one line of 1 to 80 characters.")).toBeVisible();
    const name = unique("Site");
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByLabel("Website address").fill("not a host!");
    await dialog.getByRole("button", { name: "Create project" }).click();
    await expect(dialog.getByText("Use a host like shop.example.com.")).toBeVisible();
    await dialog.getByLabel("Website address").fill("https://Shop.Example.com/pricing");
    await dialog.getByRole("button", { name: "Create project" }).click();
    await expect(page).toHaveURL(/\/p\/[^/]+\/install$/);
    const projectId = page.url().split("/p/")[1]?.split("/")[0] ?? "";
    const domains = page.getByRole("list", { name: "Allowed domains" });
    await expect(domains.getByText("shop.example.com", { exact: true })).toBeVisible();

    // The domains editor: refusals with the rule's words, then the host page's origin.
    await page.getByLabel("Add a domain").fill("shop.example.com");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByText("That domain is already in the list.")).toBeVisible();
    await page.getByLabel("Add a domain").fill("ftp://x");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByText("Use a host like shop.example.com.")).toBeVisible();
    const hostDomain = new URL(state.host).host;
    await page.getByLabel("Add a domain").fill(hostDomain);
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByText(`Added ${hostDomain}`)).toBeVisible();
    await expect(domains.getByText(hostDomain, { exact: true })).toBeVisible();

    // The snippet.
    const project = await (await page.request.get(`/api/v1/projects/${projectId}`)).json();
    const snippet = `<script src="${state.instance}/w.js" data-project="${project.project.publicKey}" async></script>`;
    await expect(page.getByText(snippet)).toBeVisible();

    // The check: a plain-http address on a non-loopback host is refused; Add it fixes it.
    const check = page.getByLabel("Your site’s address");
    await expect(check).toHaveValue("https://shop.example.com");
    await page.getByRole("button", { name: "Check" }).click();
    await expect(page.getByText(/https:\/\/shop\.example\.com\s*is allowed\./)).toBeVisible();
    await check.fill("http://staging.example.com:8080/x");
    await page.getByRole("button", { name: "Check" }).click();
    await expect(page.getByText(/isn’t in the allowed domains/)).toBeVisible();
    await page.getByRole("button", { name: "Add it" }).click();
    await expect(
      page.getByText(/http:\/\/staging\.example\.com:8080\s*is allowed\./),
    ).toBeVisible();
    await expect(domains.getByText("http://staging.example.com:8080")).toBeVisible();
    await expect(page.getByRole("link", { name: /Open site with the widget/ })).toHaveAttribute(
      "href",
      "http://staging.example.com:8080/#overmark",
    );

    // Seen on: the widget on the host page with this project's key fetches its config.
    await expect(page.getByText(/Not seen yet/)).toBeVisible();
    const site = await browser.newContext();
    const sp = await site.newPage();
    // The demo's host page with this project's snippet (`/site?project=`).
    await sp.goto(`${state.host}/site?project=${project.project.publicKey}`);
    await sp.waitForFunction(() => "Overmark" in window);
    await sp.evaluate(() => (window as unknown as { Overmark: { open(): void } }).Overmark.open());
    await expect(sp.locator("[data-overmark]")).toHaveCount(1);
    await expect
      .poll(
        async () =>
          (await (await page.request.get(`/api/v1/projects/${projectId}/installs`)).json()).installs
            .length,
      )
      .toBe(1);
    await site.close();
    await page.reload();
    await expect(page.getByRole("cell", { name: state.host, exact: true })).toBeVisible();
    // Removing its domain marks it no longer allowed.
    await domains.getByRole("button", { name: `Remove ${hostDomain}` }).click();
    await expect(page.getByText("No longer allowed")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("settings: sections save their own part; the hotkey recorder; delete with the typed name", async ({
    page,
    state,
  }) => {
    await signIn(page, state.people.owner, state.password);
    const api = await apiAs(page, state, state.people.owner);
    const { project } = await api.post(`/organizations/${state.orgs.demo}/projects`, {
      name: unique("Settings"),
      allowedDomains: ["shop.example.com"],
    });
    await api.close();
    await page.goto(`/p/${project.id}/settings`);

    // Who can comment: anyone. No captcha provider exists, so its switch stays hidden. Radios save on change (restyle S13).
    const accessSaved = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().endsWith(`/projects/${project.id}`),
    );
    await page.getByLabel(/Anyone who visits the site/).check();
    expect((await accessSaved).status()).toBe(200);
    await expect(page.getByLabel("Require a captcha")).toHaveCount(0);
    await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible();
    // The default reporter visibility now resolves to "own" (said in the option's label).
    await expect(page.getByText("Default (now: their own and mentions)")).toBeVisible();

    // The hotkey recorder: a plain letter is refused, a combination is taken.
    await page.getByRole("button", { name: "Change", exact: true }).click();
    await page.keyboard.press("k");
    await expect(page.getByText("Add at least one of Ctrl, Alt, Shift or ⌘.")).toBeVisible();
    await page.keyboard.press("Control+Shift+K");
    await expect(page.locator("kbd")).toHaveText("Ctrl+Shift+K");
    const patched = page.waitForResponse(
      (r) =>
        r.request().method() === "PATCH" &&
        r.url().endsWith(`/projects/${project.id}`) &&
        (r.request().postData() ?? "").includes('floatingButton":true'),
    );
    await page.getByLabel("Floating button on every page").check();
    expect((await patched).status()).toBe(200);
    const saved = await (await page.request.get(`/api/v1/projects/${project.id}`)).json();
    expect(saved.project.settings.triggers).toMatchObject({
      hotkey: { enabled: true, combo: "Ctrl+Shift+K" },
      floatingButton: true,
    });
    expect(saved.project.settings.access.whoCanComment).toBe("anyone");
    // The snippet follows.
    await page.getByRole("link", { name: "Install" }).click();
    await expect(page.getByText(/data-hotkey="Ctrl\+Shift\+K" data-button async/)).toBeVisible();

    // Delete: the button waits for the exact name.
    await page.getByRole("link", { name: "Settings", exact: true }).last().click();
    await page.getByRole("button", { name: "Delete project…" }).click();
    const confirm = page.getByRole("alertdialog", { name: `Delete ${project.name}?` });
    const del = confirm.getByRole("button", { name: "Delete project" });
    await expect(del).toHaveAttribute("aria-disabled", "true");
    await confirm.getByRole("textbox").fill(project.name.toUpperCase());
    await expect(del).toHaveAttribute("aria-disabled", "true");
    await confirm.getByRole("textbox").fill(project.name);
    await del.click();
    await expect(page).toHaveURL(new RegExp(`/o/${state.orgs.demo}/projects$`));
    await expect(page.getByText(`Deleted ${project.name}`)).toBeVisible();
    expect((await page.request.get(`/api/v1/projects/${project.id}`)).status()).toBe(404);
  });

  test("capture switches save; form fields follow Screenshots; the storage note when storage is off", async ({
    page,
    state,
  }) => {
    const errors = collectErrors(page);
    await signIn(page, state.people.owner, state.password);
    const api = await apiAs(page, state, state.people.owner);
    const { project } = await api.post(`/organizations/${state.orgs.demo}/projects`, {
      name: unique("Capture"),
      allowedDomains: ["shop.example.com"],
    });
    await api.close();
    await page.goto(`/p/${project.id}/settings`);
    const section = page.getByRole("region", { name: "What the widget captures" });
    const shots = section.getByRole("switch", { name: "Screenshots", exact: true });
    const mask = section.getByRole("switch", { name: "Hide form fields in screenshots" });
    const consoleSwitch = section.getByRole("switch", { name: "Console errors" });
    // On by default (owner decision 1); storage works on the harness, so no note.
    await expect(shots).toBeChecked();
    await expect(mask).toBeChecked();
    await expect(consoleSwitch).toBeChecked();
    await expect(section.getByText(/so no screenshots are taken/)).toHaveCount(0);
    const saved = (part: string) =>
      page.waitForResponse(
        (r) =>
          r.request().method() === "PATCH" &&
          r.url().endsWith(`/projects/${project.id}`) &&
          (r.request().postData() ?? "").includes(part),
      );
    let s = saved('"maskInputs":false');
    await mask.click();
    expect((await s).status()).toBe(200);
    s = saved('"screenshots":false');
    await shots.click();
    expect((await s).status()).toBe(200);
    await expect(mask).toBeDisabled();
    s = saved('"console":false');
    await consoleSwitch.click();
    expect((await s).status()).toBe(200);
    const stored = await (await page.request.get(`/api/v1/projects/${project.id}`)).json();
    expect(stored.project.settings.capture).toEqual({
      screenshots: false,
      console: false,
      maskInputs: false,
    });
    // The widget's config follows.
    const config = await (
      await page.request.get(`/api/v1/w/${project.publicKey}/config`, {
        headers: { origin: "https://shop.example.com" },
      })
    ).json();
    expect(config.settings.capture).toEqual({
      screenshots: false,
      console: false,
      maskInputs: false,
    });

    // Storage off on the instance: the note, with the link to instance settings for its admin.
    await page.route("**/api/health", (r) =>
      r.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          status: "ok",
          version: "0",
          db: "ok",
          migrations: "ok",
          storage: "off",
        }),
      }),
    );
    await page.reload();
    await expect(
      section.getByText("Storage is off on this instance, so no screenshots are taken."),
    ).toBeVisible();
    await section.getByRole("link", { name: "Instance settings" }).click();
    await expect(page).toHaveURL(/\/admin\/settings$/);
    await page.unrouteAll();
    expect(errors).toEqual([]);
  });

  test("a project admin: Install, People and Settings, but no delete and no branding", async ({
    page,
    state,
  }) => {
    await signIn(page, state.people.padmin, state.password);
    await page.goto(`/p/${state.projects.shop.id}/settings`);
    await expect(page.getByRole("heading", { name: "How the widget opens" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Delete project" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Branding" })).toHaveCount(0);
    await page.goto(`/p/${state.projects.shop.id}/install`);
    await expect(page.getByRole("heading", { name: "1. Allowed domains" })).toBeVisible();
    // No organization settings, no "+".
    await expect(
      page.locator("[data-slot=sidebar-container]").getByRole("link", { name: "Settings" }),
    ).toHaveCount(0);
    await expect(
      page.locator("[data-slot=sidebar-container]").getByRole("button", { name: "New project" }),
    ).toHaveCount(0);
  });
});
