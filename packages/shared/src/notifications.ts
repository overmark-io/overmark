import { z } from "zod";
import { idSchema } from "./api";

// Notification emails (notifications design §3): the events a person can switch, their settings
// as the API shows them, the body that changes them, and the email preview list (§7).

/** The five events a notification email can be about, in the order the settings show them. */
export const NOTIFICATION_EVENTS = [
  "new_comment",
  "reply",
  "mention",
  "assigned",
  "resolved",
] as const;

export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

/** Projects one `PUT /me/notifications` may change. */
export const MAX_NOTIFICATION_PROJECTS = 200;

/** `GET`/`PUT /api/v1/me/notifications`. */
export interface NotificationSettings {
  /** False when the instance sends no email: nothing is queued, the switches do nothing. */
  emailEnabled: boolean;
  /** Where notifications go: the account's address. */
  email: string;
  /** Master switch: off means no notification email at all (values below are kept). */
  all: boolean;
  events: Record<NotificationEvent, boolean>;
  /**
   * Projects where the person is staff by membership (org owner/admin, project admin or
   * moderator), ≤ 500, by organization then project name. `newComments` is the value in effect;
   * `inherited` true when it comes from `events.new_comment`.
   */
  projects: {
    id: string;
    name: string;
    organizationName: string;
    newComments: boolean;
    inherited: boolean;
  }[];
}

const eventSwitches = z
  .object({
    new_comment: z.boolean(),
    reply: z.boolean(),
    mention: z.boolean(),
    assigned: z.boolean(),
    resolved: z.boolean(),
  })
  .partial()
  .strict();

/** `PUT /api/v1/me/notifications`: only what changes. `newComments: null` = use the default. */
export const notificationSettingsBody = z
  .object({
    all: z.boolean().optional(),
    events: eventSwitches.optional(),
    projects: z
      .array(z.object({ projectId: idSchema, newComments: z.boolean().nullable() }).strict())
      .max(MAX_NOTIFICATION_PROJECTS)
      .optional(),
  })
  .strict();

export type NotificationSettingsBody = z.infer<typeof notificationSettingsBody>;

/** Ids of `GET /organizations/:orgId/email-previews` (§7), in list order. */
export const EMAIL_PREVIEW_IDS = [
  "notification-new-comment",
  "notification-reply",
  "notification-mention",
  "notification-assigned",
  "notification-resolved",
  "notification-digest",
  "notification-reply-guest",
  "billing-trial_ending",
  "billing-trial_ended",
  "billing-subscription_ended",
  "billing-reminder",
  "billing-deletion",
  "billing-subscription_started",
  "billing-renewal_reminder",

  "organization-invite",
  "project-invite",
  "guest-email-confirm",
  "verify-email",
  "reset-password",
  "magic-link",
] as const;

export type EmailPreviewId = (typeof EMAIL_PREVIEW_IDS)[number];

/** `GET /organizations/:orgId/email-previews?projectId=`. */
export interface EmailPreviewList {
  templates: { id: EmailPreviewId; label: string; subject: string; fromName: string }[];
}

export const emailPreviewQuery = z.object({ projectId: idSchema.optional() }).strict();
