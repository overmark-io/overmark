import type { Context } from "hono";
import { type Auth, trustedOrigins } from "../auth/auth";
import { type LinkCapture, linkCapture } from "../auth/signup-binding";
import type { Config } from "../config";
import type { Logger } from "../logger";
import { safeError } from "../safe-error";
import { type PageContent, renderPage } from "./pages";

// Review N4: an emailed link must not change anything on a bare GET. Mail scanners, link
// previews and a second device fetch links before (or instead of) the person; Better Auth's
// own GET endpoints verify the address, may delete the earlier password and sign the fetcher
// in. Here the GET of each such link answers a small confirmation page with a button; only the
// POST from that button (same origin, token in the body, not the URL) hands the request to
// Better Auth, as the GET it expects, with the browser's own cookies.
//
// Covered: /verify-email (account confirmation) and /magic-link/verify (sign-in link). Not
// needed: /reset-password/:token only redirects with the token and changes nothing; the invite
// link is /invite#<token>, whose token never reaches the server on GET.

export const EMAIL_LINK_PATHS = {
  verify: "/api/auth/verify-email",
  magic: "/api/auth/magic-link/verify",
} as const;

type Kind = keyof typeof EMAIL_LINK_PATHS;

const TOKEN_MAX = 4096;
const TOKEN_PATTERN = /^[A-Za-z0-9._~-]+$/;

const PAGES = {
  verify: {
    title: "Confirm your email address",
    body: ["Press the button to confirm this address and finish setting up your account."],
    button: "Confirm email address",
    footnote:
      "Open this link in the browser you signed up in to keep the password you chose. In any other browser the address is still confirmed, and you choose a new password afterwards.",
  },
  magic: {
    title: "Sign in",
    body: ["Press the button to sign in on this device."],
    button: "Sign in",
    footnote: "The link works once. If you did not ask for it, close this page.",
  },
} as const;

export interface EmailLinkDeps {
  auth: Auth;
  config: Pick<Config, "publicUrl" | "nodeEnv">;
  logger: Logger;
  /** Turns the browser's request into the one Better Auth gets (client address header). */
  prepare: (c: Context) => Headers;
}

function page(c: Context, content: PageContent, status: 200 | 400 | 403 = 200) {
  const { html, headers } = renderPage(content);
  return c.body(html, status, headers);
}

const invalidLink = (kind: Kind): PageContent => ({
  title: "This link does not work",
  body: [
    kind === "verify"
      ? "It may have expired (links work for 24 hours) or been used already. Sign in with your email address and password to get a fresh confirmation link."
      : "It may have expired (sign-in links work for 10 minutes) or been used already. Ask for a new sign-in link.",
  ],
});

/** GET: the page with the button. Reads nothing, changes nothing. */
export function emailLinkPage(kind: Kind) {
  return (c: Context) => {
    const token = c.req.query("token") ?? "";
    if (!token || token.length > TOKEN_MAX || !TOKEN_PATTERN.test(token)) {
      return page(c, invalidLink(kind), 400);
    }
    const p = PAGES[kind];
    return page(c, {
      title: p.title,
      body: [...p.body],
      form: { action: EMAIL_LINK_PATHS[kind], fields: { token }, button: p.button },
      footnote: p.footnote,
    });
  };
}

/**
 * POST: the confirmation itself. Same-origin only (the `Origin` header must be our own, which
 * every browser sends on a form POST), then Better Auth's GET endpoint with the token and the
 * browser's cookies; its session cookie is passed on and the result is shown as a page.
 */
export function emailLinkConfirm(kind: Kind, deps: EmailLinkDeps) {
  return async (c: Context) => {
    const origin = c.req.header("origin");
    if (!origin || !trustedOrigins(deps.config).includes(origin)) {
      return page(
        c,
        {
          title: "Open the link from the email",
          body: ["This confirmation can only be sent from the page the emailed link opens."],
        },
        403,
      );
    }
    const type = c.req.header("content-type") ?? "";
    const form = /^application\/x-www-form-urlencoded\b/i.test(type)
      ? new URLSearchParams(await c.req.text())
      : new URLSearchParams();
    const token = form.get("token") ?? "";
    if (!token || token.length > TOKEN_MAX || !TOKEN_PATTERN.test(token)) {
      return page(c, invalidLink(kind), 400);
    }
    const url = new URL(EMAIL_LINK_PATHS[kind], new URL(deps.config.publicUrl).origin);
    url.searchParams.set("token", token);
    const headers = deps.prepare(c);
    headers.delete("content-type");
    headers.delete("content-length");
    headers.delete("origin");
    const capture: LinkCapture = {};
    let response: Response;
    try {
      response = await linkCapture.run(capture, () =>
        deps.auth.handler(new Request(url, { method: "GET", headers })),
      );
    } catch (error) {
      deps.logger.error({ err: withoutStack(error), kind }, "email link confirmation failed");
      return page(
        c,
        { title: "Something went wrong", body: ["Please try the link again in a moment."] },
        400,
      );
    }
    if (!response.ok) return page(c, invalidLink(kind), 400);
    const cookies = response.headers.getSetCookie();
    const signedIn = cookies.some((cookie) => /session_token=[^;]+/.test(cookie));
    const out = page(c, result(kind, capture, signedIn, deps.config.publicUrl));
    for (const cookie of cookies) out.headers.append("set-cookie", cookie);
    return out;
  };
}

function result(
  kind: Kind,
  capture: LinkCapture,
  signedIn: boolean,
  publicUrl: string,
): PageContent {
  const home = { href: `${new URL(publicUrl).origin}/`, label: "Continue" };
  if (kind === "magic") {
    if (capture.passwordRemoved) {
      return {
        title: "You are signed in",
        body: ["This address is now confirmed and you are signed in on this browser."],
        notice: [
          "**The password chosen at sign-up was removed.** The address had not been confirmed, so that password could have been chosen by someone else. Any sessions signed in with it were ended, and the name given at sign-up was reset.",
        ],
        steps: [
          "To sign in with a password again, go to the sign-in page.",
          "Choose **Forgot password** and enter this email address.",
          "Open the link in the email and choose a new password.",
        ],
        link: home,
      };
    }
    return {
      title: "You are signed in",
      body: ["You can close this page or continue."],
      link: home,
    };
  }
  if (!capture.verifiedEmail) {
    return {
      title: "Email address already confirmed",
      body: ["This address was confirmed before. Sign in with your email address and password."],
      link: home,
    };
  }
  if (capture.unprovenRemoved) {
    return {
      title: "Email address confirmed",
      body: [
        `**${capture.verifiedEmail}** is confirmed${signedIn ? " and you are signed in on this browser" : ""}.`,
      ],
      notice: [
        "**The password chosen at sign-up was removed.** This link was opened in a different browser than the one used to sign up, so that password could have been chosen by someone else. Any sessions signed in with it were ended, and the name given at sign-up was reset.",
      ],
      steps: [
        "Go to the sign-in page.",
        "Choose **Forgot password** and enter this email address.",
        "Open the link in the email and choose a new password.",
      ],
      link: home,
    };
  }
  return {
    title: "Email address confirmed",
    body: [
      `**${capture.verifiedEmail}** is confirmed${signedIn ? " and you are signed in" : ""}. Your password is unchanged.`,
    ],
    link: home,
  };
}

/** For the log: never the stack, never a failed statement's parameters. */
export function withoutStack(error: unknown) {
  const { stack: _stack, ...rest } = safeError(error);
  return rest;
}
