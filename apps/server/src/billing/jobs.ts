import { type Db, schema } from "@overmark/db";
import { sql } from "drizzle-orm";
import type { Logger } from "../logger";
import type { Mailer } from "../mail/types";
import { type BillingMail, renewalReminders, trialNotices } from "./notices";
import type { Polar } from "./polar";
import { reconcile } from "./reconcile";

export async function expireEvidence(db: Db) {
  await db
    .delete(schema.billingTrial)
    .where(sql`${schema.billingTrial.createdAt} <= now() - interval '2 years'`);
  await db
    .delete(schema.checkoutConsent)
    .where(sql`${schema.checkoutConsent.consentedAt} <= now() - interval '6 years'`);
}

export function startBilling(
  db: Db,
  polar: Polar,
  mailer: Mailer,
  publicUrl: string,
  adminEmail: string,
  logger: Logger,
  terms: string,
) {
  const mail: BillingMail = { mailer, publicUrl, termsUrl: terms };
  const controller = new AbortController();
  const schedule = (interval: number, task: () => Promise<void>, name: string) => {
    let running: Promise<void> | undefined;
    const run = () => {
      if (!running)
        running = task()
          .catch(() => {
            if (!controller.signal.aborted) logger.error(`Billing job failed: ${name}`);
          })
          .finally(() => {
            running = undefined;
          });
    };
    run();
    const timer = setInterval(run, interval).unref();
    return () => {
      clearInterval(timer);
      return running;
    };
  };
  const sync = schedule(
    6 * 3600000,
    () => reconcile(db, polar, logger, controller.signal, mail),
    "reconcile",
  );
  const notices = schedule(
    60000,
    () => trialNotices(db, mailer, publicUrl, adminEmail, new Date(), false),
    "trial notices",
  );
  const retention = schedule(
    86400000,
    async () => {
      await expireEvidence(db);
      await trialNotices(db, mailer, publicUrl, adminEmail);
    },
    "retention notices",
  );
  const renewals = schedule(3600000, () => renewalReminders(db, mail), "renewal reminders");
  return async () => {
    controller.abort();
    await Promise.all([sync(), notices(), retention(), renewals()]);
  };
}
