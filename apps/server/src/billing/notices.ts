import { type Db, schema } from "@overmark/db";
import { and, eq, inArray, lte, or } from "drizzle-orm";
import type { Mailer } from "../mail/types";
import { DAY } from "../plans";

const { organizationBilling: billing, billingNotice, member, user, organization } = schema;
/** The short tick expires trials. The daily tick also handles retention. Queue and mark in
 * the same transaction so neither a concurrent tick nor a provider update can double-send. */
export async function trialNotices(
  db: Db,
  mailer: Mailer,
  publicUrl: string,
  adminEmail: string,
  now = new Date(),
  retention = true,
) {
  if (!mailer.enabled) return;
  const due = or(
    and(
      eq(billing.status, "trialing"),
      lte(billing.trialEndsAt, new Date(now.getTime() + 2 * DAY)),
    ),
    retention ? eq(billing.status, "ended") : undefined,
  );
  const rows = await db.select({ id: billing.organizationId }).from(billing).where(due);
  for (const { id } of rows)
    await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(billing)
        .where(and(eq(billing.organizationId, id), due))
        .for("update");
      if (!row) return;
      const end = row.status === "trialing" ? row.trialEndsAt : row.endedAt;
      if (!end) return;
      if (row.status === "trialing" && end <= now)
        await tx
          .update(billing)
          .set({ status: "ended", endedAt: end, updatedAt: now })
          .where(eq(billing.organizationId, id));
      if (row.suspendedAt || (row.overridePlan && (!row.overrideUntil || row.overrideUntil > now)))
        return;
      const effectiveEnd = row.overrideUntil && row.overrideUntil > end ? row.overrideUntil : end;
      const age = (now.getTime() - effectiveEnd.getTime()) / DAY;
      const kind =
        age >= 83
          ? "deletion"
          : age >= 60
            ? "reminder"
            : age < 0
              ? "trial_ending"
              : row.plan
                ? "subscription_ended"
                : row.trialEndsAt
                  ? "trial_ended"
                  : "no_plan";
      const endsAt = effectiveEnd.toISOString();
      const mark = async (notice: string) => {
        const [marked] = await tx
          .insert(billingNotice)
          .values({ organizationId: id, kind: notice, periodKey: endsAt, sentAt: now })
          .onConflictDoNothing()
          .returning();
        return !!marked;
      };
      const notify = await mark(kind);
      const reminder = age >= 110 ? "admin_110" : "admin_90";
      const notifyAdmin = retention && age >= 90 && (await mark(reminder));
      if (!notify && !notifyAdmin) return;
      const [owner] = await tx
        .select({ id: member.userId, name: organization.name })
        .from(member)
        .innerJoin(organization, eq(organization.id, member.organizationId))
        .where(and(eq(member.organizationId, id), eq(member.role, "owner")));
      if (!owner) throw new Error("Missing organization owner");
      if (notifyAdmin) {
        await mailer.send(
          {
            to: adminEmail,
            template: "trial",
            payload: {
              kind: reminder,
              organizationName: owner.name,
              endsAt,
              ended: true,
              url: `${publicUrl}/admin/organizations`,
            },
          },
          tx,
        );
      }
      if (!notify) return;
      const recipients = await tx
        .select({ email: user.email })
        .from(user)
        .where(inArray(user.id, [owner.id, row.billingUserId ?? owner.id]));
      for (const { email } of recipients)
        await mailer.send(
          {
            to: email,
            organizationId: id,
            template: "trial",
            payload: {
              kind,
              organizationName: owner.name,
              url: `${publicUrl}/o/${id}/settings/billing`,
              endsAt,
              ended: age >= 0,
            },
          },
          tx,
        );
    });
}
