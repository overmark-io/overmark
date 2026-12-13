import { randomBytes } from "node:crypto";
import { commentOn, expect, fresh, joinAsGuest, rest, test, widget } from "./fixtures";

// Guest email from the widget (notifications design §4.3, §10.3 Part C): the guest-only
// "Email me about replies" item opens the server page in a popup through a one-time code; the
// captured confirmation mail's link confirms; a staff reply then reaches the guest's address.
// Mail is the harness's capture folder, never sent.

interface Mail {
  subject: string;
  text: string;
  links: string[];
  at: number;
}

/** The newest captured message to `to` newer than `after` (ms). */
async function mailTo(host: string, to: string, after: number): Promise<Mail> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const res = await fetch(`${host}/__demo/mail?to=${encodeURIComponent(to)}`);
    if (res.ok) {
      const mail = (await res.json()) as Mail;
      if (mail.at > after) return mail;
    }
    if (Date.now() > deadline) throw new Error(`no email to ${to}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

const link = (mail: Mail, part: string) => {
  const found = mail.links.find((l) => l.includes(part));
  if (!found) throw new Error(`no ${part} link in "${mail.subject}"`);
  return found;
};

test("a guest adds an address from the menu and gets a staff reply by email @cross", async ({
  page,
  state,
}) => {
  const path = fresh();
  const name = `Mailme ${path.slice(-6)}`;
  const email = `guest-${randomBytes(4).toString("hex")}@demo.test`;
  await joinAsGuest(page, state, path, name);
  const posted = page.waitForResponse(
    (r) => /\/comments$/.test(r.url()) && r.request().method() === "POST",
  );
  await commentOn(page, page.locator("#headline"), "Tell me when you reply");
  const { comment } = (await (await posted).json()) as { comment: { id: string } };

  // The item is in the ⋯ menu for guests; choosing it closes the menu and opens the popup.
  await widget(page).getByRole("button", { name: "Account and more" }).click();
  const item = widget(page).getByRole("menuitem", { name: "Email me about replies" });
  const [popup] = await Promise.all([page.waitForEvent("popup"), item.click()]);
  await expect(widget(page).getByRole("menu")).toHaveCount(0);
  await popup.waitForURL(/\/guest\/email\?code=omx_/);
  await expect(popup.getByText(name)).toBeVisible();

  const before = Date.now();
  await popup.getByLabel("Email").fill(email);
  await popup.getByRole("button", { name: "Send confirmation link" }).click();
  await expect(popup.getByRole("heading", { name: "Check your inbox" })).toBeVisible();

  // The confirmation link: GET shows a button, the POST confirms.
  const confirm = link(await mailTo(state.host, email, before), "/guest/email/confirm");
  await popup.goto(confirm);
  await popup.getByRole("button", { name: "Confirm email" }).click();
  await expect(popup.getByText("You'll get updates at")).toBeVisible();
  await popup.close();

  // A moderator replies on the guest's thread; the digest (window 2 s in the harness) arrives.
  const replied = Date.now();
  const mod = await rest(state, state.people.mod);
  await mod("POST", `/comments/${comment.id}/replies`, { body: "Fixed, thanks" });
  const mail = await mailTo(state.host, email, replied);
  expect(mail.text).toContain("Fixed, thanks");
  expect(mail.links.some((l) => l.includes("/unsubscribe"))).toBe(true);
});
