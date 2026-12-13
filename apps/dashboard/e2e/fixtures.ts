import { randomBytes } from "node:crypto";
import { deflateSync } from "node:zlib";
import { test as base, expect, type Page } from "@playwright/test";
import { hostUrl, instanceUrl } from "../../../packages/widget/e2e/harness-config";

// Shared helpers for the dashboard's browser tests (dashboard design §11.3): the demo state, the
// captured mailbox, signing in through the API, and collecting console errors.

export interface DemoState {
  instance: string;
  dashboard: string;
  host: string;
  password: string;
  emailEnabled: boolean;
  people: Record<"owner" | "admin" | "padmin" | "mod" | "reporter" | "nobody" | "other", string>;
  projects: Record<"shop" | "open" | "lab", { id: string; publicKey: string }>;
  other: { orgId: string; projectId: string };
  orgs: { demo: string };
  invites: {
    reporter: string;
    moderator: string;
    revoked: string;
    emailed: string | null;
    expired: string;
  };
  comments: Record<string, string>;
  apiKey: { id: string; name: string };
  /** The recording webhook receiver and Shop's seeded endpoint (MCP and webhooks design §4.2). */
  webhooks: { base: string; shopEndpointId: string };
  /** The seeded screenshot comment on Shop's /plain, by the reporter (screenshots design §11). */
  screenshot: {
    commentId: string;
    attachmentId: string;
    width: number;
    height: number;
    highlight: { x: number; y: number; w: number; h: number };
    point: { x: number; y: number };
  };
}

let cached: DemoState | null = null;
export async function demoState(): Promise<DemoState> {
  if (cached) return cached;
  cached = (await (await fetch(`${hostUrl()}/__demo/state.json`)).json()) as DemoState;
  return cached;
}

export interface Mail {
  subject: string;
  text: string;
  links: string[];
  at: number;
}

/** Waits for a message to `to` newer than `after` (ms), from the harness's mailbox. */
export async function mailTo(to: string, after = 0, timeoutMs = 15_000): Promise<Mail> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await fetch(`${hostUrl()}/__demo/mail?to=${encodeURIComponent(to)}`);
    if (res.ok) {
      const mail = (await res.json()) as Mail;
      if (mail.at > after) return mail;
    }
    if (Date.now() > deadline) throw new Error(`no email to ${to}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

export const link = (mail: Mail, part: string) => {
  const found = mail.links.find((l) => l.includes(part));
  if (!found) throw new Error(`no ${part} link in "${mail.subject}"`);
  return found;
};

/** A unique address on the demo domain. */
export const freshEmail = (prefix = "e2e") =>
  `${prefix}-${randomBytes(4).toString("hex")}@demo.test`;

/** Signs in through the API; the cookie stays in the page's context. */
export async function signIn(page: Page, email: string, password: string) {
  const origin = instanceUrl();
  const res = await page.request.post("/api/auth/sign-in/email", {
    data: { email, password },
    headers: { origin },
  });
  if (!res.ok()) throw new Error(`sign-in ${email}: ${res.status()}`);
}

/** Console errors and page errors, for a final "no errors" assertion. Expected 4xx are ignored. */
export function collectErrors(page: Page, ignore: RegExp[] = []): string[] {
  const errors: string[] = [];
  const ignored = [
    /status of (401|404|410|403|429)/,
    // Linux WebKit logs this as an error for index.html's viewport meta; the key stays, because
    // the phone composer relies on it to move above the keyboard (dashboard design §6.5).
    /^Viewport argument key "interactive-widget" not recognized and ignored\.$/,
    ...ignore,
  ];
  page.on("console", (m) => {
    if (m.type() === "error" && !ignored.some((r) => r.test(m.text()))) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

/**
 * Records what the page copies (a stub clipboard that always accepts) and every text a
 * `role=status` region shows, from the first script on. Copy confirmations live 1.5 s; on the
 * loaded CI runner WebKit's first poll came later than that (CI run 47945246736), so tests read
 * the record with `copies(page)` instead of catching the live region in time.
 */
export async function recordCopies(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __copied: string[]; __announced: string[] };
    w.__copied = [];
    w.__announced = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (t: string) => {
          w.__copied.push(t);
        },
      },
    });
    new MutationObserver(() => {
      for (const s of document.querySelectorAll('[role="status"]')) {
        const text = s.textContent?.trim();
        if (text && w.__announced.at(-1) !== text) w.__announced.push(text);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
}

/** What `recordCopies` has seen so far: the copied texts and the status texts, in order. */
export const copies = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __copied: string[]; __announced: string[] };
    return { copied: w.__copied, announced: w.__announced };
  });

/** Opens an emailed confirmation or sign-in link and presses its button (E4). */
export async function openEmailLink(page: Page, url: string) {
  await page.goto(url);
  await page.getByRole("button").first().click();
  await page.waitForLoadState();
}

export const test = base.extend<{ state: DemoState }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixtures take an object first.
  state: async ({}, use) => {
    await use(await demoState());
  },
});

export { expect };

export interface ReceivedWebhook {
  at: number;
  path: string;
  headers: Record<string, string>;
  body: string;
}

/** Everything the demo's recording webhook receiver got so far. */
export async function receivedWebhooks(): Promise<ReceivedWebhook[]> {
  return (await (await fetch(`${hostUrl()}/__demo/webhooks.json`)).json()) as ReceivedWebhook[];
}

/** REST calls as a signed-in person, from a context of its own (setup for browser specs). */
export async function apiAs(
  page: Page,
  state: DemoState,
  email: string,
  password = state.password,
) {
  const browser = page.context().browser();
  if (!browser) throw new Error("no browser");
  const ctx = await browser.newContext({ baseURL: state.instance });
  const p = await ctx.newPage();
  await signIn(p, email, password);
  const headers = { origin: state.instance };
  const json = async (res: import("@playwright/test").APIResponse) => {
    if (!res.ok()) throw new Error(`${res.url()} → ${res.status()} ${await res.text()}`);
    return res.status() === 204 ? null : res.json();
  };
  return {
    get: (path: string) => p.request.get(`/api/v1${path}`).then(json),
    post: (path: string, data?: unknown) =>
      p.request.post(`/api/v1${path}`, { data, headers }).then(json),
    patch: (path: string, data: unknown) =>
      p.request.patch(`/api/v1${path}`, { data, headers }).then(json),
    del: (path: string) => p.request.delete(`/api/v1${path}`, { headers }).then(json),
    close: () => ctx.close(),
  };
}

/**
 * Opens an emailed invite in a new browser context and joins with a name (a new account, made
 * by the click, SA3). Returns that context's page, signed in.
 */
export async function joinByEmail(
  page: Page,
  state: DemoState,
  email: string,
  after: number,
  name: string,
) {
  const browser = page.context().browser();
  if (!browser) throw new Error("no browser");
  const ctx = await browser.newContext({ baseURL: state.instance });
  const p = await ctx.newPage();
  await p.goto(link(await mailTo(email, after), "/invite#"));
  await p.getByLabel("Your name").fill(name);
  await p.getByRole("button", { name: "Join" }).click();
  await expect(p.getByText(/^You joined /)).toBeVisible();
  return p;
}

/** A unique, readable name for things a spec creates. */
export const unique = (prefix: string) => `${prefix} ${randomBytes(3).toString("hex")}`;

/** A new project in Demo Agency on the allowed host page origin (settings may be passed). */
export async function freshProject(
  page: Page,
  state: DemoState,
  settings: Record<string, unknown> = {},
) {
  const owner = await apiAs(page, state, state.people.owner);
  const { project } = (await owner.post(`/organizations/${state.orgs.demo}/projects`, {
    name: unique("Project"),
    allowedDomains: [new URL(state.host).host],
    settings,
  })) as { project: { id: string; publicKey: string; name: string } };
  await owner.close();
  return project;
}

/**
 * A new person with `role` on `projectId`, joined through an emailed invite (one click, SA3).
 * Returns their signed-in page (its own context), id and name.
 */
export async function freshMember(
  page: Page,
  state: DemoState,
  projectId: string,
  role: "reporter" | "moderator",
  name = unique("Rhea"),
) {
  const email = freshEmail(role);
  const before = Date.now();
  const owner = await apiAs(page, state, state.people.owner);
  await owner.post(`/projects/${projectId}/invites`, { type: "email", email, role });
  await owner.close();
  const p = await joinByEmail(page, state, email, before, name);
  const me = (await (await p.request.get("/api/v1/me")).json()) as { user: { id: string } };
  return { page: p, id: me.user.id, name, email };
}

/** The visible navigation: the sidebar from 1024 px, else the drawer (opened here). */
export async function mainNav(page: Page) {
  await expect(page.locator("#content")).toBeVisible();
  const toggle = page.getByRole("button", { name: "Open navigation" });
  if (await toggle.isVisible()) {
    await toggle.click();
    return page.getByRole("dialog", { name: "Navigation" });
  }
  return page.locator("[data-slot=sidebar-container]");
}

/** Below 1024 px the thread covers the list (sheet or screen): close it to reach the list. */
export async function backToList(page: Page) {
  const width = page.viewportSize()?.width ?? 1440;
  if (width >= 1024) return;
  const back = page.getByRole("button", { name: /^(Comments|Inbox)$/ }).first();
  if (width < 640 && (await back.isVisible())) await back.click();
  else await page.getByRole("button", { name: "Close thread" }).click();
  await expect(page.locator("[data-thread-pane][role=dialog], [data-thread-screen]")).toHaveCount(
    0,
  );
}

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** A plain PNG of `width` × `height`: a dark band on top, light below (for upload tests). */
export function testPng(width = 640, height = 400): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height, 0xf2);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    if (y < height / 8) raw.fill(0x30, y * (width * 3 + 1) + 1, (y + 1) * (width * 3 + 1));
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", new Uint8Array()),
  ]);
}

/**
 * A comment with a screenshot, written by the signed-in `who` (a page of its own context) over
 * REST: the raw upload, then the comment claiming it (screenshots design §3.2). Returns its id.
 */
export async function commentWithScreenshot(
  who: Page,
  state: DemoState,
  projectId: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const headers = { origin: state.instance };
  const up = await who.request.post(`/api/v1/projects/${projectId}/uploads`, {
    data: testPng(),
    headers: { ...headers, "content-type": "image/png" },
  });
  if (up.status() !== 201) throw new Error(`upload ${up.status()} ${await up.text()}`);
  const uploadId = (await up.json()).upload.id as string;
  const res = await who.request.post(`/api/v1/projects/${projectId}/comments`, {
    data: {
      body: "The banner covers the menu on this page.",
      url: `${state.host}/plain`,
      pageTitle: "Plain page",
      screenshot: {
        uploadId,
        highlight: { x: 0.1, y: 0.2, w: 0.5, h: 0.3 },
        point: { x: 0.3, y: 0.35 },
      },
      ...extra,
    },
    headers,
  });
  if (!res.ok()) throw new Error(`comment ${res.status()} ${await res.text()}`);
  return (await res.json()).comment.id as string;
}
