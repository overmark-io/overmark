import { render } from "@react-email/render";
import { createElement, type ReactElement } from "react";
import type { Branding } from "../services/branding";
import { MagicLink, ResetPassword, SignupAlert, VerifyEmail } from "./templates/account";
import {
  RenewalReminder,
  renewalReminderSubject,
  SubscriptionStarted,
  subscriptionStartedSubject,
  TrialNotice,
  trialSubject,
} from "./templates/billing";
import { GuestEmailConfirm } from "./templates/guest-email";
import { OrganizationInvite, ProjectInvite } from "./templates/invite";
import { MailOrigin } from "./templates/layout";
import { Notification, notificationSubject } from "./templates/notification";
import type { EmailMessage } from "./types";

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

/** Templates a queued row may name; `notification` rows are built by `prepare` instead. */
export const TEMPLATES = [
  "signup-alert",
  "trial",
  "subscription-started",
  "renewal-reminder",
  "organization-invite",
  "project-invite",
  "verify-email",
  "reset-password",
  "magic-link",
  "guest-email-confirm",
] as const satisfies readonly EmailMessage["template"][];

function build(message: EmailMessage, branding: Branding): { subject: string; el: ReactElement } {
  switch (message.template) {
    case "organization-invite": {
      const p = message.payload;
      return {
        subject: p.inviterName
          ? `${p.inviterName} invited you to ${p.organizationName}`
          : `You're invited to ${p.organizationName}`,
        el: createElement(OrganizationInvite, { branding, ...p }),
      };
    }
    case "project-invite": {
      const p = message.payload;
      return {
        subject: p.inviterName
          ? `${p.inviterName} invited you to ${p.projectName}`
          : `You're invited to ${p.projectName}`,
        el: createElement(ProjectInvite, { branding, ...p }),
      };
    }
    case "signup-alert":
      return {
        subject: "Cloud sign-up limit reached",
        el: createElement(SignupAlert, { branding, ...message.payload }),
      };
    case "trial":
      return {
        subject: trialSubject(message.payload),
        el: createElement(TrialNotice, { branding, ...message.payload }),
      };
    case "subscription-started":
      return {
        subject: subscriptionStartedSubject(message.payload),
        el: createElement(SubscriptionStarted, { branding, ...message.payload }),
      };
    case "renewal-reminder":
      return {
        subject: renewalReminderSubject(message.payload),
        el: createElement(RenewalReminder, { branding, ...message.payload }),
      };
    case "verify-email":
      return {
        subject: "Confirm your email address",
        el: createElement(VerifyEmail, { branding, ...message.payload }),
      };
    case "reset-password":
      return {
        subject: "Reset your password",
        el: createElement(ResetPassword, { branding, ...message.payload }),
      };
    case "magic-link":
      return {
        subject: "Your sign-in link",
        el: createElement(MagicLink, { branding, ...message.payload }),
      };
    case "guest-email-confirm":
      return {
        subject: `Confirm your email for updates on ${message.payload.projectName}`,
        el: createElement(GuestEmailConfirm, { branding, ...message.payload }),
      };
    case "notification":
      return {
        subject: notificationSubject(message.payload),
        el: createElement(Notification, { branding, model: message.payload }),
      };
  }
}

// Headings in sentence case, not html-to-text's default upper case.
const TEXT_OPTIONS = {
  selectors: [{ selector: "h1", options: { uppercase: false } }],
};

/** HTML and plain text from the same component; the subject from the payload (design §9.3). */
export async function renderEmail(
  message: EmailMessage,
  branding: Branding,
  publicUrl?: string,
): Promise<RenderedEmail> {
  const { subject, el: template } = build(message, branding);
  // Dashboard previews use relative URLs; outgoing mail needs an absolute URL.
  const el = createElement(
    MailOrigin,
    { value: publicUrl ? new URL(publicUrl).origin : "" },
    template,
  );
  const [html, text] = await Promise.all([
    render(el),
    render(el, { plainText: true, htmlToTextOptions: TEXT_OPTIONS }),
  ]);
  // Subjects are a header: no line breaks, whatever a name contains.
  return { subject: subject.replace(/\s+/g, " ").trim(), html, text };
}

/** From header parts; Nodemailer quotes and encodes the name. */
export function fromHeader(brandName: string, address: string): { name: string; address: string } {
  return { name: brandName.replace(/[\r\n]+/g, " ").trim(), address };
}
