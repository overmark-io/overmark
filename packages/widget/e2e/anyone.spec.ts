import { commentButton, composer, composerField, expect, pins, test, widget } from "./fixtures";

// Anyone can comment (widget design §4.4, §11.3 `anyone`): the name is asked in the first
// composer; with own-comments-only visibility a second visitor sees nothing of the first.

test("name in the first composer; a second visitor sees no pin of the first", async ({
  browser,
}) => {
  const path = `/open?run=${Date.now()}`;
  const a = await browser.newContext();
  const first = await a.newPage();
  await first.goto(path);
  await first.evaluate(() => (window as unknown as { Overmark: { open(): void } }).Overmark.open());
  await expect(commentButton(first)).toBeVisible();
  // Public visitors have Comment only.
  await expect(widget(first).getByRole("button", { name: /^Inbox/ })).toHaveCount(0);
  await commentButton(first).click();
  const box = await first.locator("#headline").boundingBox();
  if (!box) throw new Error("no headline");
  await first.mouse.click(box.x + 20, box.y + 20);
  const name = composer(first).getByLabel("Your name");
  await expect(name).toBeFocused();
  await expect(composer(first)).toContainText("Only you and this site’s team see your comments.");
  await composerField(first).fill("Visitor one");
  await composer(first).getByRole("button", { name: "Comment", exact: true }).click();
  await expect(composer(first).getByRole("alert")).toContainText("Enter your name");
  await name.fill("Visitor One");
  await composer(first).getByRole("button", { name: "Comment", exact: true }).click();
  await expect(composer(first)).toHaveCount(0);
  await expect(pins(first)).toHaveCount(1);
  // Now a guest with an inbox.
  await expect(widget(first).getByRole("button", { name: /^Inbox/ })).toBeVisible();

  const b = await browser.newContext();
  const second = await b.newPage();
  await second.goto(path);
  await second.evaluate(() =>
    (window as unknown as { Overmark: { open(): void } }).Overmark.open(),
  );
  await expect(commentButton(second)).toBeVisible();
  await commentButton(second).click();
  const h2 = await second.locator("h2").first().boundingBox();
  if (!h2) throw new Error("no h2");
  await second.mouse.click(h2.x + 20, h2.y + 10);
  await composer(second).getByLabel("Your name").fill("Visitor Two");
  await composerField(second).fill("Visitor two");
  await composer(second).getByRole("button", { name: "Comment", exact: true }).click();
  await expect(composer(second)).toHaveCount(0);
  await expect(pins(second)).toHaveCount(1);
  await second.reload();
  await expect(pins(second)).toHaveCount(1);
  await expect(widget(second).locator(".pin")).not.toContainText("2");
  await widget(second)
    .getByRole("button", { name: /^Comments on this page/ })
    .click();
  await expect(widget(second).locator(".panel")).not.toContainText("Visitor one");
  await a.close();
  await b.close();
});
