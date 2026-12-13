import { randomBytes } from "node:crypto";
import { test as base, expect, type Locator, type Page } from "@playwright/test";

// Shared helpers for the widget's browser tests (widget design §11.3): the demo state, fresh
// pages, signing in as a guest or an account, REST calls as the owner for settings and seeds,
// and locators inside the widget's shadow root (Playwright's CSS engine pierces open shadow
// roots).

export interface DemoState {
  instance: string;
  host: string;
  foreignHost: string;
  password: string;
  people: Record<"owner" | "admin" | "padmin" | "mod" | "reporter" | "nobody", string>;
  projects: Record<"shop" | "open" | "lab", { id: string; publicKey: string }>;
  guest: { name: string; token: string };
  invites: { reporter: string; moderator: string; revoked: string };
  comments: Record<string, string>;
}

let cached: DemoState | null = null;
export async function demoState(baseURL: string): Promise<DemoState> {
  if (cached) return cached;
  const res = await fetch(`${baseURL}/__demo/state.json`);
  cached = (await res.json()) as DemoState;
  return cached;
}

/** A fresh `/p/<page>/<id>` path: a page of its own for a test that writes. */
export const fresh = (page = "plain") => `/p/${page}/${randomBytes(6).toString("hex")}`;

/** The widget's container inside its shadow root. */
export const widget = (page: Page): Locator => page.locator("[data-overmark] .root");
export const commentButton = (page: Page) =>
  widget(page).getByRole("button", { name: "Comment on this page" });
export const inboxButton = (page: Page) => widget(page).getByRole("button", { name: /^Inbox/ });
export const pageButton = (page: Page) =>
  widget(page).getByRole("button", { name: /^(This page|Comments on this page)/ });
export const pins = (page: Page) => widget(page).locator(".pin[data-pin]");
export const pin = (page: Page, n: number) =>
  widget(page).locator(".pin[data-pin]", { hasText: new RegExp(`^${n}$`) });
export const thread = (page: Page) => widget(page).locator(".thread");
export const panel = (page: Page) => widget(page).locator(".panel");
export const composer = (page: Page) => widget(page).locator(".composer");
/** The comment field: a combobox with mentions, a plain textbox for public visitors. */
export const composerField = (page: Page) => composer(page).locator("textarea");

/** Console errors and page errors of a page, collected for a final "no errors" assertion. */
export function collectErrors(page: Page, ignore: RegExp[] = []): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !ignore.some((r) => r.test(m.text()))) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

/** Joins as a name-only guest through the reporter invite link, on `path`. */
export async function joinAsGuest(page: Page, state: DemoState, path: string, name: string) {
  await page.goto(`${path}#overmark-invite=${state.invites.reporter}`);
  await widget(page).getByLabel("Your name").fill(name);
  await widget(page).getByRole("button", { name: "Start commenting" }).click();
  await expect(commentButton(page)).toBeVisible();
}

/** Signs an account in through the connect popup (§4.6), from `path` on the host origin. */
export async function signInAccount(page: Page, email: string, password: string, path = "/plain") {
  await page.goto(path);
  await page.evaluate(() => (window as unknown as { Overmark: { open(): void } }).Overmark.open());
  const button = widget(page).getByRole("button", { name: "Sign in with Overmark" });
  await expect(button).toBeVisible();
  const [popup] = await Promise.all([page.waitForEvent("popup"), button.click()]);
  await popup.waitForLoadState();
  await popup.getByLabel("Email").first().fill(email);
  await popup.getByLabel("Password").fill(password);
  await popup.getByRole("button", { name: "Sign in", exact: true }).click();
  // The hand-off page closes itself 50 ms after Continue: listen first, or a close that comes
  // before the wait is missed and the wait times out.
  const closed = popup.waitForEvent("close");
  await popup.getByRole("button", { name: "Continue" }).click();
  await closed;
  await expect(commentButton(page)).toBeVisible();
}

/** Picks the element under `target` (at its centre, or `at` in its box) and comments `text`. */
export async function commentOn(
  page: Page,
  target: Locator,
  text: string,
  at?: { x: number; y: number },
) {
  await commentButton(page).click();
  await expect(widget(page).locator(".hintbar")).toBeVisible();
  const box = await target.boundingBox();
  if (!box) throw new Error("target has no box");
  const x = box.x + (at?.x ?? box.width / 2);
  const y = box.y + (at?.y ?? box.height / 2);
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
  await expect(composerField(page)).toBeFocused();
  await composerField(page).fill(text);
  // With a screenshot the comment goes after its upload (screenshots design §7.1): wait for the
  // comment itself, so a reload or navigation that follows does not cut it off.
  const created = page.waitForResponse(
    (r) => /\/comments$/.test(r.url()) && r.request().method() === "POST",
  );
  await composer(page).getByRole("button", { name: "Comment", exact: true }).click();
  await expect(composer(page)).toHaveCount(0);
  await created;
}

/** Opens the thread of the pin numbered `n` and waits for its replies. */
export async function openPin(page: Page, n: number) {
  await pin(page, n).click();
  await expect(thread(page)).toBeVisible();
  await expect(thread(page).locator(".skeleton-replies")).toHaveCount(0);
}

/** The pin's anchor point in viewport coordinates: its bottom-left corner (§6.4). */
export async function pinPoint(_page: Page, locator: Locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  if (!box) throw new Error("pin has no box");
  // The selected pin is scaled 1.15 from its bottom-left corner; that corner does not move.
  return { x: Math.round(box.x), y: Math.round(box.y + box.height) };
}

/** Waits until the pin sits within `tolerance` px of `point` (viewport coordinates). */
export async function expectPinAt(
  page: Page,
  locator: Locator,
  point: { x: number; y: number },
  tolerance = 2,
) {
  await expect
    .poll(async () => {
      const p = await pinPoint(page, locator);
      return Math.max(Math.abs(p.x - point.x), Math.abs(p.y - point.y));
    })
    .toBeLessThanOrEqual(tolerance);
}

/** REST calls to the instance as a person (cookie session), for settings and seeds. */
export async function rest(state: DemoState, email: string) {
  const res = await fetch(`${state.instance}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: state.instance },
    body: JSON.stringify({ email, password: state.password }),
  });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return async <T = unknown>(method: string, path: string, body?: unknown): Promise<T> => {
    const r = await fetch(`${state.instance}/api/v1${path}`, {
      method,
      headers: {
        cookie,
        origin: state.instance,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${text}`);
    return (text ? JSON.parse(text) : null) as T;
  };
}

export const test = base.extend<{ state: DemoState }>({
  state: async ({ baseURL }, use) => {
    await use(await demoState(baseURL ?? "http://127.0.0.1:3200"));
  },
});

export { expect };
