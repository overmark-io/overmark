import { createHash } from "node:crypto";
import type { Db } from "@overmark/db";
import { ApiError, singleLine } from "@overmark/shared";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { trustedOrigins } from "../auth/auth";
import type { Config } from "../config";
import type { Mailer } from "../mail/types";
import { maskEmail } from "../notifications/unsubscribe";
import { resolveBranding } from "../services/branding";
import * as guestEmail from "../services/guest-email";
import { clientIp } from "./client-ip";
import { type PageContent, renderPage } from "./pages";
import type { Limiter } from "./rate-limit";

// Guest email pages (notifications design §4.2, steps 2–5). GETs show a page and change nothing;
// the POSTs are same-origin forms of at most 8 KiB. The answer to step 3 is the same for any
// address (no enumeration); only the owner export includes confirmed addresses.

export const GUEST_EMAIL_PATH = "/guest/email";
export const GUEST_CONFIRM_PATH = "/guest/email/confirm";

const FORM_MAX_BYTES = 8 * 1024;
/** A code (`omx_`) or a confirmation token (`ome_`); each route also checks its own prefix. */
const TOKEN = /^om[xe]_[A-Za-z0-9_-]{43}$/;
const emailSchema = singleLine(254).pipe(z.email());

export interface GuestEmailDeps {
  db: Db;
  config: Pick<Config, "publicUrl" | "nodeEnv" | "trustedProxyHops" | "billing">;
  limiter: Limiter;
  mailer: Mailer;
}

const broken: PageContent = {
  title: "This link doesn't work",
  body: ["Open it again from the feedback tool."],
};

const brokenConfirm: PageContent = {
  title: "This link doesn't work",
  body: [
    "It may have expired (confirmation links work for 24 hours) or been used already. Ask for a new one from the feedback tool.",
  ],
};

export function guestEmailRoutes(app: Hono, deps: GuestEmailDeps) {
  const own = trustedOrigins(deps.config);
  const ip = (c: Context) => clientIp(c, deps.config.trustedProxyHops) ?? "unknown";

  const page = async (
    c: Context,
    content: PageContent,
    status: 200 | 400 | 402 | 403 | 413 | 415 = 200,
    projectId?: string,
  ) => {
    const branding = projectId
      ? await resolveBranding(deps.db, { projectId }, { publicUrl: deps.config.publicUrl })
      : undefined;
    const { html, headers } = renderPage({ ...content, label: "Notifications" }, branding);
    return c.body(html, status, headers);
  };

  function readOnly(c: Context, projectId: string, error: unknown) {
    if (!(error instanceof ApiError && error.code === "subscription_required")) throw error;
    return page(c, { title: "Email updates unavailable", body: [error.message] }, 402, projectId);
  }

  /** Same origin, form-encoded, ≤ 8 KiB; else a page answer. */
  async function readForm(c: Context): Promise<URLSearchParams | Response> {
    const origin = c.req.header("origin");
    if (!origin || !own.includes(origin)) {
      return page(
        c,
        {
          title: "Open the page from the feedback tool",
          body: ["This form can only be sent from the page the feedback tool opens."],
        },
        403,
      );
    }
    const type = c.req.header("content-type") ?? "";
    if (!/^application\/x-www-form-urlencoded\b/i.test(type)) return page(c, broken, 415);
    // The size is enforced while reading by the bodyLimit below (chunked bodies too; review R3).
    return new URLSearchParams(await c.req.text());
  }

  const formPage = (
    state: guestEmail.GuestState,
    code: string,
    extra: Partial<PageContent> = {},
  ): PageContent => ({
    title: "Get email updates",
    body: [
      `On **${state.projectName}**. Your name: **${state.guestName}**.`,
      ...(state.confirmedEmail ? [`Updates go to **${maskEmail(state.confirmedEmail)}**.`] : []),
      "We'll email you when someone replies to your comments or resolves them. Every email has an unsubscribe link.",
    ],
    ...(deps.mailer.enabled
      ? {
          form: {
            action: GUEST_EMAIL_PATH,
            fields: { code },
            inputs: [
              { name: "email", label: "Email", type: "email" as const, autocomplete: "email" },
            ],
            button: "Send confirmation link",
          },
        }
      : { notice: ["This Overmark instance doesn't send email."] }),
    ...extra,
  });

  for (const path of [GUEST_EMAIL_PATH, GUEST_CONFIRM_PATH]) {
    app.use(path, bodyLimit({ maxSize: FORM_MAX_BYTES, onError: (c) => page(c, broken, 413) }));
  }

  app.get(GUEST_EMAIL_PATH, async (c) => {
    const code = c.req.query("code") ?? "";
    const state =
      TOKEN.test(code) && code.startsWith("omx_") ? await guestEmail.peekCode(deps.db, code) : null;
    if (!state) return page(c, broken, 400);
    return page(c, formPage(state, code), 200, state.projectId);
  });

  app.post(GUEST_EMAIL_PATH, async (c) => {
    const form = await readForm(c);
    if (form instanceof Response) return form;
    const code = form.get("code") ?? "";
    deps.limiter.hit("guestEmailIp", ip(c));
    const state =
      TOKEN.test(code) && code.startsWith("omx_") ? await guestEmail.peekCode(deps.db, code) : null;
    if (!state) return page(c, broken, 400);
    if (!deps.mailer.enabled) return page(c, formPage(state, code), 200, state.projectId);
    const parsed = emailSchema.safeParse(form.get("email") ?? "");
    if (!parsed.success) {
      return page(
        c,
        formPage(state, code, { error: "Enter an email address like name@example.com." }),
        400,
        state.projectId,
      );
    }
    const email = parsed.data;
    deps.limiter.hit(
      "guestEmailAddress",
      createHash("sha256").update(email.toLowerCase()).digest("hex"),
    );
    const sent = await guestEmail
      .requestConfirmation(
        {
          db: deps.db,
          mailer: deps.mailer,
          publicUrl: deps.config.publicUrl,
          billing: deps.config.billing,
        },
        code,
        email,
      )
      .catch((error) => readOnly(c, state.projectId, error));
    if (sent instanceof Response) return sent;
    if (!sent) return page(c, broken, 400);
    return page(
      c,
      {
        title: "Check your inbox",
        body: [
          "If the address can receive email, a confirmation link is on its way. Open it within 24 hours to start getting updates.",
        ],
      },
      200,
      state.projectId,
    );
  });

  app.get(GUEST_CONFIRM_PATH, async (c) => {
    const token = c.req.query("token") ?? "";
    const state =
      TOKEN.test(token) && token.startsWith("ome_")
        ? await guestEmail.peekConfirm(deps.db, token)
        : null;
    if (!state) return page(c, brokenConfirm, 400);
    return page(
      c,
      {
        title: "Confirm your email",
        body: [
          `Get updates about **${state.guestName}**'s comments on **${state.projectName}** at **${maskEmail(state.email)}**.`,
        ],
        form: { action: GUEST_CONFIRM_PATH, fields: { token }, button: "Confirm email" },
      },
      200,
      state.projectId,
    );
  });

  app.post(GUEST_CONFIRM_PATH, async (c) => {
    const form = await readForm(c);
    if (form instanceof Response) return form;
    deps.limiter.hit("guestEmailIp", ip(c));
    const token = form.get("token") ?? "";
    const state =
      TOKEN.test(token) && token.startsWith("ome_")
        ? await guestEmail.peekConfirm(deps.db, token)
        : null;
    if (!state) return page(c, brokenConfirm, 400);
    const done = await guestEmail
      .confirm(deps.db, token, deps.config.billing)
      .catch((error) => readOnly(c, state.projectId, error));
    if (done instanceof Response) return done;
    if (!done) return page(c, brokenConfirm, 400);
    return page(
      c,
      {
        title: "Email confirmed",
        body: [`You'll get updates at **${maskEmail(done.email)}**.`],
        footnote: "Every email has an unsubscribe link.",
      },
      200,
      state.projectId,
    );
  });
}
