import { apiAs, expect, signIn, test } from "./fixtures";

// Dashboard design §11.3 `admin`: sign-up and organization-creation modes take effect, and the
// organizations list. These change instance-wide state, so they run serially and restore what
// they change. The transfer's happy path runs on the throwaway instance of setup.spec.ts, where
// taking the role away cannot race with other specs.

test.describe.configure({ mode: "serial" });

test.describe("instance admin", () => {
  test("sign-up mode: switching to invitation only closes /sign-up at once", async ({
    page,
    browser,
    state,
  }) => {
    await signIn(page, state.people.owner, state.password);
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/admin\/settings$/);
    // The settings sidebar's "Instance settings" is current and the panel titles the screen.
    await expect(
      page
        .getByRole("navigation", { name: "Instance" })
        .getByRole("link", { name: "Instance settings" }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { level: 1, name: "Instance settings" })).toBeAttached();
    const open = page.getByRole("radio", { name: /Anyone can create an account/ });
    const invite = page.getByRole("radio", { name: /By invitation only/ });
    const was = (await open.isChecked()) ? "open" : "invite";
    try {
      await invite.check();
      await expect(page.getByText("Sign-up setting saved")).toBeVisible();
      const visitor = await browser.newContext({ baseURL: state.instance });
      const vp = await visitor.newPage();
      await vp.goto("/sign-up");
      await expect(vp.getByText("Sign-up on this instance is by invitation.")).toBeVisible();
      await open.check();
      await expect(page.getByText("Sign-up setting saved").last()).toBeVisible();
      await vp.goto("/sign-up");
      await expect(vp.getByLabel("Password")).toBeVisible();
      await visitor.close();
      // The audit log has it.
      await page.goto("/admin/audit");
      await expect(page.getByText("changed instance settings").first()).toBeVisible();
    } finally {
      const api = await apiAs(page, state, state.people.owner);
      await api.patch("/instance/settings", { signup: was });
      await api.close();
    }
  });

  test("organization creation: 'anyone' lets a member create one", async ({
    page,
    browser,
    state,
  }) => {
    await signIn(page, state.people.owner, state.password);
    await page.goto("/admin/settings");
    const anyone = page.getByRole("radio", { name: /Any signed-in person/ });
    try {
      await anyone.check();
      await expect(page.getByText("Organization setting saved")).toBeVisible();
      const other = await browser.newContext({ baseURL: state.instance });
      const op = await other.newPage();
      await signIn(op, state.people.mod, state.password);
      const me = await (await op.request.get("/api/v1/me")).json();
      expect(me.can.createOrganization).toBe(true);
      await other.close();
    } finally {
      const api = await apiAs(page, state, state.people.owner);
      await api.patch("/instance/settings", { orgCreation: "instance_admin" });
      await api.close();
    }
  });

  test("storage: driver, location, state and usage; off and failing say so", async ({
    page,
    state,
  }) => {
    await signIn(page, state.people.owner, state.password);
    await page.goto("/admin/settings");
    const storage = page.getByRole("region", { name: "Storage" });
    // The harness keeps screenshots on local disk in a temp folder, with the seeded one stored.
    await expect(storage.getByText("Working")).toBeVisible();
    await expect(storage.getByText(/^Local disk/)).toBeVisible();
    await expect(storage.getByText(/overmark-demo-storage-/)).toBeVisible();
    await expect(storage.getByText(/\d+ screenshots? · /)).toBeVisible();
    await expect(storage.getByText("Last checked")).toBeVisible();
    const real = await (await page.request.get("/api/v1/instance/settings")).json();
    expect(real.status.storage.usage.files).toBeGreaterThanOrEqual(1);
    // Off and failing, from the same screen (the harness itself always has storage).
    const answer = (s: object) =>
      page.route("**/api/v1/instance/settings", (r) =>
        r.fulfill({
          contentType: "application/json",
          body: JSON.stringify({ ...real, status: { ...real.status, storage: s } }),
        }),
      );
    await answer({
      driver: "s3",
      state: "error",
      location: "overmark at r2.cloudflarestorage.com",
      checkedAt: new Date().toISOString(),
      error: "s3 PUT 403 SignatureDoesNotMatch",
      usage: { files: 0, bytes: 0 },
    });
    await page.reload();
    await expect(storage.getByText("Not working")).toBeVisible();
    await expect(storage.getByText("s3 PUT 403 SignatureDoesNotMatch")).toBeVisible();
    await page.unrouteAll();
    await answer({
      driver: "off",
      state: "off",
      location: null,
      checkedAt: null,
      error: null,
      usage: { files: 0, bytes: 0 },
    });
    await page.reload();
    await expect(storage.getByText("Off", { exact: true })).toBeVisible();
    await expect(storage.getByText(/Screenshots are off\. Set STORAGE_DRIVER/)).toBeVisible();
    await page.unrouteAll();
  });

  test("organizations list, and the warning bar inside one", async ({ page, state }) => {
    await signIn(page, state.people.owner, state.password);
    await page.goto("/admin/organizations");
    await expect(
      page.getByText(
        "Opening an organization you’re not a member of is recorded in its audit log.",
      ),
    ).toBeVisible();
    await page.getByRole("link", { name: "Other Co" }).click();
    await expect(page).toHaveURL(new RegExp(`/o/${state.other.orgId}/projects$`));
    await expect(page.getByText(/as instance admin/)).toBeVisible();
  });
});
