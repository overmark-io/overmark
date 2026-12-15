import { type DbOrTx, schema } from "@overmark/db";
import { ApiError, CHECKOUT_CONSENT } from "@overmark/shared";
import { and, count, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { parseQuery, pathId, type V1Env, type Who, who, write } from "../http/middleware";
import type { V1Deps } from "../http/v1";
import { authorize } from "../permissions/authorize";
import { recheck } from "../permissions/recheck";
import { type BillingRow, billingRow, entitlement, type Limits, PLAN_LIMITS } from "../plans";
import { loadOrganization, projectAccess } from "../services/access";
import { termsUrl } from "./notices";
import type { Polar } from "./polar";
import { checkoutLookup } from "./reconcile";
import { applySubscription, live } from "./state";

const { project, attachment, user } = schema;
const choice = z
  .object({ plan: z.enum(["studio", "agency"]), interval: z.enum(["month", "year"]) })
  .strict();
const query = z.object({ checkout_id: z.uuid().optional() });
async function usage(db: DbOrTx, id: string, limits: Limits) {
  const [projects] = await db
    .select({ n: count() })
    .from(project)
    .where(eq(project.organizationId, id));
  const [storage] = await db
    .select({ bytes: sql<string>`coalesce(sum(${attachment.size}),0)` })
    .from(attachment)
    .innerJoin(project, eq(project.id, attachment.projectId))
    .where(eq(project.organizationId, id));
  return {
    projects: { used: projects?.n ?? 0, max: limits.projects },
    storageBytes: { used: Number(storage?.bytes ?? 0), max: limits.storageBytes },
  };
}
async function payer(db: DbOrTx, row: BillingRow) {
  if (!row.billingUserId) return null;
  const [person] = await db
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(eq(user.id, row.billingUserId));
  return person ?? null;
}
export function billingRoutes(deps: V1Deps, polar: Polar) {
  const app = new Hono<V1Env>();
  const { db, logger, limiter } = deps;
  const mail = {
    mailer: deps.mailer,
    publicUrl: deps.config.publicUrl,
    termsUrl: termsUrl(deps.config),
  };
  const lookup = checkoutLookup(db, polar, logger, mail);
  const path = "/organizations/:orgId/billing";
  const back = (org: string) => `${deps.config.publicUrl}/o/${org}/settings/billing`;
  async function access(w: Who, id: string, manage: boolean) {
    const { resource } = await loadOrganization(db, w.actor, id);
    const { caller } = await authorize(deps, w, manage ? "org.billing" : "org.read", resource);
    // Instance access must not confer authority to spend a customer's money.
    const role = w.actor.type === "user" ? w.actor.orgRoles[id] : null;
    if (!role || !w.resolved.user || (manage && role !== "owner"))
      throw new ApiError("forbidden", "Only the organization owner can manage billing.");
    return { caller, resource, person: w.resolved.user, canManage: role === "owner" };
  }
  async function prepare(
    w: Who,
    id: string,
    kind: "billingCheckout" | "billingPlan" | "billingPortal",
    target?: z.infer<typeof choice>,
  ) {
    const { caller, person, resource } = await access(w, id, true);
    limiter.hit(kind, kind === "billingPlan" ? id : person.id);
    const row = await db.transaction(async (tx) => {
      const decision = await recheck(tx, caller, "org.billing", resource);
      if (decision.role !== "org_owner")
        throw new ApiError("forbidden", "Only the owner can manage billing.");
      const current = await billingRow(tx, id, deps.config.billing, "share");
      if (kind === "billingCheckout" && live(current))
        throw new ApiError("conflict", "Already subscribed. Change the plan instead.");
      if (kind === "billingPlan" && !live(current))
        throw new ApiError("conflict", "Subscribe first.");
      if (
        (kind === "billingPortal" || kind === "billingPlan") &&
        current.billingUserId !== person.id
      ) {
        const name = (await payer(tx, current))?.name;
        throw new ApiError(
          "forbidden",
          kind === "billingPlan"
            ? "Only the paying owner can change plans. Ask the payer for help or subscribe again after this subscription ends."
            : name
              ? `Only ${name} can open the customer portal.`
              : "There is no paying customer.",
          { payerName: name ?? null },
        );
      }
      if (target) {
        const totals = await usage(tx, id, PLAN_LIMITS[target.plan]);
        for (const limit of ["projects", "storageBytes"] as const) {
          const { used, max } = totals[limit];
          if (max !== null && used > max)
            throw new ApiError(
              "conflict",
              `You use ${used} ${limit}; this plan allows ${max}. Reduce usage or choose a larger plan.`,
              { limit, max, used },
            );
        }
      }
      return current;
    });
    return { row, person };
  }
  // Project-only collaborators need the read-only reason, not billing rights or payer details.
  app.get("/organizations/:orgId/access", async (c) => {
    const w = await who(c, deps),
      id = pathId(c, "orgId");
    if (w.actor.type !== "user") throw new ApiError("forbidden", "Sign in first.");
    const role = w.actor.orgRoles[id];
    if (role || w.actor.isInstanceAdmin) {
      const org = await loadOrganization(db, w.actor, id);
      await authorize(deps, w, "org.read", org.resource);
    } else {
      const [visible] = await db
        .select({ id: project.id })
        .from(project)
        .where(and(eq(project.organizationId, id), projectAccess(w.actor)))
        .limit(1);
      if (!visible) throw new ApiError("not_found", "No such organization.");
    }
    const row = await db.transaction((tx) => billingRow(tx, id, deps.config.billing));
    const { access, reason, limits } = entitlement(row);
    const [owner] = await db
      .select({ name: user.name })
      .from(schema.member)
      .innerJoin(user, eq(schema.member.userId, user.id))
      .where(and(eq(schema.member.organizationId, id), eq(schema.member.role, "owner")));
    const [used] =
      role || w.actor.isInstanceAdmin
        ? await db.select({ n: count() }).from(project).where(eq(project.organizationId, id))
        : [];
    return c.json({
      access,
      reason,
      status: row.status,
      owner: owner?.name ?? "the owner",
      trialEndsAt: row.trialEndsAt,
      currentPeriodEnd: row.currentPeriodEnd,
      pastDueAt: row.pastDueAt,
      cancelAtPeriodEnd: row.cancelAtPeriodEnd,
      overrideUntil: row.overrideUntil,
      projects: used ? { used: used.n, max: limits.projects } : null,
    });
  });
  app.get(path, async (c) => {
    const w = await who(c, deps),
      id = pathId(c, "orgId");
    const { canManage, person } = await access(w, id, false);
    const { checkout_id } = parseQuery(c, query);
    if (canManage && checkout_id)
      await lookup(checkout_id, id, person.id, () => limiter.hit("billingLookup", person.id));
    const row = await db.transaction((tx) => billingRow(tx, id, deps.config.billing));
    const { plan, access: mode, reason, limits } = entitlement(row);
    const expired =
      row.status === "trialing" && row.trialEndsAt && row.trialEndsAt.getTime() <= Date.now();
    return c.json({
      plan,
      status: expired ? "ended" : row.status,
      interval: row.interval,
      subscribedPlan: row.plan,
      access: mode,
      reason,
      trialEndsAt: row.trialEndsAt,
      currentPeriodEnd: row.currentPeriodEnd,
      pastDueAt: row.pastDueAt,
      endedAt: expired ? row.trialEndsAt : row.endedAt,
      cancelAtPeriodEnd: row.cancelAtPeriodEnd,
      overrideUntil: row.overrideUntil,
      usage: await usage(db, id, limits),
      payer: await payer(db, row),
      canManage,
      canOpenPortal: canManage && row.billingUserId === person.id,
    });
  });
  app.post(`${path}/checkout`, async (c) => {
    // `consent` is the sentence the buyer saw. Bundles from before it was sent say `true`.
    const consent = z.union([z.literal(true), z.string().min(1).max(1000)]);
    const { w, body } = await write(c, deps, choice.extend({ consent })),
      id = pathId(c, "orgId");
    const consentedAt = new Date();
    const { person } = await prepare(w, id, "billingCheckout", body);
    if (body.consent !== CHECKOUT_CONSENT)
      throw new ApiError("conflict", "The checkout wording changed. Reload the page.", {
        reason: "consent_changed",
      });
    const checkout = await polar.checkout({
      product: polar.config.products[body.plan][body.interval],
      userId: person.id,
      email: person.email,
      ip: w.ip,
      orgId: id,
      back: back(id),
    });
    await db.insert(schema.checkoutConsent).values({
      checkoutId: checkout.id,
      organizationId: id,
      userId: person.id,
      plan: body.plan,
      interval: body.interval,
      wording: CHECKOUT_CONSENT,
      termsVersion: deps.config.termsUpdated,
      consentedAt,
    });
    return c.json({ url: checkout.url });
  });
  app.post(`${path}/portal`, async (c) => {
    const { w } = await write(c, deps, null),
      id = pathId(c, "orgId");
    const { person } = await prepare(w, id, "billingPortal");
    const { customer_portal_url: url } = await polar.session(person.id, back(id));
    return c.json({ url });
  });
  app.post(`${path}/plan`, async (c) => {
    const { w, body } = await write(c, deps, choice),
      id = pathId(c, "orgId");
    const { row } = await prepare(w, id, "billingPlan", body);
    if (!row.polarSubscriptionId || (row.plan === body.plan && row.interval === body.interval))
      throw new ApiError("conflict", "Choose a different plan or interval.");
    const upgrade = row.plan === body.plan ? body.interval === "year" : body.plan === "agency";
    const sub = await polar.change(
      row.polarSubscriptionId,
      polar.config.products[body.plan][body.interval],
      upgrade ? "invoice" : "prorate",
    );
    if (sub.id !== row.polarSubscriptionId || sub.metadata.organization_id !== id)
      throw new ApiError("billing_unavailable", "Polar returned a different subscription.");
    const outcome = await db.transaction((tx) =>
      applySubscription(tx, sub, polar.config, logger, mail),
    );
    if (outcome === "conflict" || outcome === "ignored")
      throw new ApiError("conflict", "Subscription changed. Refresh billing.");
    return c.body(null, 204);
  });
  return app;
}
