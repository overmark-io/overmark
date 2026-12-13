import type { DbOrTx } from "@overmark/db";
import type { Config } from "../config";
import type { Mailer } from "./types";

// What part C's invite service calls after inserting an email invite (design §6.2). The token
// goes into the URL fragment so it never reaches a server or proxy log (§6.1).

export type InviteEmail =
  | {
      scope: "organization";
      organizationId: string;
      organizationName: string;
      role: "admin";
    }
  | {
      scope: "project";
      organizationId: string;
      organizationName: string;
      projectId: string;
      projectName: string;
      role: "admin" | "moderator" | "reporter";
    };

/** `${PUBLIC_URL}/invite#<token>`. */
export function inviteUrl(config: Pick<Config, "publicUrl">, token: string): string {
  return `${config.publicUrl}/invite#${token}`;
}

/**
 * Queues the invitation in the caller's transaction, branded for the organization or project.
 * Resolves `{ queued: false }` when email is off: the caller then sets `emailed = false` and
 * returns the link to copy instead.
 */
export function sendInviteEmail(
  deps: { mailer: Mailer; config: Pick<Config, "publicUrl"> },
  tx: DbOrTx | undefined,
  invite: InviteEmail & {
    to: string;
    /** The clear `omi_…` token; it only ever leaves through this email. */
    token: string;
    inviterName: string | null;
    expiresAt: Date;
  },
): Promise<{ queued: boolean }> {
  const url = inviteUrl(deps.config, invite.token);
  const expiresAt = invite.expiresAt.toISOString();
  const inviterName = invite.inviterName?.trim() || null;
  if (invite.scope === "organization") {
    return deps.mailer.send(
      {
        to: invite.to,
        organizationId: invite.organizationId,
        template: "organization-invite",
        payload: {
          inviterName,
          organizationName: invite.organizationName,
          role: invite.role,
          url,
          expiresAt,
        },
      },
      tx,
    );
  }
  return deps.mailer.send(
    {
      to: invite.to,
      organizationId: invite.organizationId,
      projectId: invite.projectId,
      template: "project-invite",
      payload: {
        inviterName,
        organizationName: invite.organizationName,
        projectName: invite.projectName,
        role: invite.role,
        url,
        expiresAt,
      },
    },
    tx,
  );
}
