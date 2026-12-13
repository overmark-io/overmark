DROP INDEX "webhook_delivery_due_idx";--> statement-breakpoint
DROP INDEX "webhook_delivery_endpoint_created_idx";--> statement-breakpoint
DROP INDEX "webhook_delivery_coalesce_idx";--> statement-breakpoint
ALTER TABLE "webhook_endpoint" ADD COLUMN "paused_until" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "webhook_delivery_pending_due_idx" ON "webhook_delivery" USING btree ("next_attempt_at") WHERE "webhook_delivery"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "webhook_delivery_sending_lease_idx" ON "webhook_delivery" USING btree ("locked_until") WHERE "webhook_delivery"."status" = 'sending';--> statement-breakpoint
CREATE INDEX "webhook_delivery_endpoint_created_idx" ON "webhook_delivery" USING btree ("endpoint_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "webhook_delivery_coalesce_idx" ON "webhook_delivery" USING btree ("endpoint_id","comment_id","tx_id") WHERE "webhook_delivery"."status" = 'pending';