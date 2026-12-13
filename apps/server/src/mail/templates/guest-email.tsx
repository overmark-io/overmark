import { excerpt } from "../../notifications/digest-model";
import type { Branding } from "../../services/branding";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "./layout";

// The guest address confirmation (notifications design §4.2, §5.2). Transactional: no
// unsubscribe footer. The guest's name is free text sent to an address the guest chose, so it
// is cut to GUEST_NAME_MAX characters (review R9).

export const GUEST_NAME_MAX = 40;

export function GuestEmailConfirm({
  branding,
  url,
  guestName,
  projectName,
}: {
  branding: Branding;
  url: string;
  guestName: string;
  projectName: string;
}) {
  return (
    <EmailLayout branding={branding} preview="Confirm your email to get updates on your comments.">
      <EmailHeading>Confirm your email</EmailHeading>
      <EmailText>
        Someone using the name <strong>{excerpt(guestName, GUEST_NAME_MAX)}</strong> on{" "}
        {projectName} asked for updates about their comments at this address.
      </EmailText>
      <EmailButton href={url} color={branding.color}>
        Confirm email
      </EmailButton>
      <EmailText muted>
        The link works for 24 hours. If this wasn't you, ignore this email.
      </EmailText>
    </EmailLayout>
  );
}
