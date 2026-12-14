ALTER TABLE "checkout_consent" DROP CONSTRAINT "checkout_consent_organization_id_organization_id_fk";
--> statement-breakpoint
ALTER TABLE "checkout_consent" DROP CONSTRAINT "checkout_consent_user_id_user_id_fk";
--> statement-breakpoint
CREATE INDEX "checkout_consent_date" ON "checkout_consent" USING btree ("consented_at");