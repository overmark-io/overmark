import { CHECKOUT_CONSENT, CLOUD_TERMS_URL, type EmailPreviewId } from "@overmark/shared";
import type { DigestModel, DigestThread } from "../notifications/digest-model";
import type { EmailMessage } from "./types";

// Sample emails for the preview (notifications design §7) and the template tests: fixed names,
// "/pricing", no real comment, links pointing to `#`.

const AT = "2026-11-26T14:02:00.000Z";
const LATER = "2026-11-26T14:09:00.000Z";

const page = {
  title: "Pricing",
  display: "example.com/pricing",
  siteUrl: "#",
};

const thread = (
  reason: DigestThread["lines"][number]["reason"],
  overrides: Partial<DigestThread> = {},
): DigestThread => ({
  commentId: "sample-thread",
  status: reason === "resolved" ? "resolved" : "open",
  topic: "The annual toggle on the pricing table doesn't change the prices.",
  page,
  dashboardUrl: "#",
  hasScreenshot: reason === "new_comment",
  lines: [
    {
      reason,
      actorName: reason === "reply" || reason === "resolved" ? "Grace" : "Ada",
      at: AT,
      excerpt:
        reason === "reply"
          ? "Good catch. The toggle only updates the monthly column; fixing it today."
          : reason === "mention"
            ? "@Sam could you check the copy here before we ship?"
            : "The annual toggle on the pricing table doesn't change the prices.",
    },
  ],
  ...overrides,
});

const notification = (
  threads: DigestThread[],
  kind: "user" | "guest" = "user",
  more = 0,
): DigestModel => ({
  recipient: { kind },
  project: { name: "Marketing site" },
  threads,
  more,
  unsubscribeUrl: "#",
  manageUrl: kind === "user" ? "#" : null,
  inboxUrl: kind === "user" ? "#" : null,
});

/** The sample message of each preview id, in list order, with its list label. */
export const SAMPLES: Record<EmailPreviewId, { label: string; message: EmailMessage }> = {
  "notification-new-comment": {
    label: "New comment",
    message: { template: "notification", payload: notification([thread("new_comment")]) },
  },
  "notification-reply": {
    label: "Reply",
    message: { template: "notification", payload: notification([thread("reply")]) },
  },
  "notification-mention": {
    label: "Mention",
    message: { template: "notification", payload: notification([thread("mention")]) },
  },
  "notification-assigned": {
    label: "Assigned",
    message: { template: "notification", payload: notification([thread("assigned")]) },
  },
  "notification-resolved": {
    label: "Resolved",
    message: { template: "notification", payload: notification([thread("resolved")]) },
  },
  "notification-digest": {
    label: "Digest",
    message: {
      template: "notification",
      payload: notification([
        {
          ...thread("reply"),
          lines: [
            ...thread("reply").lines,
            {
              reason: "reply",
              actorName: "Ada",
              at: LATER,
              excerpt: "Thanks! Can you also check the yearly discount badge?",
            },
          ],
        },
        thread("new_comment", {
          commentId: "sample-thread-2",
          page: { title: "Checkout", display: "example.com/checkout", siteUrl: "#" },
          lines: [
            {
              reason: "new_comment",
              actorName: "Sam",
              at: LATER,
              excerpt: "The coupon field cuts off long codes on mobile.",
            },
          ],
        }),
      ]),
    },
  },
  "notification-reply-guest": {
    label: "Reply (guest)",
    message: {
      template: "notification",
      payload: notification([{ ...thread("reply"), dashboardUrl: null }], "guest"),
    },
  },
  "billing-trial_ending": {
    label: "Trial ending",
    message: {
      template: "trial",
      payload: {
        kind: "trial_ending",
        organizationName: "Acme",
        url: "#",
        endsAt: AT,
        ended: false,
      },
    },
  },
  "billing-trial_ended": {
    label: "Trial ended",
    message: {
      template: "trial",
      payload: { kind: "trial_ended", organizationName: "Acme", url: "#", endsAt: AT, ended: true },
    },
  },
  "billing-subscription_ended": {
    label: "Subscription ended",
    message: {
      template: "trial",
      payload: {
        kind: "subscription_ended",
        organizationName: "Acme",
        url: "#",
        endsAt: AT,
        ended: true,
      },
    },
  },
  "billing-reminder": {
    label: "Read-only reminder",
    message: {
      template: "trial",
      payload: { kind: "reminder", organizationName: "Acme", url: "#", endsAt: AT, ended: true },
    },
  },
  "billing-deletion": {
    label: "Deletion notice",
    message: {
      template: "trial",
      payload: { kind: "deletion", organizationName: "Acme", url: "#", endsAt: AT, ended: true },
    },
  },
  "billing-subscription_started": {
    label: "Subscription started",
    message: {
      template: "subscription-started",
      payload: {
        organizationName: "Acme",
        plan: "studio",
        interval: "year",
        price: { amount: 19000, currency: "usd" },
        isPayer: true,
        renewsAt: "2027-11-26T14:02:00.000Z",
        consent: {
          at: AT,
          wording: CHECKOUT_CONSENT,
        },
        termsUrl: CLOUD_TERMS_URL,
        url: "#",
      },
    },
  },
  "billing-renewal_reminder": {
    label: "Yearly renewal reminder",
    message: {
      template: "renewal-reminder",
      payload: {
        organizationName: "Acme",
        plan: "studio",
        price: { amount: 19000, currency: "usd" },
        isPayer: true,
        renewsAt: "2026-12-10T14:02:00.000Z",
        nextPeriodEnd: "2027-12-10T14:02:00.000Z",
        termsUrl: CLOUD_TERMS_URL,
        url: "#",
      },
    },
  },
  "organization-invite": {
    label: "Organization invite",
    message: {
      template: "organization-invite",
      payload: {
        inviterName: "Ada",
        organizationName: "Acme",
        role: "admin",
        url: "#",
        expiresAt: "2026-12-03T10:00:00.000Z",
      },
    },
  },
  "project-invite": {
    label: "Project invite",
    message: {
      template: "project-invite",
      payload: {
        inviterName: "Ada",
        organizationName: "Acme",
        projectName: "Marketing site",
        role: "reporter",
        url: "#",
        expiresAt: "2026-12-03T10:00:00.000Z",
      },
    },
  },
  "guest-email-confirm": {
    label: "Guest email confirmation",
    message: {
      template: "guest-email-confirm",
      payload: { url: "#", guestName: "Sam", projectName: "Marketing site" },
    },
  },
  "verify-email": {
    label: "Confirm email address",
    message: { template: "verify-email", payload: { url: "#" } },
  },
  "reset-password": {
    label: "Reset password",
    message: { template: "reset-password", payload: { url: "#" } },
  },
  "magic-link": {
    label: "Sign-in link",
    message: { template: "magic-link", payload: { url: "#", expiresInMinutes: 10 } },
  },
};

/** Account emails are sent with Overmark's own branding, so the preview shows that. */
export const ACCOUNT_PREVIEWS: ReadonlySet<EmailPreviewId> = new Set([
  "verify-email",
  "reset-password",
  "magic-link",
]);
