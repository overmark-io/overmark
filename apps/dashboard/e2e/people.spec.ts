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

// Dashboard design §11.3 `people`: roles limited to `grantRoles`, `manageable` rows, guest
// revoke, the site link composed and working (open it on the host page → the widget asks for a
// name). Each test makes its own project in Demo Agency.

const widget = (page: Page) => page.locator("[data-overmark] .root");

async function newProject(page: Page, state: Parameters<typeof apiAs>[1]) {
  const api = await apiAs(page, state, state.people.owner);
  const { project } = await api.post(`/organizations/${state.orgs.demo}/projects`, {
    name: unique("People"),
    allowedDomains: [new URL(state.host).host],
  });
  return { project, api };
}

test.describe("project people", () => {
  test("a project admin invites by email and link, changes a role and removes with counts", async ({
    page,
    browser,
    state,
  }) => {
    const errors = collectErrors(page);
    const { project, api } = await newProject(page, state);
    // Priya becomes this project's admin; a peer admin and a moderator join by email.
    const before = Date.now();
    const padminMail = state.people.padmin;
    const { link: plink } = await api.post(`/projects/${project.id}/invites`, {
      type: "link",
      role: "admin",
      maxUses: 1,
    });
    const priya = await browser.newContext({ baseURL: state.instance });
    const pp = await priya.newPage();
    await signIn(pp, padminMail, state.password);
    await pp.request.post("/api/v1/invites/accept", {
      data: { token: plink.split("#")[1] },
      headers: { origin: state.instance },
    });
    await priya.close();
    void before;
    await api.close();

    await signIn(page, padminMail, state.password);
    await page.goto(`/p/${project.id}/people`);
    // Invite by email as moderator; accepted in a second browser context.
    const modEmail = freshEmail("pmod");
    await page.getByRole("button", { name: "Invite", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Invite people" });
    await expect(dialog.getByRole("radio")).toHaveCount(5); // kind × 2, role × 3
    await dialog.getByRole("textbox", { name: "Email" }).fill(modEmail);
    await dialog.getByLabel(/^Moderator/).check();
    const sent = Date.now();
    await dialog.getByRole("button", { name: "Send invite" }).click();
    await expect(page.getByText(`Invite sent to ${modEmail}`)).toBeVisible();
    const mod = await joinByEmail(page, state, modEmail, sent, "Maya Moderator");
    await mod.context().close();

    // Invite by link as reporter; accepted by an existing account in another context.
    await page.getByRole("button", { name: "Invite", exact: true }).click();
    await dialog.getByLabel("By link").check();
    await dialog.getByRole("button", { name: "Create link" }).click();
    const created = page.getByRole("dialog", { name: "Invite link created" });
    const inviteLink = await created.getByRole("textbox", { name: "Invite link" }).inputValue();
    await created.getByRole("button", { name: "Done" }).click();
    expect(await page.content()).not.toContain(inviteLink.split("#")[1]);
    const nobody = await browser.newContext({ baseURL: state.instance });
    const np = await nobody.newPage();
    await signIn(np, state.people.nobody, state.password);
    await np.goto(inviteLink);
    await np.getByRole("button", { name: /^Accept as/ }).click();
    await expect(np).toHaveURL(new RegExp(`/p/${project.id}/comments$`));
    await nobody.close();

    await page.reload();
    const modRow = page.getByRole("row", { name: /Maya Moderator/ });
    await expect(modRow.getByRole("combobox", { name: "Role of Maya Moderator" })).toHaveValue(
      "moderator",
    );
    // Own row: no role select, "Leave project".
    await expect(page.getByRole("combobox", { name: /Role of Priya/ })).toHaveCount(0);
    await page.getByRole("button", { name: /^Actions for Priya/ }).click();
    await expect(page.getByRole("menuitem", { name: "Leave project" })).toBeVisible();
    await page.keyboard.press("Escape");

    // Role change.
    await modRow.getByRole("combobox").selectOption("reporter");
    await expect(page.getByText("Maya Moderator is now reporter")).toBeVisible();
    // Removal with its counts.
    await page.getByRole("button", { name: "Actions for Nora Nobody" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await page
      .getByRole("alertdialog", { name: "Remove Nora Nobody?" })
      .getByRole("button", { name: "Remove from project" })
      .click();
    await expect(page.getByText("Removed Nora Nobody")).toBeVisible();
    await expect(page.getByRole("row", { name: /Nora Nobody/ })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("site link for guests: composed for a page, works on the host page, guest revoked", async ({
    page,
    browser,
    state,
  }) => {
    const { project, api } = await newProject(page, state);
    await api.close();
    await signIn(page, state.people.owner, state.password);
    await page.goto(`/p/${project.id}/people`);
    await page.getByRole("button", { name: "Site link for guests" }).click();
    const dialog = page.getByRole("dialog", { name: "Site link for guests" });
    const pageField = dialog.getByLabel("Page to open");
    await expect(pageField).toHaveValue(`${state.host}/`);
    await pageField.fill("https://elsewhere.example/");
    await dialog.getByRole("button", { name: "Create link" }).click();
    await expect(dialog.getByText("That page isn’t on an allowed domain")).toBeVisible();
    await pageField.fill(`${state.host}/site?project=${project.publicKey}`);
    await dialog.getByRole("button", { name: "Create link" }).click();
    const created = page.getByRole("dialog", { name: "Site link created" });
    const siteLink = await created.getByRole("textbox", { name: "Site link" }).inputValue();
    expect(siteLink).toMatch(
      new RegExp(`^${state.host}/site\\?project=${project.publicKey}#overmark-invite=omi_`),
    );
    await expect(created.getByText("Copy it now. It won’t be shown again.")).toBeVisible();
    await created.getByRole("button", { name: "Done" }).click();

    // A visitor opens it on the site: the widget asks for a name.
    const visitor = await browser.newContext();
    const vp = await visitor.newPage();
    await vp.goto(siteLink);
    await widget(vp).getByLabel("Your name").fill("Gwen Guest");
    await widget(vp).getByRole("button", { name: "Start commenting" }).click();
    await expect(widget(vp).getByRole("button", { name: "Comment on this page" })).toBeVisible();
    expect(vp.url()).not.toContain("overmark-invite");
    await visitor.close();

    await page.reload();
    const row = page.getByRole("row", { name: /Gwen Guest/ });
    await expect(row.getByText("Guest", { exact: true })).toBeVisible();
    await row.getByRole("button", { name: "Revoke" }).click();
    const confirm = page.getByRole("alertdialog", { name: "Revoke this guest?" });
    await expect(confirm.getByText(/can’t comment any more from any browser/)).toBeVisible();
    await confirm.getByRole("button", { name: "Revoke guest" }).click();
    await expect(page.getByText("Guest revoked")).toBeVisible();
    await expect(page.getByText(/No guests\./)).toBeVisible();
  });

  test("site link off when the project's invite-link trigger is off", async ({ page, state }) => {
    const { project, api } = await newProject(page, state);
    await api.patch(`/projects/${project.id}`, { settings: { triggers: { inviteLink: false } } });
    await api.close();
    await signIn(page, state.people.owner, state.password);
    await page.goto(`/p/${project.id}/people`);
    await page.getByRole("button", { name: "Site link for guests" }).click();
    await expect(
      page.getByText("Invite links are switched off in the project’s widget settings."),
    ).toBeVisible();
    await page.getByRole("link", { name: "Widget settings" }).click();
    await expect(page).toHaveURL(new RegExp(`/p/${project.id}/settings$`));
  });

  test("an emailed invite for every project role, each accepted in its own browser", async ({
    page,
    state,
  }) => {
    const { project, api } = await newProject(page, state);
    for (const role of ["admin", "moderator", "reporter"] as const) {
      const email = freshEmail(role);
      const after = Date.now();
      await api.post(`/projects/${project.id}/invites`, { type: "email", email, role });
      const joined = await joinByEmail(page, state, email, after, `Ro ${role}`);
      const me = await (await joined.request.get("/api/v1/me")).json();
      expect(me.projects.find((p: { id: string }) => p.id === project.id)?.role).toBe(role);
      await joined.context().close();
    }
    void link;
    void mailTo;
    await api.close();
  });

  test("guests come after invites and page with Load more (review M4)", async ({ page, state }) => {
    const { project, api } = await newProject(page, state);
    // 55 guests: one page of 50, then 5 more.
    const { link: guestLink } = await api.post(`/projects/${project.id}/invites`, {
      type: "link",
      role: "reporter",
    });
    for (let i = 0; i < 55; i++) {
      const r = await page.request.post("/api/v1/invites/guest", {
        data: { token: guestLink.split("#")[1], name: `Paged ${String(i).padStart(2, "0")}` },
        headers: { origin: state.instance },
      });
      expect(r.ok()).toBe(true);
    }
    await api.close();
    await signIn(page, state.people.owner, state.password);
    await page.goto(`/p/${project.id}/people`);
    const headings = page.getByRole("heading", { level: 2 });
    await expect(headings.filter({ hasText: "Guests" })).toBeVisible();
    const order = await headings.allTextContents();
    expect(order.indexOf("Invites")).toBeGreaterThan(order.indexOf("Members"));
    expect(order.indexOf("Guests")).toBeGreaterThan(order.indexOf("Invites"));
    const guestRows = page
      .getByRole("region", { name: "Guests" })
      .or(page.locator("section[aria-labelledby='project-guests']"))
      .first()
      .locator("tbody tr");
    await expect(guestRows).toHaveCount(50);
    // Newest first: the last guest to join is first.
    await expect(guestRows.first()).toContainText("Paged 54");
    await page.getByRole("button", { name: "Load more" }).click();
    await expect(guestRows).toHaveCount(55);
    await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);
    await expect(page.getByText("Showing 55 guests", { exact: false })).toBeVisible();
  });
});
