import type { Branding } from "../../services/branding";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "./layout";

export interface TrialPayload {
  organizationName: string;
  url: string;
  endsAt: string;
  ended: boolean;
  kind?:
    | "admin_90"
    | "admin_110"
    | "trial_ending"
    | "trial_ended"
    | "subscription_ended"
    | "reminder"
    | "deletion"
    | "no_plan";
}
export function trialSubject(p: TrialPayload) {
  switch (p.kind) {
    case "admin_90":
    case "admin_110":
      return `Review organization for deletion (day ${p.kind === "admin_90" ? 90 : 110})`;
    case "subscription_ended":
      return `The subscription for ${p.organizationName} has ended`;
    case "reminder":
    case "no_plan":
      return `${p.organizationName} is read-only`;
    case "deletion":
      return `Deletion notice for ${p.organizationName}`;
    default:
      return p.ended
        ? `The trial for ${p.organizationName} has ended`
        : `The trial for ${p.organizationName} ends soon`;
  }
}
export function TrialNotice({ branding, ...p }: TrialPayload & { branding: Branding }) {
  const subject = trialSubject(p);
  const end = new Date(p.endsAt);
  if (p.kind === "admin_90" || p.kind === "admin_110") {
    const due = new Date(end.getTime() + 120 * 86400000).toUTCString();
    return (
      <EmailLayout branding={branding} preview={subject}>
        <EmailHeading>{subject}</EmailHeading>
        <EmailText>
          Access ended for organization {p.organizationName} on {end.toUTCString()}. Check its
          current billing status and any holds before deleting it. Deletion is due by {due}.
        </EmailText>
        <EmailButton href={p.url} color={branding.color}>
          Review organizations
        </EmailButton>
      </EmailLayout>
    );
  }
  const deadline = new Date(end.getTime() + 90 * 86400000).toUTCString();
  return (
    <EmailLayout branding={branding} preview={subject}>
      <EmailHeading>{subject}</EmailHeading>
      <EmailText>
        {p.ended
          ? `${p.organizationName} is read-only. You can still read, export and delete your data.`
          : `Your trial ends on ${end.toUTCString()}. After that, ${p.organizationName} will be read-only.`}
      </EmailText>
      {p.ended && (
        <EmailText>
          Unless you subscribe, we’ll delete the organization and its screenshots between 90 and 120
          days after access ended. Export anything you need before {deadline}.
        </EmailText>
      )}
      <EmailText>
        The owner can choose a plan to {p.ended ? "resume" : "keep"} posting feedback and uploading
        screenshots.
      </EmailText>
      <EmailButton href={p.url} color={branding.color}>
        View billing
      </EmailButton>
    </EmailLayout>
  );
}
