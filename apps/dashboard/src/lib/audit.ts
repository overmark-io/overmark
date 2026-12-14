import type { AuditEntry } from "@overmark/shared/types";

// Audit entries as sentences (dashboard design §5.3): "<who> <what>". Unknown actions are shown
// as the raw action text (in monospace by the screen). Everything here is text.

const ACTIONS: Record<string, string> = {
  "apikey.create": "created an API key",
  "apikey.delete": "deleted an API key",
  "comment.delete": "deleted a comment",
  "comment.edit": "edited a comment",
  "guest.create": "joined as a guest",
  "guest.revoke": "revoked a guest",
  "instance.access": "viewed this organization",
  "instance.billing.complimentary": "granted a complimentary plan",
  "instance.billing.extend": "extended the trial",
  "instance.billing.suspend": "suspended the organization",
  "instance.billing.resume": "lifted the suspension",
  "instance.claim": "became the instance admin",
  "instance.settings.update": "changed instance settings",
  "instance.transfer": "transferred the instance admin role",
  "invite.accept": "accepted an invite",
  "invite.create": "created an invite",
  "invite.revoke": "revoked an invite",
  "member.remove": "removed a member",
  "org.branding": "changed branding",
  "org.create": "created the organization",
  "org.delete": "deleted the organization",
  "org.transfer": "transferred ownership",
  "org.update": "changed the organization’s name",
  "project.create": "created a project",
  "project.delete": "deleted a project",
  "project.settings": "changed project settings",
  "project_member.remove": "removed someone from a project",
  "project_member.update": "changed a project role",
  "reply.delete": "deleted a reply",
  "reply.edit": "edited a reply",
  "webhook.create": "added a webhook",
  "webhook.delete": "deleted a webhook",
  "webhook.disable": "turned off a failing webhook",
  "webhook.secret_reveal": "revealed a webhook secret",
  "webhook.secret_rotate": "rotated a webhook secret",
  "webhook.update": "changed a webhook",
  "widget.connect": "signed in to the widget on a site",
};

/** The sentence for an action, or null when the dashboard has no words for it. */
export function auditSentence(entry: Pick<AuditEntry, "action" | "meta">): string | null {
  if (entry.action === "member.remove" && entry.meta.self === true) return "left the organization";
  if (entry.action === "project_member.remove" && entry.meta.self === true) {
    return "left a project";
  }
  return ACTIONS[entry.action] ?? null;
}

const TARGETS: Record<string, string> = {
  api_key: "API key",
  comment: "Comment",
  guest: "Guest",
  invite: "Invite",
  organization: "Organization",
  project: "Project",
  reply: "Reply",
  user: "Person",
  webhook: "Webhook",
};

export function targetWord(targetType: string | null): string {
  if (!targetType) return "—";
  return TARGETS[targetType] ?? targetType;
}

export function actorChip(entry: Pick<AuditEntry, "actorType">): string | null {
  switch (entry.actorType) {
    case "api_key":
      return "API key";
    case "guest":
      return "Guest";
    case "system":
      return "System";
    default:
      return null;
  }
}

/** `meta` as label–value rows; nested values as JSON text (never markup). */
export function metaRows(
  meta: Record<string, unknown>,
): { key: string; value: string; block: boolean }[] {
  return Object.entries(meta).map(([key, value]) => {
    if (value !== null && typeof value === "object") {
      return { key, value: JSON.stringify(value, null, 2), block: true };
    }
    return { key, value: value === null ? "null" : String(value), block: false };
  });
}
