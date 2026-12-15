import type { DbOrTx } from "@overmark/db";
import type { DigestModel } from "../notifications/digest-model";

import type {
  RenewalReminderPayload,
  SubscriptionStartedPayload,
  TrialPayload,
} from "./templates/billing";
export type EmailMessage =
  | { template: "signup-alert"; payload: { url: string } }
  | { template: "trial"; payload: TrialPayload }
  | { template: "subscription-started"; payload: SubscriptionStartedPayload }
  | { template: "renewal-reminder"; payload: RenewalReminderPayload }
  | {
      template: "organization-invite";
      payload: {
        inviterName: string | null;
        organizationName: string;
        role: "admin";
        url: string;
        expiresAt: string;
      };
    }
  | {
      template: "project-invite";
      payload: {
        inviterName: string | null;
        organizationName: string;
        projectName: string;
        role: "admin" | "moderator" | "reporter";
        url: string;
        expiresAt: string;
      };
    }
  | { template: "verify-email"; payload: { url: string } }
  | { template: "reset-password"; payload: { url: string } }
  | { template: "magic-link"; payload: { url: string; expiresInMinutes: number } }
  | {
      template: "guest-email-confirm";
      payload: { url: string; guestName: string; projectName: string };
    }
  /**
   * Built at send time by the digest builder (notifications design §2.3) and never queued with
   * content: its outbox rows carry `payload {}` and `kind = 'notification'`.
   */
  | { template: "notification"; payload: DigestModel };

export type OutgoingEmail = EmailMessage & {
  to: string;
  organizationId?: string | null;
  projectId?: string | null;
};

export interface Mailer {
  readonly enabled: boolean;
  /**
   * Queues the message in `email_outbox` (inside `tx` when given); never sends during a request.
   * Resolves `{ queued: false }` when email is off.
   */
  send(message: OutgoingEmail, tx?: DbOrTx): Promise<{ queued: boolean }>;
}

/** Used when SMTP is not configured: every email feature is off and nothing is queued. */
export const disabledMailer: Mailer = {
  enabled: false,
  send: async () => ({ queued: false }),
};
