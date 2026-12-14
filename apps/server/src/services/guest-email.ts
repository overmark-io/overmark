import { type Db, type DbOrTx, newId, schema } from "@overmark/db";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { publicGuestAdmitted } from "../auth/actor";
import type { Config } from "../config";
import type { Mailer } from "../mail/types";
import { assertWritable } from "../plans";
import { generateToken, hashToken } from "../tokens";

// A confirmed address on a guest (notifications design §4): the widget asks for a one-time code
// (`omx_`, 10 minutes) that opens the server page; the page emails a confirmation link (`ome_`,
// 24 hours); its POST sets the address. No account is created; the guest's comments, token and
// rights stay as they are. Only the owner export includes confirmed addresses.

const { guestEmailRequest, project, projectGuest } = schema;

export const CODE_MINUTES = 10;
export const CONFIRM_HOURS = 24;

/** Step 1: a code for the page, for a guest the caller has already resolved. */
export async function createCode(
  db: Db,
  guestId: string,
  billingOrg: false | { id: string; context: Config["billing"] },
): Promise<string> {
  if (!billingOrg) return issueCode(db, guestId);
  return db.transaction(async (tx) => {
    await assertWritable(tx, billingOrg.id, "project.share", billingOrg.context);
    return issueCode(tx, guestId);
  });
}
async function issueCode(db: DbOrTx, guestId: string) {
  const code = generateToken("omx_");
  await db.insert(guestEmailRequest).values({
    id: newId(),
    guestId,
    kind: "code",
    tokenHash: hashToken(code),
    expiresAt: sql`now() + make_interval(mins => ${CODE_MINUTES})`,
  });
  return code;
}

export interface GuestState {
  guestId: string;
  guestName: string;
  projectId: string;
  organizationId: string;
  projectName: string;
  /** The confirmed address, for the page's "Updates go to a•••@x.com". */
  confirmedEmail: string | null;
}

/** A request row that is unused, unexpired, of `kind`, for a guest that still counts. */
async function findUsable(db: Db, token: string, kind: "code" | "confirm") {
  const [row] = await db
    .select({
      id: guestEmailRequest.id,
      email: guestEmailRequest.email,
      guestId: projectGuest.id,
      guestName: projectGuest.name,
      selfRegistered: projectGuest.selfRegistered,
      confirmedEmail: projectGuest.email,
      verifiedAt: projectGuest.emailVerifiedAt,
      projectId: project.id,
      organizationId: project.organizationId,
      projectName: project.name,
      settings: project.settings,
    })
    .from(guestEmailRequest)
    .innerJoin(projectGuest, eq(projectGuest.id, guestEmailRequest.guestId))
    .innerJoin(project, eq(project.id, projectGuest.projectId))
    .where(
      and(
        eq(guestEmailRequest.tokenHash, hashToken(token)),
        eq(guestEmailRequest.kind, kind),
        isNull(guestEmailRequest.usedAt),
        gt(guestEmailRequest.expiresAt, sql`now()`),
        isNull(projectGuest.revokedAt),
      ),
    );
  if (!row || !publicGuestAdmitted(row.selfRegistered, row.settings)) return null;
  return row;
}

const stateOf = (row: NonNullable<Awaited<ReturnType<typeof findUsable>>>): GuestState => ({
  guestId: row.guestId,
  guestName: row.guestName,
  projectId: row.projectId,
  organizationId: row.organizationId,
  projectName: row.projectName,
  confirmedEmail: row.verifiedAt ? row.confirmedEmail : null,
});

/** Step 2 (GET): what the page shows for a code; changes nothing. Null: the code doesn't work. */
export async function peekCode(db: Db, code: string): Promise<GuestState | null> {
  const row = await findUsable(db, code, "code");
  return row ? stateOf(row) : null;
}

/** Step 4 (GET): the confirmation page's facts; changes nothing. */
export async function peekConfirm(
  db: Db,
  token: string,
): Promise<(GuestState & { email: string }) | null> {
  const row = await findUsable(db, token, "confirm");
  return row?.email ? { ...stateOf(row), email: row.email } : null;
}

/**
 * Locks the request row `FOR UPDATE`, then the guest row `FOR SHARE` joined to its project (as
 * `recheck`'s guest branch), and checks again that both still count. Null when not.
 */
async function lockUsable(
  tx: Parameters<Parameters<Db["transaction"]>[0]>[0],
  token: string,
  kind: "code" | "confirm",
) {
  const [req] = await tx
    .select({
      id: guestEmailRequest.id,
      guestId: guestEmailRequest.guestId,
      email: guestEmailRequest.email,
    })
    .from(guestEmailRequest)
    .where(
      and(
        eq(guestEmailRequest.tokenHash, hashToken(token)),
        eq(guestEmailRequest.kind, kind),
        isNull(guestEmailRequest.usedAt),
        gt(guestEmailRequest.expiresAt, sql`now()`),
      ),
    )
    .for("update");
  if (!req) return null;
  const [guest] = await tx
    .select({
      id: projectGuest.id,
      name: projectGuest.name,
      selfRegistered: projectGuest.selfRegistered,
      projectId: project.id,
      organizationId: project.organizationId,
      projectName: project.name,
      settings: project.settings,
    })
    .from(projectGuest)
    .innerJoin(project, eq(project.id, projectGuest.projectId))
    .where(and(eq(projectGuest.id, req.guestId), isNull(projectGuest.revokedAt)))
    .for("share", { of: projectGuest });
  if (!guest || !publicGuestAdmitted(guest.selfRegistered, guest.settings)) return null;
  return { req, guest };
}

/**
 * Step 3 (POST): uses the code once and emails a confirmation link to `email`, branded for the
 * project. False when the code doesn't work. With email off nothing is sent (the page says so).
 */
export async function requestConfirmation(
  deps: { db: Db; mailer: Mailer; publicUrl: string; billing: Config["billing"] },
  code: string,
  email: string,
): Promise<boolean> {
  return deps.db.transaction(async (tx) => {
    const locked = await lockUsable(tx, code, "code");
    if (!locked) return false;
    if (deps.billing)
      await assertWritable(tx, locked.guest.organizationId, "project.share", deps.billing);
    await tx
      .update(guestEmailRequest)
      .set({ usedAt: sql`now()` })
      .where(eq(guestEmailRequest.id, locked.req.id));
    const token = generateToken("ome_");
    await tx.insert(guestEmailRequest).values({
      id: newId(),
      guestId: locked.guest.id,
      kind: "confirm",
      tokenHash: hashToken(token),
      email,
      expiresAt: sql`now() + make_interval(hours => ${CONFIRM_HOURS})`,
    });
    await deps.mailer.send(
      {
        template: "guest-email-confirm",
        to: email,
        organizationId: locked.guest.organizationId,
        projectId: locked.guest.projectId,
        payload: {
          url: `${deps.publicUrl}/guest/email/confirm?token=${token}`,
          guestName: locked.guest.name,
          projectName: locked.guest.projectName,
        },
      },
      tx,
    );
    return true;
  });
}

/** Step 5 (POST): sets the confirmed address and turns notifications on. Null: doesn't work. */
export async function confirm(
  db: Db,
  token: string,
  billing: Config["billing"],
): Promise<{ email: string } | null> {
  return db.transaction(async (tx) => {
    const locked = await lockUsable(tx, token, "confirm");
    if (!locked?.req.email) return null;
    if (billing) await assertWritable(tx, locked.guest.organizationId, "project.share", billing);
    await tx
      .update(guestEmailRequest)
      .set({ usedAt: sql`now()` })
      .where(eq(guestEmailRequest.id, locked.req.id));
    // The guest's other confirmation links die with this one, so an older link opened later
    // cannot replace the address just confirmed (review R8).
    await tx
      .update(guestEmailRequest)
      .set({ usedAt: sql`now()` })
      .where(
        and(
          eq(guestEmailRequest.guestId, locked.guest.id),
          eq(guestEmailRequest.kind, "confirm"),
          isNull(guestEmailRequest.usedAt),
        ),
      );
    await tx
      .update(projectGuest)
      .set({ email: locked.req.email, emailVerifiedAt: sql`now()`, emailNotify: true })
      .where(eq(projectGuest.id, locked.guest.id));
    return { email: locked.req.email };
  });
}
