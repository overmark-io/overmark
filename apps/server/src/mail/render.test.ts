import { CHECKOUT_CONSENT, CLOUD_TERMS_URL } from "@overmark/shared";
import { describe, expect, it } from "vitest";
import type { DigestModel } from "../notifications/digest-model";
import { type Branding, OVERMARK_BRANDING } from "../services/branding";
import { buttonTextColor } from "./contrast";
import { renderEmail, TEMPLATES } from "./render";
import { SAMPLES } from "./samples";
import type { EmailMessage } from "./types";

const URL_WITH_TOKEN = "https://feedback.example.com/invite#omi_abc&def=1";
const EXPIRES = "2026-11-22T10:00:00.000Z";

const branding: Branding = { brandName: "Acme Studio", color: "#7C3AED", logoUrl: null };

const messages = {
  "signup-alert": { template: "signup-alert", payload: { url: URL_WITH_TOKEN } },
  "organization-invite": {
    template: "organization-invite",
    payload: {
      inviterName: "Ada",
      organizationName: "Acme",
      role: "admin",
      url: URL_WITH_TOKEN,
      expiresAt: EXPIRES,
    },
  },
  "project-invite": {
    template: "project-invite",
    payload: {
      inviterName: "Ada",
      organizationName: "Acme",
      projectName: "Marketing site",
      role: "reporter",
      url: URL_WITH_TOKEN,
      expiresAt: EXPIRES,
    },
  },
  trial: {
    template: "trial",
    payload: {
      organizationName: "Acme",
      url: URL_WITH_TOKEN,
      endsAt: "2026-12-21T00:00:00Z",
      ended: false,
    },
  },
  "subscription-started": {
    template: "subscription-started",
    payload: {
      organizationName: "Acme",
      plan: "studio",
      interval: "year",
      price: { amount: 19000, currency: "usd" },
      isPayer: true,
      renewsAt: "2027-12-21T00:00:00Z",
      consent: { at: "2026-12-21T09:30:00Z", wording: CHECKOUT_CONSENT },
      termsUrl: CLOUD_TERMS_URL,
      url: URL_WITH_TOKEN,
    },
  },
  "renewal-reminder": {
    template: "renewal-reminder",
    payload: {
      organizationName: "Acme",
      plan: "agency",
      price: { amount: 59000, currency: "usd" },
      isPayer: true,
      renewsAt: "2027-01-05T00:00:00Z",
      nextPeriodEnd: "2028-01-05T00:00:00Z",
      termsUrl: CLOUD_TERMS_URL,
      url: URL_WITH_TOKEN,
    },
  },
  "verify-email": { template: "verify-email", payload: { url: URL_WITH_TOKEN } },
  "reset-password": { template: "reset-password", payload: { url: URL_WITH_TOKEN } },
  "magic-link": { template: "magic-link", payload: { url: URL_WITH_TOKEN, expiresInMinutes: 10 } },
  "guest-email-confirm": {
    template: "guest-email-confirm",
    payload: { url: URL_WITH_TOKEN, guestName: "Gina", projectName: "Marketing site" },
  },
} satisfies { [K in Queued]: Extract<EmailMessage, { template: K }> };

/** Templates a queued row names; `notification` is built at send time (its own tests below). */
type Queued = (typeof TEMPLATES)[number];

const subjects: Record<Queued, string> = {
  "signup-alert": "Cloud sign-up limit reached",
  trial: "The trial for Acme ends soon",
  "subscription-started": "Your Studio subscription for Acme has started",
  "renewal-reminder": "Acme: your Agency plan renews on 5 January 2027",
  "organization-invite": "Ada invited you to Acme",
  "project-invite": "Ada invited you to Marketing site",
  "verify-email": "Confirm your email address",
  "reset-password": "Reset your password",
  "magic-link": "Your sign-in link",
  "guest-email-confirm": "Confirm your email for updates on Marketing site",
};

const buttons: Record<Queued, string> = {
  "signup-alert": "Open instance settings",
  trial: "View billing",
  "subscription-started": "Open Billing",
  "renewal-reminder": "Open Billing",
  "organization-invite": "Accept invite",
  "project-invite": "Accept invite",
  "verify-email": "Confirm email",
  "reset-password": "Reset password",
  "magic-link": "Sign in",
  "guest-email-confirm": "Confirm email",
};

/** The `<a>` whose text is the button label. */
function buttonAnchor(html: string, label: string): string {
  const match = new RegExp(`<a [^>]*>${label}</a>`).exec(html);
  if (!match) throw new Error(`no button "${label}"`);
  return match[0];
}

const escapedUrl = URL_WITH_TOKEN.replace(/&/g, "&amp;");

it("outgoing account mail uses the instance mark only in the header", async () => {
  const { html, text } = await renderEmail(
    messages["magic-link"],
    OVERMARK_BRANDING,
    "https://feedback.example.com",
  );
  expect(
    html.match(/<img [^>]*src="https:\/\/feedback\.example\.com\/overmark\.png"/g),
  ).toHaveLength(1);
  expect(html.match(/<img /g)).toHaveLength(1);
  expect(text).not.toContain("overmark.png");
});

describe.each(TEMPLATES)("template %s", (template) => {
  const message = messages[template];

  it("puts the URL on the button, shows brand name, color and the Overmark footer", async () => {
    const { html } = await renderEmail(message, branding);
    const button = buttonAnchor(html, buttons[template]);
    expect(button).toContain(`href="${escapedUrl}"`);
    expect(button).toContain(`color:${buttonTextColor(branding.color)}`);
    expect(html).toContain(`background-color:${branding.color}`);
    expect(html).toContain("Acme Studio");
    expect(html).not.toContain("<img ");
    expect(html).toMatch(/<a href="https:\/\/overmark\.io"[^>]*>Powered by Overmark<\/a>/);
    // The link also appears as text under the button.
    expect(html).toContain(`>${escapedUrl}</a>`);
  });

  it("has a readable text version with the URL and the footer", async () => {
    const { text } = await renderEmail(message, branding);
    expect(text).toContain(URL_WITH_TOKEN);
    expect(text).toMatch(/Powered by Overmark https:\/\/overmark\.io/);
    expect(text).not.toContain("<");
    // The button becomes "Label URL"; the HTML-only fallback sentence and preview are left out.
    expect(text).toContain(`${buttons[template]} ${URL_WITH_TOKEN}`);
    expect(text).not.toContain("If the button does not work");
    expect(text.match(/https:\/\/feedback\.example\.com/g)).toHaveLength(1);
  });

  it("matches the subject of design §9.3", async () => {
    expect((await renderEmail(message, branding)).subject).toBe(subjects[template]);
  });

  it("renders the logo instead of the name when there is one", async () => {
    const { html, text } = await renderEmail(message, {
      ...branding,
      logoUrl: "https://cdn.example.com/logo.png",
    });
    const img = /<img [^>]*>/.exec(html)?.[0] ?? "";
    expect(img).toContain('src="https://cdn.example.com/logo.png"');
    expect(img).toContain('alt="Acme Studio"');
    expect(img).toContain("max-height:40px");
    expect(img).toContain("height:auto");
    expect(img).toContain("max-width:200px");
    expect(text).not.toContain("logo.png");
  });
});

describe("escaping and subjects", () => {
  const evil = '<script>alert("x")</script>';

  it("escapes a name containing <script> in HTML", async () => {
    for (const message of [
      {
        template: "project-invite",
        payload: { ...messages["project-invite"].payload, inviterName: evil, projectName: evil },
      },
    ] satisfies EmailMessage[]) {
      const { html } = await renderEmail(message, { ...branding, brandName: evil });
      expect(html).not.toContain("<script>");
      expect(html).toContain("&lt;script&gt;");
    }
  });

  it("uses the inviter-less subjects and strips line breaks from subjects", async () => {
    const org = await renderEmail(
      {
        template: "organization-invite",
        payload: { ...messages["organization-invite"].payload, inviterName: null },
      },
      branding,
    );
    expect(org.subject).toBe("You're invited to Acme");
    const project = await renderEmail(
      {
        template: "project-invite",
        payload: { ...messages["project-invite"].payload, inviterName: "Eve\r\nBcc: x@y.z" },
      },
      branding,
    );
    expect(project.subject).toBe("Eve Bcc: x@y.z invited you to Marketing site");
  });

  it("states the business terms, consent and renewal in the subscription mails", async () => {
    const started = (await renderEmail(messages["subscription-started"], branding)).text;
    for (const line of [
      "Acme is now on Studio.",
      "Price: $190 per year, plus any tax Polar added at checkout. Polar sends the invoice.",
      "It renews on 21 December 2027 and then every year until you cancel.",
      "We’ll email you at least 14 days before each renewal.",
      `You confirmed at checkout, on 21 December 2026, 09:30 UTC: “${CHECKOUT_CONSENT}”`,
      "Overmark Cloud is sold for business use. The terms are at https://overmark.io/terms.",
      "Questions: support@overmark.io.",
    ])
      expect(started.replace(/\s+/g, " ")).toContain(line);
    const monthly = await renderEmail(
      {
        template: "subscription-started",
        payload: { ...messages["subscription-started"].payload, interval: "month", consent: null },
      },
      branding,
    );
    expect(monthly.text).not.toContain("14 days");
    expect(monthly.text).not.toContain("You confirmed");
    const reminder = (await renderEmail(messages["renewal-reminder"], branding)).text.replace(
      /\s+/g,
      " ",
    );
    expect(reminder).toContain(
      "Polar will charge $590, plus any tax, to the payment method on file. The next period runs to 5 January 2028.",
    );
    expect(reminder).toContain("access continues until 5 January 2027");
    expect(reminder).toContain("choose “Manage payment and invoices” before 5 January 2027.");
  });

  it("quotes Polar's discounted amount and currency, and tells an owner who doesn't pay whom to ask", async () => {
    const flat = async (message: Parameters<typeof renderEmail>[0]) =>
      (await renderEmail(message, branding)).text.replace(/\s+/g, " ");
    const started = await flat({
      template: "subscription-started",
      payload: {
        ...messages["subscription-started"].payload,
        price: { amount: 15250, currency: "eur" },
        isPayer: false,
      },
    });
    expect(started).toContain("Price: €152.50 per year");
    expect(started).not.toContain("Manage payment and invoices");
    expect(started).toContain(
      "To cancel, ask the person who pays for the subscription to do it in Billing, or contact support@overmark.io.",
    );
    const reminder = await flat({
      template: "renewal-reminder",
      payload: {
        ...messages["renewal-reminder"].payload,
        price: { amount: 1000, currency: "jpy" },
        isPayer: false,
      },
    });
    expect(reminder).toContain("Polar will charge ¥1,000, plus any tax");
    expect(reminder).not.toContain("Manage payment and invoices");
    expect(reminder).toContain(
      "ask the person who pays for the subscription to do it in Billing before 5 January 2027, or contact support@overmark.io.",
    );
  });

  it("states the role and expiry in invites", async () => {
    const { text } = await renderEmail(messages["project-invite"], branding);
    expect(text).toContain("as a reporter");
    expect(text).toContain("22 November 2026");
  });
});

// Notifications design §5, §10.1: the notification and guest templates, the footer.

describe("notification emails", () => {
  const sample = (id: keyof typeof SAMPLES) => SAMPLES[id].message;
  const withUrls = (model: DigestModel): DigestModel => ({
    ...model,
    unsubscribeUrl: "https://feedback.example.com/unsubscribe?token=ou1.abc.def",
    manageUrl: model.manageUrl ? "https://feedback.example.com/account/notifications" : null,
  });
  const notification = (id: keyof typeof SAMPLES) => {
    const m = sample(id);
    if (m.template !== "notification") throw new Error("not a notification sample");
    return { template: "notification" as const, payload: withUrls(m.payload) };
  };

  it.each([
    [
      "notification-new-comment",
      `New comment on Marketing site: "The annual toggle on the pricing table doesn't change the…"`,
    ],
    ["notification-reply", "Grace replied on Pricing"],
    ["notification-mention", "Ada mentioned you on Marketing site"],
    ["notification-assigned", "Ada assigned you a comment on Marketing site"],
    ["notification-resolved", "Grace resolved your comment on Marketing site"],
    ["notification-digest", "3 updates on Marketing site"],
    ["notification-reply-guest", "Grace replied on Pricing"],
  ] as const)("%s: subject, branding, footer with unsubscribe", async (id, subject) => {
    const { html, text, subject: got } = await renderEmail(notification(id), branding);
    expect(got).toBe(subject);
    expect(html).toContain("Acme Studio");
    expect(html).not.toContain("<img ");
    expect(html).toContain(`background-color:${branding.color}`);
    expect(html).toMatch(/<a href="https:\/\/overmark\.io"[^>]*>Powered by Overmark<\/a>/);
    expect(html).toMatch(
      /<a href="https:\/\/feedback\.example\.com\/unsubscribe\?token=ou1\.abc\.def"[^>]*>Unsubscribe<\/a>/,
    );
    expect(text).toContain("https://feedback.example.com/unsubscribe?token=ou1.abc.def");
    expect(text).toMatch(/You get this because /);
    const guest = id === "notification-reply-guest";
    expect(html.includes("Manage notifications")).toBe(!guest);
  });

  it("the guest reply has View on site as its button and no dashboard link", async () => {
    const { html } = await renderEmail(notification("notification-reply-guest"), branding);
    expect(buttonAnchor(html, "View on site")).toContain('href="#"');
    expect(html).not.toContain("Open thread");
    expect(html).not.toContain("Open inbox");
  });

  it("a new comment with a screenshot says so and embeds no image", async () => {
    const { html } = await renderEmail(notification("notification-new-comment"), OVERMARK_BRANDING);
    expect(html).toContain("Has a screenshot");
    expect(html.match(/<img /g) ?? []).toHaveLength(0);
  });

  it("escapes names and bodies, keeps line breaks, never links body URLs", async () => {
    const base = notification("notification-reply");
    const thread = base.payload.threads[0] as DigestModel["threads"][number];
    const evil = '<script>alert("x")</script> & \u202Eevil';
    const model: DigestModel = {
      ...base.payload,
      project: { name: evil },
      threads: [
        {
          ...thread,
          lines: [
            {
              ...(thread.lines[0] as DigestModel["threads"][number]["lines"][number]),
              actorName: evil,
              excerpt: `${evil}\nsecond line https://evil.example/phish`,
            },
          ],
        },
      ],
    };
    const { html, text, subject } = await renderEmail(
      { template: "notification", payload: model },
      branding,
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&amp;");
    expect(html).toContain("\u202E");
    expect(html).toMatch(/<br\/?>.*second line/);
    expect(html).not.toMatch(/<a [^>]*href="https:\/\/evil\.example/);
    expect(text).toContain("second line");
    expect(subject).not.toMatch(/[\r\n]/);
  });

  it("the guest confirmation cuts a long guest name (review R9)", async () => {
    const long = `${"Visit example dot com ".repeat(4)}now`;
    const { html, text } = await renderEmail(
      {
        template: "guest-email-confirm",
        payload: { url: URL_WITH_TOKEN, guestName: long, projectName: "Shop" },
      },
      branding,
    );
    expect(html).not.toContain(long);
    expect(text).not.toContain(long);
    expect(html).toMatch(/<strong>[^<]{1,41}…<\/strong>/);
  });

  it("the guest confirmation carries no unsubscribe footer", async () => {
    const { html } = await renderEmail(sample("guest-email-confirm"), branding);
    expect(html).not.toContain("Unsubscribe");
    expect(html).toContain("<strong>Sam</strong>");
  });

  it("transactional templates render exactly as before without a footer", async () => {
    for (const template of TEMPLATES) {
      const { html } = await renderEmail(messages[template], branding);
      expect(html).not.toContain("You get this because");
      expect(html).not.toContain("Unsubscribe");
    }
  });
});
