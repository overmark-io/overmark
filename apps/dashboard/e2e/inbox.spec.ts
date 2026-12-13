import {
  apiAs,
  backToList,
  collectErrors,
  expect,
  freshMember,
  freshProject,
  mainNav,
  test,
} from "./fixtures";

// Dashboard design §11.3 `inbox`: the three lists with counts, Unread only, mark read on open,
// project names on rows, the badge and the title count. And the visibility rule: with
// own-comments-only, a second reporter sees neither the thread nor a count that reveals it.

test.describe("@responsive inbox", () => {
  test("a mention shows unread under Mentions; opening it clears the count, badge and title", async ({
    page,
    state,
  }) => {
    const errors = collectErrors(page);
    const project = await freshProject(page, state);
    const rep = await freshMember(page, state, project.id, "reporter", "Ivy Inbox");
    const p = rep.page;
    await p.goto("/inbox?list=mentions");
    await expect(p.getByText("When someone mentions you, it shows up here.")).toBeVisible();

    const owner = await apiAs(page, state, state.people.owner);
    const { comment } = (await owner.post(`/projects/${project.id}/comments`, {
      body: `@[user:${rep.id}] please check the new banner`,
      url: `${state.host}/plain`,
    })) as { comment: { id: string } };
    await owner.close();

    await p.reload();
    const tab = p.getByRole("tab", { name: /^Mentions, 1 unread$/ });
    await expect(tab).toBeVisible();
    await expect(p).toHaveTitle(/^\(1\) /);
    const inboxLink = p.getByRole("link", { name: "Inbox, 1 unread" }).first();
    await expect(inboxLink).toBeVisible();
    const row = p.getByRole("list", { name: "Mentions" }).getByRole("listitem");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("please check the new banner");
    // One project only: the row does not repeat its name (restyle S9).
    await expect(row).not.toContainText(project.name);
    await expect(row.locator(".unread-dot")).toHaveCount(1);
    await p.getByRole("switch", { name: "Unread only" }).check();
    await expect(p).toHaveURL(/unread=1/);
    await expect(row).toHaveCount(1);

    await row.getByRole("link").click();
    await expect(p).toHaveURL(new RegExp(`/inbox/${comment.id}`));
    await expect(p.getByText("please check the new banner").first()).toBeVisible();
    await expect(p).not.toHaveTitle(/^\(\d+\)/);
    await backToList(p);
    await expect(p.getByRole("tab", { name: "Mentions", exact: true })).toBeVisible();
    await expect(p.getByRole("link", { name: "Inbox", exact: true }).first()).toBeVisible();
    await expect(p.getByRole("list", { name: "Mentions" }).locator(".unread-dot")).toHaveCount(0);

    // Read now: "Unread only" leaves nothing; off, Mine and Following.
    await p.getByRole("tab", { name: /^Following/ }).click();
    await expect(p.getByText("You’re all caught up.")).toBeVisible();
    await p.getByRole("switch", { name: "Unread only" }).uncheck();
    await expect(p).toHaveURL(/list=following/);
    await expect(p.getByRole("list", { name: "Following" }).getByRole("listitem")).toHaveCount(1);
    await p.getByRole("tab", { name: /^Mine/ }).click();
    await expect(p.getByText("Comments you write or are assigned will be here.")).toBeVisible();
    await p.context().close();
    expect(errors).toEqual([]);
  });

  test("a person in several projects sees each row's project name, in place of the path (review S4)", async ({
    page,
    state,
  }) => {
    const first = await freshProject(page, state);
    const second = await freshProject(page, state);
    const rep = await freshMember(page, state, first.id, "reporter", "Pia Projects");
    const owner = await apiAs(page, state, state.people.owner);
    const { link } = (await owner.post(`/projects/${second.id}/invites`, {
      type: "link",
      role: "reporter",
    })) as { link: string };
    const p = rep.page;
    await p.goto(link);
    await p.getByRole("button", { name: /^Accept as/ }).click();
    await expect(p).toHaveURL(new RegExp(`/p/${second.id}/comments$`));
    for (const [project, body] of [
      [first, "first project banner"],
      [second, "second project footer"],
    ] as const) {
      await owner.post(`/projects/${project.id}/comments`, {
        body: `@[user:${rep.id}] ${body}`,
        url: `${state.host}/plain/very/long/path/that/would/crowd/the/row`,
      });
    }
    await owner.close();

    await p.goto("/inbox?list=mentions");
    const rows = p.getByRole("list", { name: "Mentions" }).getByRole("listitem");
    await expect(rows).toHaveCount(2);
    for (const [project, body] of [
      [first, "first project banner"],
      [second, "second project footer"],
    ] as const) {
      const row = rows.filter({ hasText: body });
      await expect(row).toContainText(project.name);
      // The path gives way to the project name, and the name is never squeezed to nothing.
      await expect(row).not.toContainText("/plain/very/long");
      const name = row.locator(`[title="${project.name}"]`);
      expect((await name.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(20);
    }
    await p.context().close();
  });

  test("own-comments-only: a second reporter sees neither the thread nor a count that reveals it", async ({
    page,
    state,
  }) => {
    const project = await freshProject(page, state, {
      reporterVisibility: "own",
    });
    const a = await freshMember(page, state, project.id, "reporter", "Ann First");
    const b = await freshMember(page, state, project.id, "reporter", "Ben Second");
    const owner = await apiAs(page, state, state.people.owner);
    const { comment } = (await owner.post(`/projects/${project.id}/comments`, {
      body: `@[user:${a.id}] only for Ann`,
      url: `${state.host}/plain`,
    })) as { comment: { id: string } };
    await owner.close();

    await a.page.goto(`/p/${project.id}/comments`);
    await expect(a.page.getByRole("list", { name: "Comments" })).toContainText("only for Ann");

    const p = b.page;
    await p.goto(`/p/${project.id}/comments?status=open,in_progress,resolved`);
    await expect(p.getByText(/^No comments\./)).toBeVisible();
    await expect(
      p.getByRole("group", { name: /^Status/ }).getByRole("button", { name: /^All, 0 comments/ }),
    ).toBeVisible();
    await p.goto("/inbox?list=mentions");
    await expect(p.getByText("When someone mentions you, it shows up here.")).toBeVisible();
    await expect(p.getByRole("link", { name: /^Inbox, \d+ unread$/ })).toHaveCount(0);
    await p.goto(`/p/${project.id}/comments/${comment.id}`);
    await expect(p.getByText("This comment doesn’t exist or you can’t see it.")).toBeVisible();
    await p.goto(`/c/${comment.id}`);
    await expect(
      p.getByText("This page doesn’t exist or you don’t have access to it."),
    ).toBeVisible();
    await a.page.context().close();
    await p.context().close();
  });

  test("a reporter sees only the inbox and their projects; admin URLs typed by hand are not found", async ({
    page,
    state,
  }) => {
    const project = await freshProject(page, state);
    const rep = await freshMember(page, state, project.id, "reporter", "Rex Reduced");
    const p = rep.page;
    await p.goto("/inbox");
    await expect(p.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
    const nav = await mainNav(p);
    await expect(nav.getByRole("link", { name: project.name })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Shop" })).toHaveCount(0);
    await expect(nav.getByRole("button", { name: /^Organization:/ })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "Instance" })).toHaveCount(0);
    for (const path of ["/admin", "/admin/settings", "/admin/organizations", "/admin/audit"]) {
      await p.goto(path);
      await expect(p.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
    }
    await p.goto(`/p/${state.projects.shop.id}/comments`);
    await expect(p.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
    await p.context().close();
  });
});
