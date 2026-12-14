// Playwright only. One disposable world per browser. Commands run over the parent's IPC
// channel, never over HTTP, so no app route can seed billing state or read the mailbox.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { schema } from "@overmark/db";
import { eq } from "drizzle-orm";
import { createCaptureTransport, isOutboxMailer } from "../mail/mailer";
import { DAY } from "../plans";
import { billingEnv } from "./cloud";
import { fakePolar, fixture, postEvent } from "./fake-polar";
import { TEST_PASSWORD } from "./harness";
import { insertProject, waitFor } from "./helpers";
import { createWorld, postComment } from "./world";

if (!process.send) throw new Error("Expected IPC");
const w = await createWorld({ browserAssets: true });
const { O1, O2, P1 } = w;
const db = w.t.db;
const mail = mkdtempSync(join(tmpdir(), "overmark-cloud-mail-"));
const { fake, polar } = fakePolar(fixture(O1, w.users.owner.userId));
await db.update(schema.user).set({ emailVerified: true });
await db
  .update(schema.organization)
  .set({ name: "Northwind Studio" })
  .where(eq(schema.organization.id, O1));
await db
  .update(schema.organization)
  .set({ name: "Fieldwork" })
  .where(eq(schema.organization.id, O2));
await db
  .update(schema.project)
  .set({ allowedDomains: ["shop.test"] })
  .where(eq(schema.project.id, P1));
const comment = await postComment(w, w.users.rep, P1, {
  body: "Could we move the size guide closer to the product photos?",
  url: "https://shop.test/products/linen",
});
for (const name of ["Storefront", "Help center", "Design system"])
  await insertProject(db, O1, name);
await db.insert(schema.organizationBilling).values([
  { organizationId: O1, status: "trialing", trialEndsAt: new Date(Date.now() + 2 * DAY) },
  {
    organizationId: O2,
    status: "ended",
    endedAt: new Date(Date.now() - 95 * DAY),
    plan: "studio",
    billingUserId: w.users.xowner.userId,
  },
]);
const server = serve(
  { hostname: "127.0.0.1", port: 0, fetch: (req) => w.t.app.fetch(req) },
  (addr) => {
    const base = `http://127.0.0.1:${addr.port}`;
    w.t = w.t.rebuild({
      env: {
        ...billingEnv,
        PUBLIC_URL: base,
        OVERMARK_TERMS_URL: "https://overmark.io/terms",
        OVERMARK_PRIVACY_URL: "https://overmark.io/privacy",
      },
      transport: createCaptureTransport(mail),
      polar,
    });
    process.send?.({
      base,
      password: TEST_PASSWORD,
      org: O1,
      project: P1,
      comment,
      checkout: fake.checkoutId,
    });
  },
);
process.on("message", async (command) => {
  if (command === "mail") {
    const mailer = w.t.mailer;
    if (!isOutboxMailer(mailer)) throw new Error("Missing mailer");
    const file = await waitFor(async () => {
      await mailer.outbox.tick();
      return readdirSync(mail)[0];
    }, 10000);
    const body = JSON.parse(readFileSync(join(mail, file), "utf8"));
    process.send?.(
      body.html.match(/href="([^"]+\/verify-email\?[^"]+)"/)?.[1]?.replaceAll("&amp;", "&") ?? "",
    );
    return;
  }
  if (command === "confirmed" || command === "succeeded") fake.checkoutStatus = command;
  if (command === "extra") await insertProject(db, O1, "Documentation");
  if (command === "paid" || command === "end") {
    const event =
      command === "paid"
        ? fake.sub
        : {
            ...fake.sub,
            status: "canceled",
            modified_at: new Date(Date.now() + 60000).toISOString(),
          };
    const result = await postEvent(w.t, event);
    if (!result.ok) throw new Error(`Webhook ${result.status}`);
  }
  process.send?.("ok");
});
process.on("disconnect", async () => {
  server.close();
  await w.t.close();
  rmSync(mail, { recursive: true, force: true });
});
