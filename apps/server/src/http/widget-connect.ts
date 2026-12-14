import type { Db } from "@overmark/db";
import { schema } from "@overmark/db";
import { ApiError, can } from "@overmark/shared";
import { eq } from "drizzle-orm";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { userActor } from "../auth/actor";
import { type Auth, trustedOrigins } from "../auth/auth";
import { guardAccount } from "../auth/factor";
import type { Config } from "../config";
import type { Logger } from "../logger";
import { type LoadedProject, projectResource } from "../services/access";
import type { Caller } from "../services/audit";
import * as widgetConnect from "../services/widget-connect";
import { authHeaders } from "./auth-routes";
import { clientIp } from "./client-ip";
import { withoutStack } from "./email-links";
import { type PageContent, renderPage } from "./pages";
import type { Limiter } from "./rate-limit";
import { PUBLIC_KEY_PATTERN } from "./widget-cors";

// The widget's account sign-in popup (widget design §4.6). First-party pages on the instance:
// the person signs in here (never on the customer's page), approves the site with a click, and
// the hand-off page posts a one-time code to the opener on the validated origin only. Nothing is
// minted on GET; every POST must come from our own origin, reads and validates its whole form
// before it looks at the session, and is rate limited per address. The pages send
// `Cross-Origin-Opener-Policy: unsafe-none` so `window.opener` survives.

export const CONNECT_PATH = "/widget/connect";

const STATE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const ORIGIN_MAX = 300;
const EMAIL_MAX = 254;
const PASSWORD_MAX = 256;
const FORM_MAX_BYTES = 8 * 1024;

export interface ConnectDeps {
  db: Db;
  auth: Auth;
  config: Pick<Config, "publicUrl" | "nodeEnv" | "trustedProxyHops" | "cloud" | "billing">;
  logger: Logger;
  limiter: Limiter;
  emailEnabled: boolean;
}

interface Params {
  project: string;
  origin: string;
  state: string;
}

type Status = 200 | 400 | 403 | 415 | 429;

function page(c: Context, content: PageContent, status: Status = 200) {
  const { html, headers } = renderPage({ ...content, label: "Widget", coop: "unsafe-none" });
  return c.body(html, status, headers);
}

const INVALID: PageContent = {
  title: "This sign-in link is not valid",
  body: ["Close this window and press “Sign in with Overmark” on the site again."],
};

/** `scheme://host[:port]` exactly, http or https, as an `Origin` header carries it. */
function isExactOrigin(value: string): boolean {
  if (value.length > ORIGIN_MAX) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.origin === value;
  } catch {
    return false;
  }
}

function readParams(get: (name: string) => string | null | undefined): Params | null {
  const project = get("project") ?? "";
  const origin = get("origin") ?? "";
  const state = get("state") ?? "";
  if (!PUBLIC_KEY_PATTERN.test(project) || !STATE_PATTERN.test(state) || !isExactOrigin(origin)) {
    return null;
  }
  return { project, origin, state };
}

const hiddenFields = (p: Params) => ({ project: p.project, origin: p.origin, state: p.state });

function connectUrl(p: Params, extra: Record<string, string> = {}): string {
  return `${CONNECT_PATH}?${new URLSearchParams({ ...hiddenFields(p), ...extra }).toString()}`;
}

export function widgetConnectRoutes(app: Hono, deps: ConnectDeps): void {
  const own = trustedOrigins(deps.config);
  const ip = (c: Context) => clientIp(c, deps.config.trustedProxyHops) ?? "unknown";

  /** The project by public key when `origin` may use it; null looks the same for both refusals. */
  async function loadFor(p: Params): Promise<LoadedProject | null> {
    const [found] = await deps.db
      .select({ row: schema.project, organizationName: schema.organization.name })
      .from(schema.project)
      .innerJoin(schema.organization, eq(schema.organization.id, schema.project.organizationId))
      .where(eq(schema.project.publicKey, p.project));
    if (!found) return null;
    if (!widgetConnect.originOk(found.row.allowedDomains, p.origin, own)) return null;
    return { ...found, resource: projectResource(found.row) };
  }

  /** The cookie session only; a bearer never counts here. */
  async function cookieSession(c: Context) {
    if (!c.req.header("cookie")) return null;
    const headers = new Headers(c.req.raw.headers);
    headers.delete("authorization");
    const auth = await deps.auth.api.getSession({ headers });
    if (auth && deps.config.cloud) await guardAccount(deps.db, "/widget/connect", auth);
    return auth;
  }

  /** What the GET shows for valid parameters, by cookie session. */
  async function pageFor(
    c: Context,
    p: Params,
    project: LoadedProject,
    extra: Partial<PageContent> = {},
  ) {
    const session = await cookieSession(c);
    if (!session) return signInPage(c, p, project, extra);
    const resolved = await userActor(deps.db, session.user);
    const host = new URL(p.origin).host;
    if (!can(resolved.actor, "project.read", project.resource).allowed) {
      return page(c, {
        title: "No access to this site",
        body: [`**${session.user.email}** has no access to **${project.row.name}**.`],
        quietForm: signOutForm(p, "Use another account"),
      });
    }
    return page(c, {
      title: `Sign in to Overmark on ${host}`,
      body: [
        `You are signed in as **${session.user.name}** (${session.user.email}).`,
        `This site will be able to read and write comments on **${project.row.name}** as you.`,
      ],
      form: { action: CONNECT_PATH, fields: hiddenFields(p), button: "Continue" },
      quietForm: signOutForm(p, "Use another account"),
      ...extra,
    });
  }

  function signOutForm(p: Params, button: string) {
    return { action: `${CONNECT_PATH}/sign-out`, fields: hiddenFields(p), button };
  }

  function signInPage(
    c: Context,
    p: Params,
    project: LoadedProject,
    extra: Partial<PageContent> = {},
    status: Status = 200,
  ) {
    const host = new URL(p.origin).host;
    return page(
      c,
      {
        title: "Sign in to Overmark",
        body: [`Sign in to comment on **${project.row.name}** at ${host}.`],
        form: {
          action: `${CONNECT_PATH}/sign-in`,
          fields: hiddenFields(p),
          inputs: [
            { name: "email", label: "Email", type: "email", autocomplete: "username" },
            {
              name: "password",
              label: "Password",
              type: "password",
              autocomplete: "current-password",
            },
          ],
          button: "Sign in",
        },
        ...(deps.emailEnabled
          ? {
              secondForm: {
                action: `${CONNECT_PATH}/magic`,
                fields: hiddenFields(p),
                intro: "Or get a sign-in link by email.",
                inputs: [
                  { name: "email", label: "Email", type: "email", autocomplete: "username" },
                ],
                button: "Email me a sign-in link",
              },
            }
          : {}),
        // Dashboard design SA10: opens the dashboard in a new tab, so the popup keeps its opener.
        ...(deps.emailEnabled
          ? {
              quietLink: {
                href: `${deps.config.publicUrl}/forgot-password`,
                label: "Forgot password?",
              },
            }
          : {}),
        ...extra,
      },
      status,
    );
  }

  /**
   * Common start of every POST: same-origin, form-encoded, size-limited, the whole form read and
   * the parameters validated before anything else; then the per-address limit.
   */
  async function readPost(
    c: Context,
  ): Promise<
    | { ok: true; form: URLSearchParams; params: Params; project: LoadedProject }
    | { ok: false; response: Response }
  > {
    const origin = c.req.header("origin");
    if (!origin || !own.includes(origin)) {
      return {
        ok: false,
        response: page(
          c,
          {
            title: "Open the sign-in window from the site",
            body: ["This form can only be sent from Overmark's own sign-in window."],
          },
          403,
        ),
      };
    }
    const type = c.req.header("content-type") ?? "";
    if (!/^application\/x-www-form-urlencoded\b/i.test(type)) {
      return { ok: false, response: page(c, INVALID, 415) };
    }
    const form = new URLSearchParams(await c.req.text());
    const params = readParams((name) => form.get(name));
    try {
      deps.limiter.hit("widgetConnectIp", ip(c));
    } catch (error) {
      if (error instanceof ApiError && error.code === "rate_limited") {
        const minutes = Math.max(1, Math.ceil(Number(error.details?.retryAfter ?? 60) / 60));
        return {
          ok: false,
          response: page(
            c,
            {
              title: "Too many attempts",
              body: [`Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`],
            },
            429,
          ),
        };
      }
      throw error;
    }
    if (!params) return { ok: false, response: page(c, INVALID, 400) };
    const project = await loadFor(params);
    if (!project) return { ok: false, response: page(c, INVALID, 400) };
    return { ok: true, form, params, project };
  }

  /** A JSON request to Better Auth as if from our own dashboard, with our client-address header. */
  function authRequest(c: Context, path: string, body: unknown, withCookie: boolean): Request {
    const headers = authHeaders(c, deps.config.trustedProxyHops);
    headers.delete("content-length");
    headers.delete("authorization");
    if (!withCookie) headers.delete("cookie");
    headers.set("content-type", "application/json");
    headers.set("origin", own[0] as string);
    return new Request(new URL(`/api/auth${path}`, own[0]), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }

  function redirect(c: Context, to: string, cookies: string[] = []) {
    const res = c.body(null, 303, {
      Location: to,
      "Cache-Control": "no-store",
      "Referrer-Policy": "same-origin",
    });
    for (const cookie of cookies) res.headers.append("set-cookie", cookie);
    return res;
  }

  app.use(
    `${CONNECT_PATH}/*`,
    bodyLimit({ maxSize: FORM_MAX_BYTES, onError: (c) => page(c, INVALID, 400) }),
  );
  app.use(
    CONNECT_PATH,
    bodyLimit({ maxSize: FORM_MAX_BYTES, onError: (c) => page(c, INVALID, 400) }),
  );

  app.get(CONNECT_PATH, async (c) => {
    const params = readParams((name) => c.req.query(name));
    if (!params) return page(c, INVALID, 400);
    const project = await loadFor(params);
    if (!project) return page(c, INVALID, 400);
    if (c.req.query("sent") === "1" && !(await cookieSession(c))) {
      return page(c, checkEmail(params));
    }
    return pageFor(c, params, project);
  });

  app.post(CONNECT_PATH, async (c) => {
    const read = await readPost(c);
    if (!read.ok) return read.response;
    const { params, project } = read;
    const session = await cookieSession(c);
    if (!session) return signInPage(c, params, project);
    const resolved = await userActor(deps.db, session.user);
    const decision = can(resolved.actor, "project.read", project.resource);
    if (!decision.allowed) return pageFor(c, params, project);
    const by: Caller = {
      billing: deps.config.billing,
      type: "user",
      id: session.user.id,
      label: session.user.email,
      via: decision.via,
      ip: clientIp(c, deps.config.trustedProxyHops),
    };
    let code: string;
    try {
      code = await widgetConnect.approve(deps.db, by, {
        projectId: project.row.id,
        origin: params.origin,
        authSessionId: session.session.id,
        ownOrigins: own,
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === "origin_not_allowed") {
        return page(c, INVALID, 400);
      }
      if (error instanceof ApiError && (error.code === "forbidden" || error.code === "not_found")) {
        return pageFor(c, params, project);
      }
      throw error;
    }
    return page(c, {
      title: "You're signed in",
      body: ["Returning you to the site. You can close this window if it stays open."],
      handoff: { code, state: params.state, origin: params.origin },
    });
  });

  app.post(`${CONNECT_PATH}/sign-in`, async (c) => {
    const read = await readPost(c);
    if (!read.ok) return read.response;
    const { form, params, project } = read;
    const email = (form.get("email") ?? "").trim();
    const password = form.get("password") ?? "";
    const wrong = () =>
      signInPage(c, params, project, { error: "Email or password is wrong." }, 400);
    if (
      !email ||
      email.length > EMAIL_MAX ||
      !password ||
      password.length > PASSWORD_MAX ||
      /\p{Cc}/u.test(email) ||
      password.includes("\u0000")
    ) {
      return wrong();
    }
    let response: Response;
    try {
      response = await deps.auth.handler(
        authRequest(c, "/sign-in/email", { email, password, rememberMe: true }, false),
      );
    } catch (error) {
      deps.logger.warn({ err: withoutStack(error) }, "widget connect sign-in failed");
      return wrong();
    }
    if (response.ok) {
      if (
        deps.config.cloud &&
        response.headers.getSetCookie().some((c) => c.includes("two_factor="))
      )
        return signInPage(
          c,
          params,
          project,
          { error: "Complete two-factor sign-in in the dashboard first, then reopen this window." },
          403,
        );
      return redirect(c, connectUrl(params), response.headers.getSetCookie());
    }
    const body = (await response.json().catch(() => null)) as { code?: string } | null;
    if (body?.code === "EMAIL_NOT_VERIFIED") {
      return signInPage(
        c,
        params,
        project,
        { error: "Confirm your email address first; we sent you a link." },
        403,
      );
    }
    if (response.status === 429) {
      return signInPage(
        c,
        params,
        project,
        { error: "Too many attempts. Try again in a few minutes." },
        429,
      );
    }
    return wrong();
  });

  app.post(`${CONNECT_PATH}/magic`, async (c) => {
    const read = await readPost(c);
    if (!read.ok) return read.response;
    const { form, params } = read;
    if (!deps.emailEnabled) return page(c, INVALID, 400);
    const email = (form.get("email") ?? "").trim();
    if (email && email.length <= EMAIL_MAX && !/\p{Cc}/u.test(email)) {
      try {
        // Whatever Better Auth answers, the page is the same: it must not tell whether the
        // address has an account.
        await deps.auth.handler(authRequest(c, "/sign-in/magic-link", { email }, false));
      } catch (error) {
        deps.logger.warn({ err: withoutStack(error) }, "widget connect magic link failed");
      }
    }
    return page(c, checkEmail(params));
  });

  app.post(`${CONNECT_PATH}/sign-out`, async (c) => {
    const read = await readPost(c);
    if (!read.ok) return read.response;
    let cookies: string[] = [];
    if (c.req.header("cookie")) {
      try {
        const response = await deps.auth.handler(authRequest(c, "/sign-out", {}, true));
        cookies = response.headers.getSetCookie();
      } catch (error) {
        deps.logger.warn({ err: withoutStack(error) }, "widget connect sign-out failed");
      }
    }
    return redirect(c, connectUrl(read.params), cookies);
  });

  /**
   * After a magic link was asked for: this page reloads itself every 5 seconds, and shows the
   * consent page as soon as this browser has a session (the link was opened here).
   */
  function checkEmail(p: Params): PageContent {
    const url = connectUrl(p, { sent: "1" });
    return {
      title: "Check your email",
      body: ["Open the link in this browser, then come back to this window."],
      link: { href: connectUrl(p), label: "Continue" },
      refresh: { seconds: 5, url },
    };
  }
}
