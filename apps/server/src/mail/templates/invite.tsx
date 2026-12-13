import type { Branding } from "../../services/branding";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "./layout";

const ROLE_LABELS = {
  admin: "an admin",
  moderator: "a moderator",
  reporter: "a reporter",
} as const;

/** "22 November 2026" in UTC; recipients are anywhere, so no time of day. */
export function formatExpiry(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export function OrganizationInvite({
  branding,
  inviterName,
  organizationName,
  role,
  url,
  expiresAt,
}: {
  branding: Branding;
  inviterName: string | null;
  organizationName: string;
  role: "admin";
  url: string;
  expiresAt: string;
}) {
  const who = inviterName ? `${inviterName} invited you` : "You're invited";
  return (
    <EmailLayout branding={branding} preview={`${who} to ${organizationName}.`}>
      <EmailHeading>Join {organizationName}</EmailHeading>
      <EmailText>
        {who} to join <strong>{organizationName}</strong> as {ROLE_LABELS[role]}. Admins manage the
        organization's projects, people and settings.
      </EmailText>
      <EmailButton href={url} color={branding.color}>
        Accept invite
      </EmailButton>
      <EmailText muted>
        The invite expires on {formatExpiry(expiresAt)}. If you did not expect it, you can ignore
        this email.
      </EmailText>
    </EmailLayout>
  );
}

export function ProjectInvite({
  branding,
  inviterName,
  organizationName,
  projectName,
  role,
  url,
  expiresAt,
}: {
  branding: Branding;
  inviterName: string | null;
  organizationName: string;
  projectName: string;
  role: "admin" | "moderator" | "reporter";
  url: string;
  expiresAt: string;
}) {
  const who = inviterName ? `${inviterName} invited you` : "You're invited";
  return (
    <EmailLayout branding={branding} preview={`${who} to give feedback on ${projectName}.`}>
      <EmailHeading>Join {projectName}</EmailHeading>
      <EmailText>
        {who} to <strong>{projectName}</strong> ({organizationName}) as {ROLE_LABELS[role]}.
        {role === "reporter"
          ? " Leave comments right on the website, pinned to what you're talking about."
          : " Review and manage the feedback left on the website."}
      </EmailText>
      <EmailButton href={url} color={branding.color}>
        Accept invite
      </EmailButton>
      <EmailText muted>
        The invite expires on {formatExpiry(expiresAt)}. If you did not expect it, you can ignore
        this email.
      </EmailText>
    </EmailLayout>
  );
}
