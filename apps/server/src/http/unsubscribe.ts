import { type Db, schema } from "@overmark/db";
import { eq } from "drizzle-orm";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { trustedOrigins } from "../auth/auth";
import type { Config } from "../config";
import { maskEmail, verifyUnsubscribeToken } from "../notifications/unsubscribe";
import { unsubscribeUser } from "../services/notification-prefs";
import { clientIp } from "./client-ip";
import { type PageContent, renderPage } from "./pages";
import type { Limiter } from "./rate-limit";

// Unsubscribe (notifications design §3.4). GET shows a page and changes nothing; POST switches
// all notification email off, from our page's form or as the mail provider's RFC 8058 one-click
// POST (any origin, no cookies, body `List-Unsubscribe=One-Click`). The token is never logged:
// the request log prints paths only.

export const UNSUBSCRIBE_PATH = "/unsubscribe";
/** Design §4.2: public form POSTs take at most 8 KiB, enforced while reading (chunked too). */
const FORM_MAX_BYTES = 8 * 1024;

const { projectGuest, user } = schema;

export interface UnsubscribeDeps {
  db: Db;
  config: Pick<Config, "authSecret" | "publicUrl" | "nodeEnv" | "trustedProxyHops">;
  limiter: Limiter;
}

const broken: PageContent = {
  title: "This link doesn't work",
  body: [
    "It may have been copied incompletely. Open the unsubscribe link from a recent notification email again.",
  ],
};

async function addressOf(db: Db, subject: { type: "user" | "guest"; id: string }) {
  if (subject.type === "user") {
    const [row] = await db.select({ email: user.email }).from(user).where(eq(user.id, subject.id));
    return row?.email ?? null;
  }
  const [row] = await db
    .select({ email: projectGuest.email })
    .from(projectGuest)
    .where(eq(projectGuest.id, subject.id));
  return row?.email ?? null;
}

function page(c: Context, content: PageContent, status: 200 | 400 | 403 | 413 = 200) {
  const { html, headers } = renderPage({ ...content, label: "Notifications" });
  // renderPage's `Referrer-Policy: same-origin`, not `no-referrer`: under the latter browsers
  // send `Origin: null` on the form POST, which the same-origin check must refuse.
  return c.body(html, status, headers);
}

export function unsubscribeRoutes(app: Hono, deps: UnsubscribeDeps) {
  const limit = (c: Context) =>
    deps.limiter.hit("unsubscribeIp", clientIp(c, deps.config.trustedProxyHops) ?? "unknown");

  app.get(UNSUBSCRIBE_PATH, async (c) => {
    limit(c);
    const token = c.req.query("token") ?? "";
    const subject = verifyUnsubscribeToken(deps.config.authSecret, token);
    if (!subject) return page(c, broken, 400);
    const email = await addressOf(deps.db, subject);
    return page(c, {
      title: "Stop notification emails?",
      body: [
        `This turns off all comment notifications from this Overmark instance${email ? ` to **${maskEmail(email)}**` : ""}.`,
      ],
      form: {
        action: `${UNSUBSCRIBE_PATH}?token=${encodeURIComponent(token)}`,
        fields: { confirm: "1" },
        button: "Unsubscribe",
      },
      ...(subject.type === "user"
        ? {
            quietLink: {
              href: `${deps.config.publicUrl}/account/notifications`,
              label: "Choose which emails instead",
            },
          }
        : {}),
      footnote: "Invitations, sign-in links and password emails are not affected.",
    });
  });

  app.use(
    UNSUBSCRIBE_PATH,
    bodyLimit({ maxSize: FORM_MAX_BYTES, onError: (c) => page(c, broken, 413) }),
  );

  app.post(UNSUBSCRIBE_PATH, async (c) => {
    limit(c);
    const token = c.req.query("token") ?? "";
    const subject = verifyUnsubscribeToken(deps.config.authSecret, token);
    const oneClick = (await oneClickField(c)) === "One-Click";
    if (!oneClick) {
      // Our own page's form: same origin only, like the emailed links.
      const origin = c.req.header("origin");
      if (!origin || !trustedOrigins(deps.config).includes(origin)) {
        return page(
          c,
          {
            title: "Open the link from the email",
            body: ["This can only be sent from the page the unsubscribe link opens."],
          },
          403,
        );
      }
    }
    if (!subject) return page(c, broken, 400);
    if (subject.type === "user") {
      await unsubscribeUser(deps.db, subject.id);
    } else {
      await deps.db
        .update(projectGuest)
        .set({ emailNotify: false })
        .where(eq(projectGuest.id, subject.id));
    }
    return page(c, {
      title: "You're unsubscribed",
      body: ["You won't get comment notification emails any more."],
      ...(subject.type === "user"
        ? {
            footnote:
              "To get some of them again, choose them under Notifications in your account settings.",
          }
        : {}),
    });
  });
}

/**
 * The `List-Unsubscribe` field of an RFC 8058 POST. §3.1: the body SHOULD be
 * `multipart/form-data` and MAY be urlencoded; anything else (or a body that does not parse)
 * has no field.
 */
async function oneClickField(c: Context): Promise<string | null> {
  const type = c.req.header("content-type") ?? "";
  try {
    if (/^application\/x-www-form-urlencoded\b/i.test(type)) {
      return new URLSearchParams(await c.req.text()).get("List-Unsubscribe");
    }
    if (/^multipart\/form-data\b/i.test(type)) {
      const value = (await c.req.formData()).get("List-Unsubscribe");
      return typeof value === "string" ? value : null;
    }
  } catch {
    return null;
  }
  return null;
}
