import { deflateSync } from "node:zlib";
import { waitForMail } from "./mail.ts";

// Seeds a fresh instance for the demo (widget design §11.1, dashboard design §11.1), over HTTP
// only: no product code is imported, so the harness exercises the same API a person and the
// dashboard use. With mail captured (email on), every seeded address is confirmed through its
// emailed link, opened with the sign-up browser's own cookies, so the seeded passwords stay.

export const PASSWORD = "overmark-demo-1";

export interface DemoState {
  instance: string;
  /** The dashboard (the instance serves the built SPA at `/`). */
  dashboard: string;
  host: string;
  foreignHost: string;
  password: string;
  /** Mail is captured (email on); read it at `<host>/__demo/mail?to=`. */
  emailEnabled: boolean;
  people: Record<"owner" | "admin" | "padmin" | "mod" | "reporter" | "nobody" | "other", string>;
  projects: {
    shop: { id: string; publicKey: string };
    open: { id: string; publicKey: string };
    /** For browser tests that change project settings (served under `/lab/…`). */
    lab: { id: string; publicKey: string };
  };
  /** "Other Co": a second organization for cross-organization tests. */
  other: { orgId: string; projectId: string };
  orgs: { demo: string };
  guest: { name: string; token: string };
  invites: {
    reporter: string;
    moderator: string;
    revoked: string;
    /** A pending emailed moderator invite on Shop to `invitee@demo.test` (null with email off). */
    emailed: string | null;
    /** An expired reporter link on Shop. */
    expired: string;
  };
  apiKey: { id: string; name: string };
  /**
   * The recording webhook receiver (MCP and webhooks design §4.2) and the seeded endpoint on
   * Shop that points at its `/hook`.
   */
  webhooks: { base: string; shopEndpointId: string };
  comments: Record<string, string>;
  /**
   * The seeded screenshot (screenshots design §11, part A): a whole-page comment by the reporter
   * on `/plain` (`comments.screenshot`), with a 1280 × 800 PNG and console logs.
   */
  screenshot: {
    commentId: string;
    attachmentId: string;
    width: number;
    height: number;
    highlight: { x: number; y: number; w: number; h: number };
    point: { x: number; y: number };
  };
}

const SHOT = { width: 1280, height: 800 } as const;
const SHOT_HIGHLIGHT = { x: 0.25, y: 0.3, w: 0.375, h: 0.2 } as const;
const SHOT_POINT = { x: 0.4375, y: 0.4 } as const;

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

/**
 * A 1280 × 800 PNG that looks like a page: a dark header bar, a grey sidebar, light content
 * cards and, inside the highlight, a red block (so a viewer's overlay can be checked by eye).
 */
function screenshotPng(): Uint8Array {
  const { width, height } = SHOT;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  const hl = {
    x0: SHOT_HIGHLIGHT.x * width,
    y0: SHOT_HIGHLIGHT.y * height,
    x1: (SHOT_HIGHLIGHT.x + SHOT_HIGHLIGHT.w) * width,
    y1: (SHOT_HIGHLIGHT.y + SHOT_HIGHLIGHT.h) * height,
  };
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      let rgb: [number, number, number] = [250, 250, 249];
      if (y < 64) rgb = [28, 25, 23];
      else if (x < 240) rgb = [231, 229, 228];
      else if ((Math.floor((x - 240) / 260) + Math.floor((y - 64) / 180)) % 2 === 0) {
        rgb = [255, 255, 255];
      }
      if (x >= hl.x0 && x < hl.x1 && y >= hl.y0 && y < hl.y1) rgb = [249, 28, 61];
      raw[row + 1 + x * 3] = rgb[0];
      raw[row + 2 + x * 3] = rgb[1];
      raw[row + 3 + x * 3] = rgb[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk("IHDR", ihdr),
      pngChunk("IDAT", deflateSync(raw)),
      pngChunk("IEND", new Uint8Array()),
    ]),
  );
}

export interface SeedOptions {
  /** The captured-mail folder; null when email is off. */
  mailDir: string | null;
  /** Runs one SQL statement on the demo database (the admin connection). */
  sql: (statement: string, params?: unknown[]) => Promise<unknown>;
  /** The recording webhook receiver's origin (`http://127.0.0.1:3202`). */
  webhookBase: string;
}

interface Session {
  cookie: string;
  userId: string;
}

export async function seed(
  instance: string,
  host: string,
  foreignHost: string,
  options: SeedOptions,
): Promise<DemoState> {
  const { mailDir } = options;
  let ip = 1;
  const call = async <T>(
    method: string,
    path: string,
    o: { body?: unknown; cookie?: string; bearer?: string; origin?: string } = {},
  ): Promise<{ status: number; json: T; headers: Headers }> => {
    const headers: Record<string, string> = {
      // A fresh client address per call keeps the instance's per-address limits out of the way.
      "x-forwarded-for": `10.77.${Math.floor(ip / 250)}.${ip++ % 250}`,
    };
    if (o.cookie) headers.cookie = o.cookie;
    if (o.bearer) headers.authorization = `Bearer ${o.bearer}`;
    if (o.body !== undefined) headers["content-type"] = "application/json";
    headers.origin = o.origin ?? instance;
    const res = await fetch(instance + path, {
      method,
      headers,
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
      redirect: "manual",
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {}
    if (res.status >= 400) throw new Error(`${method} ${path} → ${res.status} ${text}`);
    return { status: res.status, json: json as T, headers: res.headers };
  };

  const cookieOf = (headers: Headers, name = "overmark.session_token") =>
    headers
      .getSetCookie()
      .map((c) => c.split(";")[0] ?? "")
      .filter((c) => c.startsWith(`${name}=`))
      .join("; ");

  const signIn = async (email: string): Promise<Session> => {
    const r = await call<{ user: { id: string } }>("POST", "/api/auth/sign-in/email", {
      body: { email, password: PASSWORD },
    });
    return { cookie: cookieOf(r.headers), userId: r.json.user.id };
  };

  /**
   * Opens the emailed confirmation link as a person does (its page, then the page's same-origin
   * POST), with the sign-up browser's binding cookie, so the password is kept.
   */
  const confirm = async (email: string, binding: string, after: number) => {
    if (!mailDir) return;
    const mail = await waitForMail(mailDir, email, { after: after - 1, match: /verify-email/ });
    const link = mail.links.find((l) => l.includes("/api/auth/verify-email"));
    if (!link) throw new Error(`no confirmation link for ${email}`);
    const url = new URL(link);
    const page = await fetch(url, { headers: { cookie: binding } });
    const token = /name="token" value="([^"]+)"/.exec(await page.text())?.[1];
    if (!token) throw new Error("no confirmation form");
    const res = await fetch(`${instance}${url.pathname}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: instance,
        cookie: binding,
      },
      body: new URLSearchParams({ token }).toString(),
    });
    if (res.status !== 200) throw new Error(`confirming ${email} → ${res.status}`);
  };

  const signUp = async (email: string, name: string): Promise<Session> => {
    const before = Date.now();
    const r = await call<{ user?: { id: string } }>("POST", "/api/auth/sign-up/email", {
      body: { email, password: PASSWORD, name },
    });
    if (!mailDir) return { cookie: cookieOf(r.headers), userId: r.json.user?.id ?? "" };
    await confirm(email, cookieOf(r.headers, "overmark.signup_browser"), before);
    return signIn(email);
  };

  const owner = await signUp("owner@demo.test", "Olivia Owner");
  await call("PATCH", "/api/v1/instance/settings", {
    cookie: owner.cookie,
    body: { signup: "open" },
  });
  const admin = await signUp("admin@demo.test", "Adam Admin");
  const padmin = await signUp("padmin@demo.test", "Priya Project-Admin");
  const mod = await signUp("mod@demo.test", "Mo Moderator");
  const reporter = await signUp("reporter@demo.test", "Rita Reporter");
  await signUp("nobody@demo.test", "Nora Nobody");

  const org = (
    await call<{ organization: { id: string } }>("POST", "/api/v1/organizations", {
      cookie: owner.cookie,
      body: { name: "Demo Agency" },
    })
  ).json.organization;

  const hostDomain = new URL(host).host;
  const mkProject = async (name: string, whoCanComment: "invited" | "anyone") =>
    (
      await call<{ project: { id: string; publicKey: string } }>(
        "POST",
        `/api/v1/organizations/${org.id}/projects`,
        {
          cookie: owner.cookie,
          body: { name, allowedDomains: [hostDomain], settings: { access: { whoCanComment } } },
        },
      )
    ).json.project;
  const shop = await mkProject("Shop", "invited");
  const open = await mkProject("Open", "anyone");
  const lab = await mkProject("Lab", "invited");

  const link = async (
    who: Session,
    path: string,
    body: Record<string, unknown>,
  ): Promise<{ id: string; token: string }> => {
    const j = (
      await call<{ invite: { id: string }; link: string }>("POST", `${path}/invites`, {
        cookie: who.cookie,
        body,
      })
    ).json;
    return { id: j.invite.id, token: j.link.split("#")[1] ?? "" };
  };
  const accept = (who: Session, token: string) =>
    call("POST", "/api/v1/invites/accept", { cookie: who.cookie, body: { token } });

  // Roles: organization admin; project admin, moderator, reporter on Shop.
  await accept(
    admin,
    (
      await link(owner, `/api/v1/organizations/${org.id}`, {
        type: "link",
        role: "admin",
        maxUses: 1,
      })
    ).token,
  );
  for (const [who, role] of [
    [padmin, "admin"],
    [mod, "moderator"],
    [reporter, "reporter"],
  ] as const) {
    await accept(
      who,
      (await link(owner, `/api/v1/projects/${shop.id}`, { type: "link", role, maxUses: 1 })).token,
    );
  }

  const reporterLink = await link(owner, `/api/v1/projects/${shop.id}`, {
    type: "link",
    role: "reporter",
    maxUses: 100_000,
  });
  const moderatorLink = await link(owner, `/api/v1/projects/${shop.id}`, {
    type: "link",
    role: "moderator",
    maxUses: 100,
  });
  const revokedLink = await link(owner, `/api/v1/projects/${shop.id}`, {
    type: "link",
    role: "reporter",
    maxUses: 10,
  });
  await call("DELETE", `/api/v1/projects/${shop.id}/invites/${revokedLink.id}`, {
    cookie: owner.cookie,
  });

  // Gus Guest joins through a link invite of his own (the reporter link stays for the demo).
  const gusLink = await link(owner, `/api/v1/projects/${shop.id}`, {
    type: "link",
    role: "reporter",
    maxUses: 1,
  });
  const gus = (
    await call<{ guest: { id: string }; token: string }>("POST", "/api/v1/invites/guest", {
      body: { token: gusLink.token, name: "Gus Guest" },
      origin: host,
    })
  ).json;

  // Comments (anchors written by hand to match the fixture pages).
  const at = (path: string) => `${host}${path}`;
  const anchor = (
    selector: string,
    xpath: string,
    textSnippet: string,
    offsetX = 0.5,
    offsetY = 0.5,
  ) => ({
    selector,
    xpath,
    textSnippet,
    offsetX,
    offsetY,
  });
  const comments: Record<string, string> = {};
  const post = async (
    key: string,
    who: Session | { bearer: string },
    body: Record<string, unknown>,
  ) => {
    const auth = "bearer" in who ? { bearer: who.bearer } : { cookie: who.cookie };
    const j = (
      await call<{ comment: { id: string } }>("POST", `/api/v1/projects/${shop.id}/comments`, {
        ...auth,
        body,
      })
    ).json;
    comments[key] = j.comment.id;
    return j.comment.id;
  };
  const patch = (who: Session, id: string, body: Record<string, unknown>) =>
    call("PATCH", `/api/v1/comments/${id}`, { cookie: who.cookie, body });
  const reply = (who: Session | { bearer: string }, id: string, body: string) =>
    call("POST", `/api/v1/comments/${id}/replies`, {
      ...("bearer" in who ? { bearer: who.bearer } : { cookie: who.cookie }),
      body: { body },
    });

  const headline = await post("headline", reporter, {
    body: "The headline wraps awkwardly on my phone. Could it be a little shorter?",
    url: at("/plain"),
    pageTitle: "Northwind Coffee · Plain",
    anchor: anchor(
      "#headline",
      '//*[@id="headline"]',
      "Coffee roasted the week you drink it",
      0.3,
      0.5,
    ),
  });
  await reply(mod, headline, "Agreed. I'll ask the copywriter for a shorter line.");
  const subscribe = await post("subscribe", mod, {
    body: `@[user:${reporter.userId}] can you check the subscribe button contrast?`,
    url: at("/plain"),
    pageTitle: "Northwind Coffee · Plain",
    anchor: anchor(
      '[data-testid="subscribe"]',
      '//*[@id="headline"]/../p[2]/button[1]',
      "Start a subscription",
    ),
  });
  await patch(mod, subscribe, { status: "in_progress", assigneeId: mod.userId });
  const bean = await post(
    "bean",
    { bearer: gus.token },
    {
      body: "Is the Sidama available in 1 kg bags?",
      url: at("/plain"),
      pageTitle: "Northwind Coffee · Plain",
      anchor: anchor(
        '[data-testid="bean-2"]',
        "/html/body/main/div[1]/article[2]",
        "Sidama, Ethiopia Bergamot and peach; bright, tea-like body.",
      ),
    },
  );
  await reply(owner, bean, "Yes, from next month.");
  await patch(mod, bean, { status: "resolved" });
  await post("lost", reporter, {
    body: "This was on a banner that is gone now.",
    url: at("/plain"),
    anchor: anchor("#promo-banner", '//*[@id="promo-banner"]', "Free shipping this week"),
  });
  await post("version2", mod, {
    body: "The second version of the page has an extra paragraph here.",
    url: at("/plain?v=2"),
    anchor: anchor("#headline", '//*[@id="headline"]', "Coffee roasted the week you drink it"),
  });
  await post("page", reporter, {
    body: "The whole page feels a bit slow to load.",
    url: at("/plain"),
  });
  await call("POST", "/api/v1/invites/guest", {
    body: { token: reporterLink.token, name: '<img src=x onerror="window.__xss=1">' },
    origin: host,
  }).then(async (r) => {
    const t = (r.json as { token: string }).token;
    await post(
      "xss",
      { bearer: t },
      { body: '<img src=x onerror="window.__xss=1">', url: at("/plain") },
    );
    // Hostile title, selector, XPath, snippet and links on a page of its own (rendering-safety
    // browser test): everything must stay text and nothing may run.
    const evil = '<script>window.__xss=2</script><b onmouseover="window.__xss=3">x</b>';
    const hostileId = await post(
      "hostile",
      { bearer: t },
      {
        body: `${evil} javascript:window.__xss=4 https://example.com/?q=<svg/onload=alert(1)> @[user:${reporter.userId}]`,
        url: at("/p/plain/hostile"),
        pageTitle: `${evil} title`,
        anchor: anchor(
          '#headline, img[src=x][onerror="window.__xss=5"]',
          '//*[@id="headline"] | //script',
          `<img src=x onerror="window.__xss=6">`,
        ),
      },
    );
    await reply(
      { bearer: t },
      hostileId,
      `${evil} reply <iframe srcdoc="<script>parent.__xss=7</script>">`,
    );
  });
  await post("header", reporter, {
    body: "The fixed header covers the anchor targets.",
    url: at("/long"),
    anchor: anchor("header.fixed", "/html/body/header", "Long page", 0.2, 0.5),
  });
  await post("sidebar", mod, {
    body: "Sidebar links should be bigger.",
    url: at("/long"),
    anchor: anchor("aside.sticky", "/html/body/div/aside", "On this page", 0.5, 0.1),
  });
  await post("scroller", reporter, {
    body: "Item 12 has a typo.",
    url: at("/long"),
    anchor: anchor('[data-testid="item-12"]', '//*[@id="scroller"]/li[12]', "Item 12"),
  });
  for (let i = 0; i < 4; i++) {
    await post(`cluster${i}`, reporter, {
      body: `Cluster comment ${i + 1}.`,
      url: at("/long"),
      anchor: anchor("#cluster", '//*[@id="cluster"]', "Close together", 0.1 + i * 0.02, 0.5),
    });
  }
  await post("spaA", reporter, {
    body: "Page A",
    url: at("/spa/a"),
    anchor: anchor("#late", '//*[@id="late"]', "Loaded late: A"),
  });
  await post("spaB", reporter, {
    body: "Page B",
    url: at("/spa/b"),
    anchor: anchor("#late", '//*[@id="late"]', "Loaded late: B"),
  });
  await post("rtl1", reporter, {
    body: "النص العربي هنا يحتاج إلى مراجعة.",
    url: at("/rtl"),
    anchor: anchor("h1", "/html/body/main/h1", "قهوة طازجة كل أسبوع"),
  });
  await post("rtl2", mod, {
    body: "Button label is cut off.",
    url: at("/rtl"),
    anchor: anchor("main button", "/html/body/main/button", "اشترك الآن"),
  });

  // Dashboard seed (dashboard design §11.1). Comments go on `/dash/…` pages so the widget's own
  // per-page expectations stay as they were.
  const apiKey = (
    await call<{ apiKey: { id: string; name: string }; key: string }>(
      "POST",
      `/api/v1/organizations/${org.id}/api-keys`,
      { cookie: owner.cookie, body: { name: "CI agent", projectIds: [shop.id] } },
    )
  ).json;
  const statuses = ["open", "in_progress", "resolved"] as const;
  for (let i = 0; i < 60; i++) {
    const who = i % 3 === 0 ? mod : reporter;
    const id = await post(`dash${i}`, who, {
      body: `Dashboard seed comment ${i + 1}: ${["spacing", "colour", "copy", "layout", "image"][i % 5]} on this page.`,
      url: at(`/dash/page-${i % 6}`),
      pageTitle: `Northwind · Page ${i % 6}`,
    });
    const status = statuses[i % 3];
    if (status !== "open") await patch(mod, id, { status });
  }
  // Volume for paging and screenshots (part C): 250 more threads across pages, statuses,
  // assignees and authors (people, a guest with a very long name, the API key), some with very
  // long bodies and mentions. Shop then holds over 300 comments.
  const longGuest = (
    await call<{ token: string }>("POST", "/api/v1/invites/guest", {
      body: {
        token: reporterLink.token,
        name: "Bartholomew Maximilian Fitzgerald-Vandersloot of the Extremely Long Name Society",
      },
      origin: host,
    })
  ).json.token;
  const authors: (Session | { bearer: string })[] = [
    reporter,
    mod,
    padmin,
    admin,
    owner,
    { bearer: gus.token },
    { bearer: longGuest },
    { bearer: apiKey.key },
  ];
  const topics = ["spacing", "colour", "copy", "layout", "image", "navigation", "form", "footer"];
  const long = (i: number) =>
    `${"This section needs another look before launch. ".repeat(40)}Item ${i}: the details are in the attached notes, and the reference link is https://example.com/spec/${i}.`;
  for (let i = 0; i < 250; i++) {
    const who = authors[i % authors.length] as Session | { bearer: string };
    const mention = i % 17 === 0 ? ` @[user:${reporter.userId}] can you confirm?` : "";
    const body =
      i % 23 === 0
        ? long(i)
        : `Volume comment ${i + 1}: the ${topics[i % topics.length]} on this page looks off.${mention}`;
    const id = await post(`vol${i}`, who, {
      body,
      url: at(`/dash/${["home", "pricing", "about", "blog", "contact", "careers", "docs"][i % 7]}`),
      pageTitle: `Northwind · ${["Home", "Pricing", "About", "Blog", "Contact", "Careers", "Docs"][i % 7]}`,
      ...(i % 5 === 0
        ? { anchor: anchor(`#section-${i % 9}`, `//*[@id="section-${i % 9}"]`, `Section ${i % 9}`) }
        : {}),
    });
    const status = statuses[(i * 7) % 3];
    const patchBody: Record<string, unknown> = {};
    if (status !== "open") patchBody.status = status;
    if (i % 4 === 1) patchBody.assigneeId = [mod.userId, padmin.userId, owner.userId][i % 3];
    if (Object.keys(patchBody).length) await patch(mod, id, patchBody);
  }

  const longThread = await post("long", reporter, {
    body: "A long conversation about the checkout flow.",
    url: at("/dash/checkout"),
  });
  for (let i = 0; i < 30; i++) {
    await reply(i % 2 === 0 ? mod : reporter, longThread, `Reply ${i + 1} in the long thread.`);
  }
  await reply({ bearer: apiKey.key }, longThread, "CI agent: the checkout test passes again.");
  await post("diagnostics", reporter, {
    body: "The cart total flickers after adding an item.",
    url: at("/dash/cart"),
    pageTitle: "Northwind · Cart",
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
    viewport: { w: 1280, h: 800, dpr: 2, scrollX: 0, scrollY: 320 },
    consoleLogs: [
      {
        level: "error",
        message: "TypeError: cannot read properties of undefined (reading 'total')",
        source: "cart.js:42",
      },
      { level: "warn", message: "Slow network detected" },
    ],
    metadata: { plan: "pro", build: "2026.11.3", beta: true },
  });

  // Screenshot (screenshots design §11, part A): uploaded raw over REST, then claimed by a
  // whole-page comment on /plain (no anchor, so the page's pins stay as they were), with logs.
  const upload = await fetch(`${instance}/api/v1/projects/${shop.id}/uploads`, {
    method: "POST",
    headers: {
      "content-type": "image/png",
      cookie: reporter.cookie,
      origin: instance,
      "x-forwarded-for": `10.78.0.${ip++ % 250}`,
    },
    body: Buffer.from(screenshotPng()),
  });
  if (upload.status !== 201) {
    throw new Error(`screenshot upload → ${upload.status} ${await upload.text()}`);
  }
  const attachmentId = ((await upload.json()) as { upload: { id: string } }).upload.id;
  const shotComment = await post("screenshot", reporter, {
    body: "The cards under the header overlap on a 1280 px window; see the screenshot.",
    url: at("/plain"),
    pageTitle: "Northwind Coffee · Plain",
    viewport: { w: SHOT.width, h: SHOT.height, dpr: 1, scrollX: 0, scrollY: 0 },
    consoleLogs: [
      {
        level: "error",
        message: "Uncaught TypeError: Cannot read properties of null (reading 'offsetHeight')",
        source: `${host}/assets/cards.js:18:7`,
        at: "2026-11-22T09:14:03.000Z",
      },
      {
        level: "warn",
        message: "Layout was forced before the page was fully loaded.",
        at: "2026-11-22T09:14:02.000Z",
      },
      {
        level: "error",
        message: `Failed to load img: ${host}/img/hero@2x.webp`,
        at: "2026-11-22T09:14:01.000Z",
      },
    ],
    screenshot: { uploadId: attachmentId, highlight: SHOT_HIGHLIGHT, point: SHOT_POINT },
  });

  // Invites on Shop: a pending emailed moderator invite (email on), an expired link.
  let emailed: string | null = null;
  if (mailDir) {
    const before = Date.now();
    await call("POST", `/api/v1/projects/${shop.id}/invites`, {
      cookie: owner.cookie,
      body: { type: "email", email: "invitee@demo.test", role: "moderator" },
    });
    const mail = await waitForMail(mailDir, "invitee@demo.test", { after: before - 1 });
    emailed = mail.links.find((l) => l.includes("/invite#"))?.split("#")[1] ?? null;
  }
  const expired = await link(owner, `/api/v1/projects/${shop.id}`, {
    type: "link",
    role: "reporter",
    expiresInDays: 1,
  });
  await options.sql(`update invite set expires_at = now() - interval '1 day' where id = $1`, [
    expired.id,
  ]);

  // "Other Co": another organization with its own owner and project.
  const otherOwner = await signUp("other@demo.test", "Oscar Other");
  await call("PATCH", "/api/v1/instance/settings", {
    cookie: owner.cookie,
    body: { orgCreation: "anyone" },
  });
  const otherOrg = (
    await call<{ organization: { id: string } }>("POST", "/api/v1/organizations", {
      cookie: otherOwner.cookie,
      body: { name: "Other Co" },
    })
  ).json.organization;
  await call("PATCH", "/api/v1/instance/settings", {
    cookie: owner.cookie,
    body: { orgCreation: "instance_admin" },
  });
  const otherProject = (
    await call<{ project: { id: string } }>(
      "POST",
      `/api/v1/organizations/${otherOrg.id}/projects`,
      {
        cookie: otherOwner.cookie,
        body: { name: "Other Site", allowedDomains: ["other.example"] },
      },
    )
  ).json.project;

  // Webhooks (MCP and webhooks design §4.2): one endpoint on Shop pointing at the recording
  // receiver's /hook, made last so the seeded comments don't fill its delivery log.
  const shopEndpoint = (
    await call<{ webhook: { id: string } }>("POST", `/api/v1/projects/${shop.id}/webhooks`, {
      cookie: owner.cookie,
      body: {
        url: `${options.webhookBase}/hook`,
        description: "Demo receiver",
        events: ["comment.created", "comment.updated", "reply.created"],
      },
    })
  ).json.webhook;

  return {
    instance,
    dashboard: `${instance}/`,
    webhooks: { base: options.webhookBase, shopEndpointId: shopEndpoint.id },
    host,
    foreignHost,
    password: PASSWORD,
    emailEnabled: mailDir !== null,
    other: { orgId: otherOrg.id, projectId: otherProject.id },
    orgs: { demo: org.id },
    apiKey: { id: apiKey.apiKey.id, name: apiKey.apiKey.name },
    people: {
      other: "other@demo.test",
      owner: "owner@demo.test",
      admin: "admin@demo.test",
      padmin: "padmin@demo.test",
      mod: "mod@demo.test",
      reporter: "reporter@demo.test",
      nobody: "nobody@demo.test",
    },
    projects: {
      shop: { id: shop.id, publicKey: shop.publicKey },
      open: { id: open.id, publicKey: open.publicKey },
      lab: { id: lab.id, publicKey: lab.publicKey },
    },
    guest: { name: "Gus Guest", token: gus.token },
    invites: {
      reporter: reporterLink.token,
      moderator: moderatorLink.token,
      revoked: revokedLink.token,
      emailed,
      expired: expired.token,
    },
    comments,
    screenshot: {
      commentId: shotComment,
      attachmentId,
      width: SHOT.width,
      height: SHOT.height,
      highlight: SHOT_HIGHLIGHT,
      point: SHOT_POINT,
    },
  };
}
