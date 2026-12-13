import type { Locator, Page } from "@playwright/test";
import {
  apiAs,
  backToList,
  collectErrors,
  type DemoState,
  expect,
  freshMember,
  freshProject,
  signIn,
  test,
} from "./fixtures";

// Dashboard design §11.3 `comments`: filters (each, combined, cleared), counts, Load more, j/k,
// open thread, status/assign/follow optimistic and rolled back on a forced 500, reply with a
// mention, edit, delete, read state clears the unread dot, Open on site lands on the pin.

const rows = (page: Page) => page.getByRole("list", { name: "Comments" }).getByRole("listitem");
const thread = (page: Page) =>
  page
    .getByRole("region", { name: "Thread" })
    .or(page.getByRole("dialog", { name: "Thread" }))
    .first();

/**
 * Seeds comments on a project, newest last: as `who` (an email with the demo password), or
 * through a signed-in page of a person made by `freshMember` (one-click accounts have no
 * password).
 */
async function seedComments(
  page: Page,
  state: DemoState,
  projectId: string,
  who: string | Page,
  bodies: { body: string; path?: string; title?: string }[],
) {
  const api = typeof who === "string" ? await apiAs(page, state, who) : null;
  const post = async (data: unknown) => {
    if (api) return api.post(`/projects/${projectId}/comments`, data);
    const r = await (who as Page).request.post(`/api/v1/projects/${projectId}/comments`, {
      data,
      headers: { origin: state.instance },
    });
    if (!r.ok()) throw new Error(`seed ${r.status()} ${await r.text()}`);
    return r.json();
  };
  const ids: string[] = [];
  for (const b of bodies) {
    const r = (await post({
      body: b.body,
      url: `${state.host}${b.path ?? "/plain"}`,
      ...(b.title ? { pageTitle: b.title } : {}),
    })) as { comment: { id: string } };
    ids.push(r.comment.id);
  }
  await api?.close();
  return ids;
}

/**
 * Runs `fn` on the page and person filters: in place from 640 px, inside the "Filters" bottom
 * sheet on phones (restyle N6), which is closed again afterwards so the list is reachable.
 */
async function withFilters(page: Page, fn: (scope: Page | Locator) => Promise<void>) {
  const open = page.getByRole("button", { name: /^Filters/ });
  if (!(await open.isVisible())) return fn(page);
  await open.click();
  const sheet = page.getByRole("dialog", { name: "Filters" });
  await fn(sheet);
  await sheet.getByRole("button", { name: "Done" }).click();
  await expect(sheet).toHaveCount(0);
}

async function statusSegment(page: Page, name: RegExp) {
  return page.getByRole("group", { name: /^Status/ }).getByRole("button", { name });
}

test.describe("@responsive comments", () => {
  test("filters by status, page, author, assignee and text; chips clear them; counts", async ({
    page,
    state,
  }) => {
    const errors = collectErrors(page);
    const project = await freshProject(page, state);
    const [a, b, c] = await seedComments(page, state, project.id, state.people.owner, [
      { body: "Alpha banner is cut", path: "/pricing" },
      { body: "Beta footer colour", path: "/about" },
      { body: "Gamma pricing table", path: "/pricing?plan=pro" },
    ]);
    const owner = await apiAs(page, state, state.people.owner);
    const me = (await owner.get("/me")) as { user: { id: string } };
    await owner.patch(`/comments/${b}`, { status: "resolved" });
    await owner.patch(`/comments/${c}`, { status: "in_progress", assigneeId: me.user.id });
    await owner.close();

    await signIn(page, state.people.owner, state.password);
    await page.goto(`/p/${project.id}/comments`);
    await expect(rows(page)).toHaveCount(2);
    await expect(await statusSegment(page, /^Open, 1 comments/)).toBeVisible();
    await expect(await statusSegment(page, /^Resolved, 1 comments/)).toBeVisible();
    await expect(await statusSegment(page, /^All, 3 comments/)).toBeVisible();

    await (await statusSegment(page, /^Resolved/)).click();
    await expect(page).toHaveURL(/status=resolved/);
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText("Beta footer colour");
    await (await statusSegment(page, /^All/)).click();
    await expect(rows(page)).toHaveCount(3);

    // Page: a path matches every query of that page, on any host.
    await withFilters(page, async (f) => {
      await f.getByRole("textbox", { name: "Page" }).fill("/pricing");
      await f.getByRole("textbox", { name: "Page" }).press("Enter");
    });
    await expect(page).toHaveURL(/page=%2Fpricing/);
    await expect(rows(page)).toHaveCount(2);

    // Combined with assignee = Me.
    await withFilters(page, async (f) => {
      await f.getByRole("button", { name: /^Assignee:/ }).click();
      await page
        .getByRole("dialog", { name: "Assignee" })
        .getByRole("option", { name: "Me" })
        .click();
    });
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText("Gamma pricing table");
    await expect(page.getByRole("list", { name: "Active filters" })).toContainText("Assignee: Me");

    // A chip removes one filter; with one chip left its × clears it (no "Clear filters" next to
    // a single chip, restyle subtraction list); with several, Clear filters removes them all.
    await page.getByRole("button", { name: "Remove filter Assignee: Me" }).click();
    await expect(rows(page)).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Clear filters" })).toHaveCount(0);
    await page.getByRole("button", { name: /^Remove filter Page/ }).click();
    await expect(rows(page)).toHaveCount(3);
    await withFilters(page, async (f) => {
      await f.getByRole("textbox", { name: "Page" }).fill("/pricing");
      await f.getByRole("textbox", { name: "Page" }).press("Enter");
    });
    await page.getByRole("searchbox", { name: "Search comments" }).fill("Gamma");
    await expect(rows(page)).toHaveCount(1);
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(rows(page)).toHaveCount(3);

    // Text search (debounced) and author.
    await page.getByRole("searchbox", { name: "Search comments" }).fill("footer");
    await expect(rows(page)).toHaveCount(1);
    await expect(page).toHaveURL(/q=footer/);
    await page.getByRole("searchbox", { name: "Search comments" }).fill("");
    await expect(rows(page)).toHaveCount(3);
    await withFilters(page, async (f) => {
      await f.getByRole("button", { name: /^Author:/ }).click();
      await page
        .getByRole("dialog", { name: "Author" })
        .getByRole("option", { name: "Me" })
        .click();
    });
    await expect(rows(page)).toHaveCount(3);

    // Nothing matches: the filtered empty state.
    await page.getByRole("searchbox", { name: "Search comments" }).fill("zzzz-nothing");
    await expect(page.getByText("No comments match these filters.")).toBeVisible();
    await page.getByRole("main").getByRole("button", { name: "Clear filters" }).last().click();
    await expect(rows(page)).toHaveCount(3);
    expect(a).toBeTruthy();
    expect(errors).toEqual([]);
  });

  test("paging through 300+ comments shows each exactly once", async ({ page, state }) => {
    test.slow();
    await signIn(page, state.people.owner, state.password);
    await page.goto(`/p/${state.projects.shop.id}/comments?status=open,in_progress,resolved`);
    const counts = (await (
      await page.request.get(`/api/v1/projects/${state.projects.shop.id}/comments/counts`)
    ).json()) as { open: number; inProgress: number; resolved: number };
    const total = counts.open + counts.inProgress + counts.resolved;
    expect(total).toBeGreaterThanOrEqual(300);
    await expect(rows(page)).toHaveCount(50);
    for (let shown = 50; shown < total; shown = Math.min(shown + 50, total)) {
      await page.getByRole("button", { name: "Load more" }).click();
      await expect(rows(page)).toHaveCount(Math.min(shown + 50, total));
    }
    await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);
    await expect(page.getByText(`Showing ${total.toLocaleString("en-US")}`)).toBeVisible();
    const ids = await rows(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-id")));
    expect(new Set(ids).size).toBe(total);
  });

  test("a moderator works a thread: status, assign, follow, reply with a mention, edit, delete", async ({
    page,
    state,
  }) => {
    const errors = collectErrors(page);
    const project = await freshProject(page, state);
    const mod = await freshMember(page, state, project.id, "moderator", "Mona Moderator");
    const rep = await freshMember(page, state, project.id, "reporter", "Ruth Reporter");
    const [id] = await seedComments(page, state, project.id, rep.page, [
      { body: "The hero image is blurry", path: "/plain", title: "Plain page" },
    ]);
    await rep.page.context().close();

    const p = mod.page;
    await p.goto(`/p/${project.id}/comments`);
    await rows(p).first().getByRole("link").click();
    await expect(p).toHaveURL(new RegExp(`/comments/${id}`));
    const t = thread(p);
    await expect(t.getByText("The hero image is blurry")).toBeVisible();

    // Status through the menu, then Resolve / Reopen.
    await t.getByRole("button", { name: /^Status: Open/ }).click();
    await p
      .getByRole("menu", { name: "Status" })
      .getByRole("menuitemradio", { name: "In progress" })
      .click();
    await expect(t.getByRole("button", { name: /^Status: In progress/ })).toBeVisible();

    // Assign to oneself.
    await t.getByRole("button", { name: "Assign" }).click();
    const picker = p.getByRole("dialog", { name: "Assign to" });
    await picker.getByRole("combobox", { name: "Assign to" }).fill("Mona");
    await picker.getByRole("option", { name: /Mona Moderator/ }).click();
    await expect(
      t.getByRole("button", { name: "Assigned to Mona Moderator, change" }),
    ).toBeVisible();

    // Follow toggles in the More menu (it is followed after assigning; restyle §8.1).
    const more = t.getByRole("button", { name: "More actions" });
    const follow = p.getByRole("menu", { name: "More actions" }).getByRole("menuitemcheckbox", {
      name: "Follow thread",
    });
    await more.click();
    await expect(follow).toHaveAttribute("aria-checked", "true");
    await follow.click();
    await more.click();
    await expect(follow).toHaveAttribute("aria-checked", "false");
    await p.keyboard.press("Escape");

    // Reply with a mention from the autocomplete.
    const field = t.getByRole("combobox", { name: "Reply" });
    await field.fill("Thanks @Ru");
    const mentionList = p.getByRole("listbox", { name: "People to mention" });
    await expect(mentionList).toBeVisible();
    // The field names the real listbox and the active option (review S1).
    const listboxId = await mentionList.getAttribute("id");
    expect(listboxId).toBeTruthy();
    await expect(field).toHaveAttribute("aria-controls", listboxId as string);
    const ruth = p.getByRole("option", { name: /Ruth Reporter/ });
    await expect(ruth).toHaveAttribute("aria-selected", "true");
    await expect(field).toHaveAttribute(
      "aria-activedescendant",
      (await ruth.getAttribute("id")) as string,
    );
    await field.press("ArrowDown");
    const active = p.locator("[cmdk-item][aria-selected=true]");
    await expect(field).toHaveAttribute(
      "aria-activedescendant",
      (await active.getAttribute("id")) as string,
    );
    await ruth.click();
    await field.pressSequentially("will fix");
    await field.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
    const replies = t.getByRole("list", { name: "Replies" });
    await expect(replies.getByText("@Ruth Reporter")).toBeVisible();
    await expect(replies).toContainText("Thanks @Ruth Reporter will fix");

    // Edit the reply.
    await replies.getByRole("button", { name: "Reply actions" }).click();
    await p
      .getByRole("menu", { name: "Reply actions" })
      .getByRole("menuitem", { name: "Edit" })
      .click();
    const edit = t.getByRole("combobox", { name: "Edit reply" });
    await expect(edit).toBeFocused();
    await edit.pressSequentially(" today");
    await t.getByRole("button", { name: "Save" }).click();
    await expect(replies).toContainText("will fix today");
    await expect(replies.getByText("(edited)")).toBeVisible();

    // The list row shows the assignee (behind the sheet or screen below 1024 px).
    await backToList(p);
    await expect(rows(p).first()).toContainText("Mona Moderator");
    await rows(p).first().getByRole("link").click();

    // Resolve, then delete the thread.
    await t.getByRole("button", { name: "Resolve" }).click();
    await expect(t.getByRole("button", { name: /^Status: Resolved/ })).toBeVisible();
    await t.getByRole("button", { name: "More actions" }).click();
    await p
      .getByRole("menu", { name: "More actions" })
      .getByRole("menuitem", { name: "Delete" })
      .click();
    const confirm = p.getByRole("alertdialog", { name: /^Delete this comment and its reply/ });
    await confirm.getByRole("button", { name: "Delete comment" }).click();
    await expect(p.getByText("Comment deleted")).toBeVisible();
    await expect(p.getByText(/^No open or in-progress comments\./)).toBeVisible();
    await expect(p).toHaveURL(new RegExp(`/p/${project.id}/comments(\\?.*)?$`));
    expect(errors).toEqual([]);
  });

  test("keyboard only: More actions → Edit puts focus in the editor; typed keys land there (review B1) @cross", async ({
    page,
    state,
  }, info) => {
    test.skip(info.project.name.startsWith("chromium-"), "desktop list keys; phones have none");
    const project = await freshProject(page, state);
    const ids = await seedComments(page, state, project.id, state.people.owner, [
      { body: "Older thread" },
      { body: "Edit me" },
    ]);
    await signIn(page, state.people.owner, state.password);
    await page.goto(`/p/${project.id}/comments/${ids[1]}`);
    const t = thread(page);
    await expect(t.getByText("Edit me")).toBeVisible();
    const url = page.url();
    const more = t.getByRole("button", { name: "More actions" });
    await more.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", { name: "More actions" });
    await expect(menu).toBeVisible();
    const editItem = menu.getByRole("menuitem", { name: "Edit" });
    await editItem.focus();
    await expect(editItem).toBeFocused();
    await page.keyboard.press("Enter");
    // The menu goes at once, without waiting for an exit animation that a busy machine may not
    // draw for seconds (CI run 44741916968); meanwhile it held focus and hid the editor.
    await expect(menu).toHaveCount(0);
    const edit = t.getByRole("combobox", { name: "Edit comment" });
    await expect(edit).toBeFocused();
    // Radix returns focus to its trigger a little after closing: still in the editor after that.
    await page.waitForTimeout(300);
    await expect(edit).toBeFocused();
    // "j" and "k" are list shortcuts: here they must be text.
    await page.keyboard.type(" jk fix");
    await expect(edit).toHaveValue("Edit me jk fix");
    expect(page.url()).toBe(url);
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
    await expect(t.getByText("Edit me jk fix")).toBeVisible();
    expect(page.url()).toBe(url);
  });

  test("keyboard only: a typed name + Enter chooses that person, not Unassign or Anyone (review B2)", async ({
    page,
    state,
  }, info) => {
    test.skip(info.project.name !== "chromium", "keyboard at desktop width");
    const project = await freshProject(page, state);
    const mo = await freshMember(page, state, project.id, "moderator", "Moira Assigned");
    const rita = await freshMember(page, state, project.id, "moderator", "Rita Typed");
    const [id] = await seedComments(page, state, project.id, rita.page, [
      { body: "Pick by typing" },
    ]);
    await rita.page.context().close();
    const owner = await apiAs(page, state, state.people.owner);
    await owner.patch(`/comments/${id}`, { assigneeId: mo.id });
    await owner.close();
    await mo.page.context().close();

    await signIn(page, state.people.owner, state.password);
    await page.goto(`/p/${project.id}/comments/${id}`);
    const t = thread(page);
    const assigned = t.getByRole("button", { name: "Assigned to Moira Assigned, change" });
    await expect(assigned).toBeVisible();
    await assigned.focus();
    await page.keyboard.press("Enter");
    const picker = page.getByRole("dialog", { name: "Assign to" });
    const search = picker.getByRole("combobox", { name: "Assign to" });
    await expect(search).toBeFocused();
    await page.keyboard.type("Rita");
    await expect(picker.getByRole("option", { name: /Rita Typed/ })).toBeVisible();
    await expect(picker.getByRole("option", { name: "Unassign" })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(t.getByRole("button", { name: "Assigned to Rita Typed, change" })).toBeVisible();
    await expect(picker).toHaveCount(0);

    // The Author filter: "Anyone" and "Me" are on top; the typed person is chosen.
    const author = page.getByRole("button", { name: /^Author/ });
    await author.focus();
    await page.keyboard.press("Enter");
    const filter = page.getByRole("dialog", { name: "Author" });
    await expect(filter.getByRole("combobox", { name: "Author" })).toBeFocused();
    await page.keyboard.type("Rita");
    await expect(filter.getByRole("option", { name: /Rita Typed/ })).toBeVisible();
    await expect(filter.getByRole("option", { name: "Anyone" })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: "Author: Rita Typed", exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL(/author=user%3A/);
    // Choosing closes the picker (its exit animation runs before the trigger can reopen it).
    await expect(filter).toHaveCount(0);

    // No match: Enter does nothing and the picker stays open.
    await page.getByRole("button", { name: /^Author/ }).focus();
    await page.keyboard.press("Enter");
    // Choosing closed it and cleared the query.
    await expect(filter.getByRole("combobox", { name: "Author" })).toBeFocused();
    await expect(filter.getByRole("combobox", { name: "Author" })).toHaveValue("");
    await page.keyboard.type("zzzz-nobody");
    await expect(filter.getByText("No one matches.")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(filter).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Author: Rita Typed", exact: true }),
    ).toBeVisible();
    // Without a query the current choice is highlighted and the keys still reach the fixed
    // choices: Home is Anyone, ↓ from there is Me.
    await page.keyboard.press("Escape");
    await expect(filter).toHaveCount(0);
    await page.getByRole("button", { name: /^Author/ }).focus();
    await page.keyboard.press("Enter");
    await expect(filter.getByRole("combobox", { name: "Author" })).toBeFocused();
    await expect(filter.getByRole("option", { name: /Rita Typed/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.keyboard.press("Home");
    await expect(filter.getByRole("option", { name: "Anyone" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.keyboard.press("ArrowDown");
    await expect(filter.getByRole("option", { name: "Me" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Author: Me", exact: true })).toBeVisible();
  });

  test("status, assignee and follow roll back on a forced 500; a reply keeps its text", async ({
    page,
    state,
  }) => {
    const project = await freshProject(page, state);
    const [id] = await seedComments(page, state, project.id, state.people.owner, [
      { body: "Rollback target" },
    ]);
    await signIn(page, state.people.owner, state.password);
    await page.goto(`/p/${project.id}/comments/${id}`);
    const t = thread(page);
    await expect(t.getByText("Rollback target")).toBeVisible();
    await page.route(`**/api/v1/comments/${id}`, (r) =>
      r.request().method() === "PATCH"
        ? r.fulfill({ status: 500, body: '{"error":{"code":"internal","message":"x"}}' })
        : r.fallback(),
    );
    await page.route(`**/api/v1/comments/${id}/follow`, (r) =>
      r.fulfill({ status: 500, body: '{"error":{"code":"internal","message":"x"}}' }),
    );
    await page.route(`**/api/v1/comments/${id}/replies`, (r) =>
      r.fulfill({ status: 500, body: '{"error":{"code":"internal","message":"x"}}' }),
    );
    await t.getByRole("button", { name: "Resolve" }).click();
    await expect(t.getByText("Couldn’t reach Overmark. Try again.")).toBeVisible();
    await expect(t.getByRole("button", { name: /^Status: Open/ })).toBeVisible();

    const more = t.getByRole("button", { name: "More actions" });
    const follow = page
      .getByRole("menu", { name: "More actions" })
      .getByRole("menuitemcheckbox", { name: "Follow thread" });
    await more.click();
    const before = await follow.getAttribute("aria-checked");
    await follow.click();
    await expect(t.getByText("Couldn’t reach Overmark. Try again.")).toBeVisible();
    await more.click();
    await expect(follow).toHaveAttribute("aria-checked", before ?? "true");
    await page.keyboard.press("Escape");

    await t.getByRole("combobox", { name: "Reply" }).fill("Will not send");
    await t.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(t.getByText(/Not sent · /)).toBeVisible();
    await expect(t.getByRole("list", { name: "Replies" })).toContainText("Will not send");
    await page.unrouteAll();
    await t.getByRole("button", { name: "Retry" }).click();
    await expect(t.getByText(/Not sent · /)).toHaveCount(0);
    await expect(t.getByRole("list", { name: "Replies" })).toContainText("Will not send");
  });

  test("j/k move through the list; opening marks read and clears the dot", async ({
    page,
    state,
  }, info) => {
    test.skip(info.project.name !== "chromium", "keyboard walk at desktop width");
    const project = await freshProject(page, state);
    const rep = await freshMember(page, state, project.id, "reporter", "Rita Rows");
    const ids = await seedComments(page, state, project.id, rep.page, [
      { body: "First by Rita" },
      { body: "Second by Rita" },
    ]);
    await rep.page.context().close();
    await signIn(page, state.people.owner, state.password);
    await page.goto(`/p/${project.id}/comments`);
    const unreadRow = (id: string) => page.locator(`li[data-id="${id}"] .unread-dot`);
    await expect(unreadRow(ids[1] as string)).toHaveCount(1);
    await page.locator("main").click({ position: { x: 5, y: 5 } });
    const rowLink = (id: string) => page.locator(`li[data-id="${id}"] [data-row]`);
    await page.keyboard.press("j");
    await expect(page).toHaveURL(new RegExp(`/comments/${ids[1]}`));
    await expect(unreadRow(ids[1] as string)).toHaveCount(0);
    // The row keeps focus after the route change (review H2), so ↓/↑ go on from there.
    await expect(rowLink(ids[1] as string)).toBeFocused();
    await page.waitForTimeout(50);
    await expect(rowLink(ids[1] as string)).toBeFocused();
    await page.keyboard.press("j");
    await expect(page).toHaveURL(new RegExp(`/comments/${ids[0]}`));
    await expect(rowLink(ids[0] as string)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(page).toHaveURL(new RegExp(`/comments/${ids[1]}`));
    await expect(rowLink(ids[1] as string)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page).toHaveURL(new RegExp(`/comments/${ids[0]}`));
    await page.keyboard.press("k");
    await expect(page).toHaveURL(new RegExp(`/comments/${ids[1]}`));
    // "/" straight after a move: the search box keeps focus and every typed letter arrives.
    await page.keyboard.press("/");
    const search = page.getByRole("searchbox", { name: "Search comments" });
    await expect(search).toBeFocused();
    await page.keyboard.type("Rita");
    await expect(search).toHaveValue("Rita");
    await expect(search).toBeFocused();
    await expect(page).toHaveURL(/q=Rita/);
    await expect(search).toBeFocused();
    // Enter on a row moves focus into the thread pane.
    await search.fill("");
    await expect(page).not.toHaveURL(/q=/);
    await rowLink(ids[0] as string).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/comments/${ids[0]}`));
    await expect(page.getByRole("region", { name: "Thread" })).toBeFocused();
    // Moving to another screen still focuses its heading (§9.12).
    await page.getByRole("link", { name: "Inbox", exact: false }).first().click();
    await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeFocused();
  });

  test("tablet 900–1023 px: the non-modal thread sheet takes focus (C13, review H2)", async ({
    page,
    state,
  }, info) => {
    test.skip(info.project.name !== "chromium", "one viewport set by hand");
    await page.setViewportSize({ width: 960, height: 900 });
    await signIn(page, state.people.mod, state.password);
    await page.goto(`/p/${state.projects.shop.id}/comments`);
    const first = rows(page).first().locator("[data-row]");
    await first.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "Thread" });
    await expect(sheet).toBeVisible();
    await expect(sheet).toBeFocused();
    await page.waitForTimeout(100);
    await expect(sheet).toBeFocused();
  });

  test("a thread whose request fails shows the error with Try again, also from the list cache (M1)", async ({
    page,
    state,
  }) => {
    await signIn(page, state.people.mod, state.password);
    await page.goto(`/p/${state.projects.shop.id}/comments`);
    await expect(rows(page).first()).toBeVisible();
    let fail = true;
    await page.route("**/api/v1/comments/*", async (r) => {
      if (r.request().method() === "GET" && fail) {
        await r.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "internal", message: "x" } }),
        });
      } else await r.fallback();
    });
    // The row's comment is in the list cache: the body shows, the replies part is the error.
    await rows(page).first().locator("[data-row]").click();
    const t = thread(page);
    await expect(t.getByText("Couldn’t load this.", { exact: false })).toBeVisible({
      timeout: 15_000,
    });
    await expect(t.getByText("Loading replies")).toHaveCount(0);
    await expect(t.getByRole("combobox", { name: "Reply" })).toHaveCount(0);
    fail = false;
    await t.getByRole("button", { name: "Try again" }).click();
    await expect(t.getByText("Couldn’t load this.", { exact: false })).toHaveCount(0);
    await expect(t.getByRole("combobox", { name: "Reply" })).toBeVisible();
    await page.unrouteAll();

    // 403 is about access, not the connection (review N8): no "Check your connection", no Try
    // again, no reply box. (500 above keeps the generic line.)
    await page.route("**/api/v1/comments/*", async (r) => {
      if (r.request().method() === "GET") {
        await r.fulfill({
          status: 403,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "forbidden", message: "x" } }),
        });
      } else await r.fallback();
    });
    await backToList(page);
    await rows(page).nth(1).locator("[data-row]").click();
    await expect(
      t.getByText("You don’t have access to this thread.", { exact: false }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(t.getByText("Check your connection", { exact: false })).toHaveCount(0);
    await expect(t.getByRole("button", { name: "Try again" })).toHaveCount(0);
    await expect(t.getByRole("combobox", { name: "Reply" })).toHaveCount(0);
    await page.unrouteAll();
  });

  test("an author filter names the chosen person outside the first 20, after a reload too (M3)", async ({
    page,
    state,
  }, info) => {
    test.skip(info.project.name !== "chromium", "one width is enough");
    // Twenty-one people named "A…" sort before the one we pick, so she is never in the first 20.
    const project = await freshProject(page, state);
    const owner = await apiAs(page, state, state.people.owner);
    for (let i = 0; i < 21; i++) {
      const { link } = (await owner.post(`/projects/${project.id}/invites`, {
        type: "link",
        role: "reporter",
      })) as { link: string };
      const r = await page.request.post("/api/v1/invites/guest", {
        data: { token: link.split("#")[1], name: `Aaron ${String(i).padStart(2, "0")}` },
        headers: { origin: state.instance },
      });
      expect(r.ok()).toBe(true);
    }
    await owner.close();
    const zed = await freshMember(page, state, project.id, "reporter", "Zed Picked");
    await seedComments(page, state, project.id, zed.page, [{ body: "Zed's comment" }]);
    await zed.page.context().close();
    await signIn(page, state.people.owner, state.password);
    await page.goto(`/p/${project.id}/comments`);
    await page.getByRole("button", { name: /^Author:/ }).click();
    await page.getByRole("combobox", { name: "Author" }).fill("Zed");
    await page.getByRole("option", { name: /Zed Picked/ }).click();
    await expect(
      page.getByRole("button", { name: "Author: Zed Picked", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Author: Zed Picked", { exact: true })).toBeVisible();
    await expect(page.getByText("Someone")).toHaveCount(0);
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Author: Zed Picked", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Someone")).toHaveCount(0);
  });

  test("bad search params reset to defaults, never reach the API, and leave the address bar (M5) @responsive", async ({
    page,
    state,
  }) => {
    await signIn(page, state.people.mod, state.password);
    const sent: string[] = [];
    page.on("request", (r) => {
      if (/\/api\/v1\/(projects\/[^/]+\/comments|inbox)\?/.test(r.url())) sent.push(r.url());
    });
    const shop = state.projects.shop.id;
    for (const [path, want] of [
      [`/p/${shop}/comments?status=bogus`, `/p/${shop}/comments`],
      [`/p/${shop}/comments?assignee=%3Cscript%3E&foo=bar`, `/p/${shop}/comments`],
      [`/p/${shop}/comments?author=nobody&status=resolved`, `/p/${shop}/comments?status=resolved`],
      [`/p/${shop}/comments?page=javascript:alert(1)`, `/p/${shop}/comments`],
      [`/inbox?list=bogus&unread=7`, "/inbox"],
      [`/inbox?list=mentions&x=1`, "/inbox?list=mentions"],
    ] as const) {
      await page.goto(path);
      await expect(page).toHaveURL((u) => `${u.pathname}${u.search}` === want);
      await expect(page.getByText("Couldn’t load this.", { exact: false })).toHaveCount(0);
    }
    await page.waitForLoadState("networkidle");
    for (const url of sent) {
      expect(url).not.toMatch(/bogus|script|nobody|javascript|foo=|x=1|unread=7/);
    }
  });

  test("with a long thread open the page itself never scrolls (H3)", async ({
    page,
    state,
  }, info) => {
    test.skip(info.project.name !== "chromium", "desktop split view");
    await signIn(page, state.people.mod, state.password);
    const height = () =>
      page.evaluate(() => [document.documentElement.scrollHeight, window.innerHeight]);
    await page.goto(`/p/${state.projects.shop.id}/comments/${state.comments.long}`);
    await expect(thread(page).getByRole("list", { name: "Replies" })).toBeVisible();
    await expect(page.locator("[aria-busy='true']")).toHaveCount(0);
    let [scroll, inner] = await height();
    expect(scroll).toBe(inner);
    await page.keyboard.press("End");
    await page.mouse.move(100, 400);
    await page.mouse.wheel(0, 3000);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.goto(`/inbox/${state.comments.long}`);
    await expect(thread(page).getByRole("list", { name: "Replies" })).toBeVisible();
    [scroll, inner] = await height();
    expect(scroll).toBe(inner);
  });

  test("Open on site opens the widget at the pin; a reporter sees no edit on others' threads", async ({
    page,
    state,
    context,
  }, info) => {
    test.skip(info.project.name !== "chromium", "one width is enough for the cross-origin hop");
    await signIn(page, state.people.mod, state.password);
    // The moderator signs in to the widget on the host first (its own session there).
    const site = await context.newPage();
    await site.goto(`${state.host}/plain`);
    await site.evaluate(() =>
      (window as unknown as { Overmark: { open(): void } }).Overmark.open(),
    );
    const w = site.locator("[data-overmark] .root");
    const [popup] = await Promise.all([
      site.waitForEvent("popup"),
      w.getByRole("button", { name: "Sign in with Overmark" }).click(),
    ]);
    // The hand-off page closes itself 50 ms after Continue: listen before the click.
    const closed = popup.waitForEvent("close");
    await popup.getByRole("button", { name: "Continue" }).click();
    await closed;
    // The popup only hands over a code; this page then redeems it and stores the token. Closed
    // before that, nothing is stored and the next page opens signed out (CI run 44741916968).
    await expect(w.getByRole("button", { name: "Comment on this page" })).toBeVisible();
    await site.close();

    const id = state.comments.headline as string;
    await page.goto(`/p/${state.projects.shop.id}/comments/${id}`);
    const [opened] = await Promise.all([
      context.waitForEvent("page"),
      thread(page).getByRole("button", { name: "Open on site" }).first().click(),
    ]);
    await opened.waitForLoadState();
    await expect(opened).toHaveURL(new RegExp(`${state.host}/plain$`));
    const ow = opened.locator("[data-overmark] .root");
    await expect(ow.locator(".thread")).toContainText("The headline wraps awkwardly");
    await expect(ow.locator(`.pin[data-pin="${id}"]`)).toHaveAttribute("aria-expanded", "true");
    await opened.close();

    // Read-only: the API says `canManage: false` for a reporter on someone else's thread, so
    // there is no status menu, no Edit and no reply menu. (A moderator may edit others' comments
    // by the plan's role table; the API answers `canManage: true` for them.)
    await page.context().clearCookies();
    await signIn(page, state.people.reporter, state.password);
    await page.goto(`/p/${state.projects.shop.id}/comments/${state.comments.bean}`);
    const t = thread(page);
    await expect(t.getByText("Is the Sidama available")).toBeVisible();
    await expect(t.getByRole("button", { name: /^Status:/ })).toHaveCount(0);
    await t.getByRole("button", { name: "More actions" }).click();
    await expect(page.getByRole("menu", { name: "More actions" })).toBeVisible();
    await expect(
      page.getByRole("menu", { name: "More actions" }).getByRole("menuitem", { name: "Edit" }),
    ).toHaveCount(0);
    await expect(t.getByRole("button", { name: "Reply actions" })).toHaveCount(0);
  });
});
