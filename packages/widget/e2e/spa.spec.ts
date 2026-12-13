import {
  commentButton,
  composer,
  composerField,
  expect,
  expectPinAt,
  joinAsGuest,
  pins,
  test,
  widget,
} from "./fixtures";

// Single-page apps (widget design §2.4, §11.3 `spa`).

test("route changes swap pins; another query is another page; the draft is kept", async ({
  page,
  state,
}) => {
  await joinAsGuest(page, state, "/spa/a", "Router");
  await expect(pins(page)).toHaveCount(1);
  const late = async () => {
    const b = await page.locator("#late").boundingBox();
    if (!b) throw new Error("no #late");
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  await expectPinAt(page, pins(page).first(), await late());
  await page.getByRole("link", { name: "/spa/b", exact: true }).click();
  await expect(page.locator("#late")).toHaveText("Loaded late: B");
  await expect(pins(page)).toHaveCount(1);
  await widget(page)
    .getByRole("button", { name: /^Comments on this page/ })
    .click();
  await expect(widget(page).locator(".panel")).toContainText("Page B");
  await expect(widget(page).locator(".panel")).not.toContainText("Page A");
  await widget(page).getByRole("button", { name: "Close panel" }).click();

  // ?id=5 is another page than /spa/b (and than ?id=6): no pins of B, its thread is listed as
  // another version.
  await page.getByRole("link", { name: "/spa/b?id=5", exact: true }).click();
  await expect(pins(page)).toHaveCount(0);
  await page.waitForTimeout(400);

  // A draft written on ?id=5 is kept when the route changes and back.
  await commentButton(page).click();
  await widget(page).getByRole("button", { name: "Whole page" }).click();
  await composerField(page).fill("Draft on id=5");
  await page.getByRole("link", { name: "/spa/b?id=6", exact: true }).click();
  await expect(composer(page)).toHaveCount(0);
  await page.getByRole("link", { name: "/spa/b?id=5", exact: true }).click();
  // A page change is noticed 150 ms later and cancels pick mode (§2.4): let it settle.
  await page.waitForTimeout(400);
  await commentButton(page).click();
  await widget(page).getByRole("button", { name: "Whole page" }).click();
  await expect(composerField(page)).toHaveValue("Draft on id=5");
});

test("hash routes are pages too", async ({ page, state }) => {
  await joinAsGuest(page, state, "/spa-hash#/a", "Hasher");
  await expect(commentButton(page)).toBeVisible();
  await commentButton(page).click();
  await widget(page).getByRole("button", { name: "Whole page" }).click();
  await composerField(page).fill("On #/a");
  await composer(page).getByRole("button", { name: "Comment", exact: true }).click();
  await widget(page)
    .getByRole("button", { name: /^Comments on this page/ })
    .click();
  await expect(widget(page).locator(".panel")).toContainText("On #/a");
  await page.getByRole("link", { name: "#/b", exact: true }).click();
  await expect(widget(page).locator(".panel")).not.toContainText("On #/a");
  await page.getByRole("link", { name: "#/a", exact: true }).click();
  await expect(widget(page).locator(".panel")).toContainText("On #/a");
});
