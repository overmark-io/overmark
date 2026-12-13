import type { Page } from "@playwright/test";
import { expect, freshEmail, link, mailTo, signIn, test } from "./fixtures";

// Dashboard design §11.3 `invite`: email invite for a new address (one click with a name), for an
// existing account (sign in), for another signed-in account (mismatch), a link invite signed out
// (create account), expired and revoked texts, and the token gone from the URL and storage.

async function ownerApi(page: Page, instance: string, email: string, password: string) {
  const ctx = await page.context().browser()?.newContext({ baseURL: instance });
  if (!ctx) throw new Error("no browser");
  const p = await ctx.newPage();
  await signIn(p, email, password);
  return {
    post: (path: string, data: unknown) =>
      p.request.post(`/api/v1${path}`, { data, headers: { origin: instance } }),
    close: () => ctx.close(),
  };
}

async function expectNoToken(page: Page, token: string) {
  const where = await page.evaluate(() => ({
    url: location.href,
    local: JSON.stringify({ ...localStorage }),
    session: JSON.stringify({ ...sessionStorage }),
  }));
  expect(where.url).not.toContain(token);
  expect(where.local).not.toContain(token);
  expect(where.session).not.toContain(token);
}

test.describe("@cross invites", () => {
  test("an emailed invite to a new address: one click with a name, lands in the project", async ({
    page,
    state,
  }) => {
    const email = freshEmail("join");
    const owner = await ownerApi(page, state.instance, state.people.owner, state.password);
    const before = Date.now();
    expect(
      (
        await owner.post(`/projects/${state.projects.lab.id}/invites`, {
          type: "email",
          email,
          role: "moderator",
        })
      ).status(),
    ).toBe(201);
    await owner.close();
    const url = link(await mailTo(email, before), "/invite#");
    const token = url.split("#")[1] ?? "";
    await page.goto(url);
    await expect(page.getByRole("heading", { name: "Join Lab" })).toBeVisible();
    await expect(page.getByText("Olivia Owner invited you as moderator.")).toBeVisible();
    await expectNoToken(page, token);
    await page.getByLabel("Your name").fill("Jo Joiner");
    await page.getByRole("button", { name: "Join" }).click();
    await expect(page).toHaveURL(new RegExp(`/p/${state.projects.lab.id}/comments$`));
    await expect(page.getByText("You joined Lab")).toBeVisible();
    await expectNoToken(page, token);
    const me = await (await page.request.get("/api/v1/me")).json();
    expect(me.projects.map((p: { id: string; role: string }) => [p.id, p.role])).toContainEqual([
      state.projects.lab.id,
      "moderator",
    ]);
  });

  test("an email invite for an existing account: sign in to accept", async ({ page, state }) => {
    // A fresh account of its own (made by a one-click invite to Open, then given a password by
    // reset), so parallel projects never share it.
    const email = freshEmail("existing");
    const owner = await ownerApi(page, state.instance, state.people.owner, state.password);
    let before = Date.now();
    expect(
      (
        await owner.post(`/projects/${state.projects.open.id}/invites`, {
          type: "email",
          email,
          role: "reporter",
        })
      ).status(),
    ).toBe(201);
    const first = await page.context().browser()?.newContext({ baseURL: state.instance });
    const fp = await first?.newPage();
    if (!fp || !first) throw new Error("no page");
    await fp.goto(link(await mailTo(email, before), "/invite#"));
    await fp.getByLabel("Your name").fill("Ezra Existing");
    await fp.getByRole("button", { name: "Join" }).click();
    await expect(fp).toHaveURL(/\/p\/[^/]+\/comments$/);
    before = Date.now();
    await fp.request.post("/api/auth/request-password-reset", {
      data: { email, redirectTo: "/reset-password" },
      headers: { origin: state.instance },
    });
    const reset = link(await mailTo(email, before), "/reset-password/");
    // The reset link in a tab of its own, without the session. Clearing the cookies under the
    // comments page left its pending requests to come back 401, and the dashboard's signed-out
    // redirect then interrupted the goto to the link (CI run 44772681406, WebKit).
    await fp.close();
    await first.clearCookies();
    const rp = await first.newPage();
    await rp.goto(reset);
    await rp.getByLabel("New password", { exact: true }).fill("ezra's long password");
    await rp.getByLabel("Repeat password").fill("ezra's long password");
    await rp.getByRole("button", { name: "Change password" }).click();
    await expect(rp).toHaveURL(/\/sign-in/);
    await first.close();

    before = Date.now();
    expect(
      (
        await owner.post(`/projects/${state.projects.lab.id}/invites`, {
          type: "email",
          email,
          role: "moderator",
        })
      ).status(),
    ).toBe(201);
    await owner.close();
    await page.goto(link(await mailTo(email, before), "/invite#"));
    await expect(page.getByText(`Sign in as ${email} to accept.`)).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveValue(email);
    await page.getByLabel("Password").fill("ezra's long password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/p/${state.projects.lab.id}/comments$`));
  });

  test("signed in as someone else: the mismatch row", async ({ page, state }) => {
    test.skip(!state.invites.emailed, "needs email");
    await signIn(page, state.people.reporter, state.password);
    await page.goto(`/invite#${state.invites.emailed}`);
    await expect(page.getByText("This invite is for invitee@demo.test.")).toBeVisible();
    await expect(page.getByText(`You’re signed in as ${state.people.reporter}.`)).toBeVisible();
    await page.getByRole("button", { name: "Sign out and continue" }).click();
    await expect(page.getByText("Sign in as invitee@demo.test to accept.")).toBeVisible();
    await expectNoToken(page, state.invites.emailed ?? "");
  });

  test("a link invite signed out: create an account, confirm by email, joined", async ({
    page,
    state,
  }) => {
    const owner = await ownerApi(page, state.instance, state.people.owner, state.password);
    const created = await (
      await owner.post(`/projects/${state.projects.lab.id}/invites`, {
        type: "link",
        role: "reporter",
        maxUses: 1,
      })
    ).json();
    await owner.close();
    const token = (created.link as string).split("#")[1] ?? "";
    const email = freshEmail("linkjoin");
    await page.goto(`/invite#${token}`);
    await expect(page.getByRole("heading", { name: "Join Lab" })).toBeVisible();
    await expectNoToken(page, token);
    await page.getByRole("button", { name: "Create an account" }).click();
    const before = Date.now();
    await page.getByLabel("Name").fill("Lin Kinvite");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("lin's long password");
    await page.getByRole("button", { name: "Create account and join" }).click();
    await expect(page.getByText("Then come back to this tab to accept the invite.")).toBeVisible();
    await expectNoToken(page, token);
    // The confirmation opened in another tab of this browser signs the person in…
    const mail = await mailTo(email, before);
    const tab = await page.context().newPage();
    await tab.goto(link(mail, "/api/auth/verify-email"));
    await tab.getByRole("button", { name: "Confirm email address" }).click();
    await expect(tab.getByRole("heading", { name: "Email address confirmed" })).toBeVisible();
    await expect(tab.getByText("Your password is unchanged.")).toBeVisible();
    await tab.close();
    // …and this tab accepts the invite on focus.
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(page).toHaveURL(new RegExp(`/p/${state.projects.lab.id}/comments$`), {
      timeout: 15_000,
    });
  });

  test("expired and revoked invites say so", async ({ page, state }) => {
    await page.goto(`/invite#${state.invites.expired}`);
    await expect(page.getByRole("heading", { name: "This invite has expired" })).toBeVisible();
    await page.goto(`/invite#${state.invites.revoked}`);
    await expect(page.getByRole("heading", { name: "This invite was withdrawn" })).toBeVisible();
    await page.goto("/invite#omi_doesnotexistdoesnotexistdoesnotexist");
    await expect(
      page.getByRole("heading", { name: "This invite link doesn’t work." }),
    ).toBeVisible();
    await page.goto("/invite");
    await expect(
      page.getByText("Open the invite link from your email or message again."),
    ).toBeVisible();
  });
});
