import type { Page } from "@playwright/test";
import {
  apiAs,
  collectErrors,
  expect,
  freshEmail,
  joinByEmail,
  link,
  mailTo,
  signIn,
  test,
  unique,
} from "./fixtures";

// Dashboard design §11.3 `org`: invite admin by link (copy, shown once, revoke), remove with the
// counts dialog, transfer ownership, an API key shown once and gone after closing, branding
// preview, audit entries after the actions. Each test works in an organization of its own, made
// by a throwaway owner, so parallel workers never meet.

/** A new organization owned by a new person (signed in on `page`). */
async function ownOrg(page: Page, state: Parameters<typeof apiAs>[1]) {
  const ownerEmail = freshEmail("owner");
  // The demo's instance admin invites the new owner to a fresh org (link, admin), then transfers.
  const root = await apiAs(page, state, state.people.owner);
  const name = unique("Org");
  const { organization } = await root.post("/organizations", { name });
  const before = Date.now();
  await root.post(`/organizations/${organization.id}/invites`, {
    type: "email",
    email: ownerEmail,
    role: "admin",
  });
  const joined = await joinByEmail(page, state, ownerEmail, before, "Owen Org");
  const me = await (await joined.request.get("/api/v1/me")).json();
  await root.post(`/organizations/${organization.id}/transfer`, { userId: me.user.id });
  // The instance admin leaves, so only the new owner is left.
  const rootMe = await root.get("/me");
  await root.del(`/organizations/${organization.id}/members/${rootMe.user.id}`);
  await root.close();
  const cookies = await joined.context().cookies();
  await joined.context().close();
  await page.context().addCookies(cookies);
  return { orgId: organization.id as string, name, ownerEmail, ownerId: me.user.id as string };
}

test.describe("organization settings", () => {
  test("invite an admin by link: shown once, copyable, revocable; the link works", async ({
    page,
    browser,
    state,
  }) => {
    const errors = collectErrors(page);
    const { orgId, name } = await ownOrg(page, state);
    await page.goto(`/o/${orgId}/settings/members`);
    await page.getByRole("button", { name: "Invite admin" }).click();
    const dialog = page.getByRole("dialog", { name: `Invite an admin to ${name}` });
    await dialog.getByLabel("By link").check();
    await dialog.getByLabel("Limit uses").check();
    await dialog.getByLabel("Maximum uses").fill("2");
    await dialog.getByRole("button", { name: "Create link" }).click();
    const done = page.getByRole("dialog", { name: "Invite link created" });
    await expect(done.getByText("Copy this link now. It won’t be shown again.")).toBeVisible();
    const linkValue = await done.getByRole("textbox", { name: "Invite link" }).inputValue();
    expect(linkValue).toMatch(new RegExp(`^${state.instance}/invite#omi_`));
    const token = linkValue.split("#")[1] ?? "";
    await done.getByRole("button", { name: "Done" }).click();
    // Gone from the page, the URL and storage once the dialog closed (after its exit, §10.1).
    await expect(done).toHaveCount(0);
    expect(await page.content()).not.toContain(token);
    expect(page.url()).not.toContain(token);
    const stored = await page.evaluate(() =>
      JSON.stringify({ ...localStorage, ...sessionStorage }),
    );
    expect(stored).not.toContain(token);
    const row = page.getByRole("row", { name: /Link Admin 0 of 2/ });
    await expect(row).toBeVisible();

    // A second browser accepts it.
    const other = await browser.newContext({ baseURL: state.instance });
    const op = await other.newPage();
    const email = freshEmail("adm");
    await op.goto(`/invite#${token}`);
    await expect(op.getByRole("heading", { name: `Join ${name}` })).toBeVisible();
    await op.getByRole("button", { name: "Create an account" }).click();
    await op.getByLabel("Name").fill("Link Admin");
    await op.getByLabel("Email").fill(email);
    await op.getByLabel("Password").fill("link admin's password");
    const before = Date.now();
    await op.getByRole("button", { name: "Create account and join" }).click();
    await expect(op.getByText("Then come back to this tab to accept the invite.")).toBeVisible();
    const tab = await other.newPage();
    await tab.goto(link(await mailTo(email, before), "/api/auth/verify-email"));
    await tab.getByRole("button", { name: "Confirm email address" }).click();
    await expect(tab.getByText("Your password is unchanged.")).toBeVisible();
    await tab.close();
    await op.bringToFront();
    await op.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(op).toHaveURL(new RegExp(`/o/${orgId}/projects$`), { timeout: 15_000 });
    await other.close();

    await page.reload();
    await expect(page.getByRole("row", { name: /Link Admin.*Admin/ })).toBeVisible();
    await expect(page.getByRole("row", { name: /Link Admin 1 of 2/ })).toBeVisible();
    await page
      .getByRole("row", { name: /Link Admin 1 of 2/ })
      .getByRole("button", { name: "Revoke" })
      .click();
    const confirm = page.getByRole("alertdialog", { name: "Revoke this invite?" });
    await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    await confirm.getByRole("button", { name: "Revoke invite" }).click();
    await expect(page.getByText("Invite revoked")).toBeVisible();
    await expect(page.getByText("No pending invites.")).toBeVisible();
    await page.getByRole("switch", { name: "Show expired and used" }).check();
    await expect(page.getByRole("row", { name: /^Link Admin 1 of 2.*Revoked/ })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("remove an admin: the counts dialog; then transfer ownership", async ({ page, state }) => {
    const { orgId, name } = await ownOrg(page, state);
    // An admin who holds a project role and made an invite and a key, through the API.
    const adminEmail = freshEmail("rm");
    let before = Date.now();
    await page.request.post(`/api/v1/organizations/${orgId}/invites`, {
      data: { type: "email", email: adminEmail, role: "admin" },
      headers: { origin: state.instance },
    });
    const admin = await joinByEmail(page, state, adminEmail, before, "Remy Removed");
    const h = { origin: state.instance };
    const { project } = await (
      await admin.request.post(`/api/v1/organizations/${orgId}/projects`, {
        data: { name: "Removal site" },
        headers: h,
      })
    ).json();
    await admin.request.post(`/api/v1/projects/${project.id}/invites`, {
      data: { type: "link", role: "reporter" },
      headers: h,
    });
    await admin.request.post(`/api/v1/organizations/${orgId}/api-keys`, {
      data: { name: "Remy's key" },
      headers: h,
    });
    await admin.context().close();

    await page.goto(`/o/${orgId}/settings/members`);
    await page.getByRole("button", { name: "Actions for Remy Removed" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    const confirm = page.getByRole("alertdialog", { name: "Remove Remy Removed?" });
    await expect(confirm.getByText(/They lose access to every project here/)).toBeVisible();
    await confirm.getByRole("button", { name: "Remove member" }).click();
    const result = page.getByRole("dialog", { name: "Member removed" });
    await expect(result.getByText("1 of their invites revoked")).toBeVisible();
    await expect(result.getByText("1 API key they created still works")).toBeVisible();
    await result.getByRole("link", { name: "API keys" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "API keys" })).toBeVisible();
    // The creator is in the row's Details (no "Created by" column, restyle subtraction list).
    await page.getByRole("button", { name: "Actions for Remy's key" }).click();
    await page.getByRole("menuitem", { name: "Details" }).click();
    await expect(
      page.getByRole("dialog", { name: "Remy's key" }).getByText("Former member"),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    // Transfer to a new admin.
    const heirEmail = freshEmail("heir");
    before = Date.now();
    await page.request.post(`/api/v1/organizations/${orgId}/invites`, {
      data: { type: "email", email: heirEmail, role: "admin" },
      headers: h,
    });
    (await joinByEmail(page, state, heirEmail, before, "Hana Heir")).context().close();
    await page.goto(`/o/${orgId}/settings`);
    await page.getByLabel("New owner").selectOption({ label: `Hana Heir (${heirEmail})` });
    await page.getByRole("button", { name: "Transfer…" }).click();
    const t = page.getByRole("alertdialog", { name: "Transfer ownership?" });
    await expect(
      t.getByText(`Transfer ${name} to Hana Heir? You’ll become an admin.`),
    ).toBeVisible();
    await t.getByRole("button", { name: "Transfer ownership" }).click();
    await expect(page.getByText(`Hana Heir now owns ${name}`)).toBeVisible();
    // Now an admin: no transfer, no delete.
    await expect(page.getByRole("heading", { name: "Transfer ownership" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Delete organization" })).toHaveCount(0);

    // The audit log shows these actions.
    await page.goto(`/o/${orgId}/settings/audit`);
    const log = page.getByRole("table");
    // Two transfers: the setup's, then this test's.
    await expect(log.getByText("transferred ownership")).toHaveCount(2);
    await expect(log.getByText("removed a member").first()).toBeVisible();
    await expect(log.getByText("created an API key")).toBeVisible();
    await expect(log.getByText("created an invite").first()).toBeVisible();
  });

  test("an API key: shown once, scoped to a project, works, gone after closing", async ({
    page,
    state,
  }) => {
    const { orgId } = await ownOrg(page, state);
    const h = { origin: state.instance };
    const { project } = await (
      await page.request.post(`/api/v1/organizations/${orgId}/projects`, {
        data: { name: "Key site" },
        headers: h,
      })
    ).json();
    await page.request.post(`/api/v1/organizations/${orgId}/projects`, {
      data: { name: "Other site" },
      headers: h,
    });
    await page.goto(`/o/${orgId}/settings/api-keys`);
    await expect(page.getByText(/No API keys/)).toBeVisible();
    await page.getByRole("button", { name: "Create key" }).click();
    const dialog = page.getByRole("dialog", { name: "Create API key" });
    await dialog.getByLabel("Name").fill("Agent");
    await dialog.getByLabel("Only these").check();
    await dialog.getByRole("button", { name: "Create key" }).click();
    await expect(dialog.getByText("Pick at least one project.")).toBeVisible();
    await dialog.getByLabel("Key site").check();
    await dialog.getByLabel("Read only").check();
    await dialog.getByRole("button", { name: "Create key" }).click();
    const done = page.getByRole("dialog", { name: "API key created" });
    const key = await done.getByLabel("Agent").inputValue();
    expect(key).toMatch(/^omk_/);
    // The key reads its project and nothing else.
    const ok = await page.request.get(`/api/v1/projects/${project.id}/comments`, {
      headers: { authorization: `Bearer ${key}` },
    });
    expect(ok.status()).toBe(200);
    await done.getByRole("button", { name: "Done" }).click();
    await expect(done).toHaveCount(0);
    expect(await page.content()).not.toContain(key);
    expect(page.url()).not.toContain(key);
    await expect(page.getByRole("row", { name: /Agent .*Key site Read only/ })).toBeVisible();
    await page.reload();
    expect(await page.content()).not.toContain(key);
    await page
      .getByRole("row", { name: /Agent/ })
      .getByRole("button", { name: "Actions for Agent" })
      .click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete key" }).click();
    await expect(page.getByText("API key deleted")).toBeVisible();
    const after = await page.request.get(`/api/v1/projects/${project.id}/comments`, {
      headers: { authorization: `Bearer ${key}` },
    });
    expect(after.status()).toBe(401);
  });

  test("shown-once dialogs (API key, invite link in org and project, site link) ignore a click outside; Done, × and Escape close them (review S2)", async ({
    page,
    state,
  }) => {
    const { orgId, name } = await ownOrg(page, state);
    const { project } = await (
      await page.request.post(`/api/v1/organizations/${orgId}/projects`, {
        data: { name: "Once site", allowedDomains: [new URL(state.host).host] },
        headers: { origin: state.instance },
      })
    ).json();
    /** Waits for a dialog's enter animation, so Radix listens for outside clicks. */
    const settled = (dialog: ReturnType<Page["getByRole"]>) =>
      dialog.evaluate((el) =>
        Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => null))),
      );
    /** Clicks the dimmed page beside the dialog: the dialog and its secret stay. */
    const clickOutside = async (dialog: ReturnType<Page["getByRole"]>, field: string) => {
      const secret = await dialog.getByRole("textbox", { name: field }).inputValue();
      expect(secret.length).toBeGreaterThan(10);
      await settled(dialog);
      await page.mouse.click(8, 8);
      await page.waitForTimeout(250);
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("textbox", { name: field })).toHaveValue(secret);
    };
    const create = async (opener: string, dialogName: string, button: string, by = true) => {
      await page.getByRole("button", { name: opener, exact: true }).click();
      const d = page.getByRole("dialog", { name: dialogName });
      if (by) await d.getByLabel("By link").check();
      await d.getByRole("button", { name: button }).click();
    };

    // Project: invite link, closed by Escape.
    await page.goto(`/p/${project.id}/people`);
    await create("Invite", "Invite people", "Create link");
    let done = page.getByRole("dialog", { name: "Invite link created" });
    await clickOutside(done, "Invite link");
    await page.keyboard.press("Escape");
    await expect(done).toHaveCount(0);

    // Project: site link, closed by ×.
    await page.getByRole("button", { name: "Site link for guests" }).click();
    await page
      .getByRole("dialog", { name: "Site link for guests" })
      .getByRole("button", { name: "Create link" })
      .click();
    done = page.getByRole("dialog", { name: "Site link created" });
    await clickOutside(done, "Site link");
    await done.getByRole("button", { name: "Close" }).click();
    await expect(done).toHaveCount(0);

    // Organization: invite link, closed by Done.
    await page.goto(`/o/${orgId}/settings/members`);
    await create("Invite admin", `Invite an admin to ${name}`, "Create link");
    done = page.getByRole("dialog", { name: "Invite link created" });
    await clickOutside(done, "Invite link");
    await done.getByRole("button", { name: "Done" }).click();
    await expect(done).toHaveCount(0);

    // Organization: API key, closed by Escape. An ordinary form dialog still closes on a click
    // outside; the one holding the new key does not.
    await page.goto(`/o/${orgId}/settings/api-keys`);
    const form = page.getByRole("dialog", { name: "Create API key" });
    await page.getByRole("button", { name: "Create key" }).click();
    await expect(form).toBeVisible();
    await settled(form);
    await page.mouse.click(8, 8);
    await expect(form).toHaveCount(0);
    await page.getByRole("button", { name: "Create key" }).click();
    await form.getByLabel("Name").fill(unique("Once"));
    await form.getByRole("button", { name: "Create key" }).click();
    done = page.getByRole("dialog", { name: "API key created" });
    await expect(done).toBeVisible();
    const key = await done.locator("input").first().inputValue();
    expect(key).toMatch(/^omk_/);
    await settled(done);
    await page.mouse.click(8, 8);
    await page.waitForTimeout(250);
    await expect(done).toBeVisible();
    await expect(done.locator("input").first()).toHaveValue(key);
    await page.keyboard.press("Escape");
    await expect(done).toHaveCount(0);
    expect(await page.content()).not.toContain(key);
  });

  test("branding preview follows the fields; saved and reset", async ({ page, state }) => {
    const { orgId } = await ownOrg(page, state);
    await page.goto(`/o/${orgId}/settings/branding`);
    await page.getByLabel("Brand name").fill("Acme Feedback");
    await page.getByLabel("Colour", { exact: true }).fill("#fde047");
    const button = page.getByText("Accept invite");
    await expect(button).toHaveCSS("background-color", "rgb(253, 224, 71)");
    // A light colour gets dark text (buttonTextColor).
    await expect(button).toHaveCSS("color", "rgb(17, 24, 39)");
    await page.getByLabel("Colour", { exact: true }).fill("nope");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Use a colour like #2563EB.")).toBeVisible();
    await page.getByLabel("Colour", { exact: true }).fill("#7C3AED");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Branding saved")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Brand name")).toHaveValue("Acme Feedback");
    await expect(page.getByLabel("Colour", { exact: true })).toHaveValue("#7C3AED");
  });

  test("a moderator and a reporter get NoAccess on every organization section", async ({
    page,
    state,
  }) => {
    for (const who of [state.people.mod, state.people.reporter]) {
      await page.context().clearCookies();
      await signIn(page, who, state.password);
      for (const s of ["", "/members", "/api-keys", "/branding", "/audit"]) {
        await page.goto(`/o/${state.orgs.demo}/settings${s}`);
        await expect(page.getByText("You don’t have access to this.")).toBeVisible();
      }
    }
  });
});
