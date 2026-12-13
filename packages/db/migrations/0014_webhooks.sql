CREATE TABLE "webhook_delivery" (
	"id" text PRIMARY KEY NOT NULL,
	"message_id" text NOT NULL,
	"endpoint_id" text NOT NULL,
	"project_id" text NOT NULL,
	"event_type" text NOT NULL,
	"comment_id" text,
	"tx_id" bigint,
	"payload" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_until" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	"response_status" integer,
	"response_ms" integer,
	"response_excerpt" text,
	"last_error" text,
	"is_test" boolean DEFAULT false NOT NULL,
	"redelivery_of" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	CONSTRAINT "webhook_delivery_status" CHECK ("webhook_delivery"."status" in ('pending', 'sending', 'delivered', 'failed')),
	CONSTRAINT "webhook_delivery_event_type" CHECK ("webhook_delivery"."event_type" = 'webhook.test' or "webhook_delivery"."event_type" = any(array['comment.created', 'comment.updated', 'comment.deleted', 'reply.created', 'reply.updated', 'reply.deleted']::text[])),
	CONSTRAINT "webhook_delivery_attempts" CHECK ("webhook_delivery"."attempts" >= 0),
	CONSTRAINT "webhook_delivery_last_error" CHECK ("webhook_delivery"."last_error" is null or char_length("webhook_delivery"."last_error") <= 500)
);
--> statement-breakpoint
CREATE TABLE "webhook_endpoint" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"url" text NOT NULL,
	"description" text,
	"events" text[] NOT NULL,
	"secret_enc" text NOT NULL,
	"secret_start" text NOT NULL,
	"previous_secret_enc" text,
	"previous_secret_expires_at" timestamp with time zone,
	"enabled" boolean DEFAULT true NOT NULL,
	"disabled_reason" text,
	"disabled_at" timestamp with time zone,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"failing_since" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"lease_until" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_endpoint_url_length" CHECK (char_length("webhook_endpoint"."url") between 1 and 2048),
	CONSTRAINT "webhook_endpoint_description_length" CHECK ("webhook_endpoint"."description" is null or char_length("webhook_endpoint"."description") between 1 and 100),
	CONSTRAINT "webhook_endpoint_events" CHECK (cardinality("webhook_endpoint"."events") between 1 and 6 and "webhook_endpoint"."events" <@ array['comment.created', 'comment.updated', 'comment.deleted', 'reply.created', 'reply.updated', 'reply.deleted']::text[]),
	CONSTRAINT "webhook_endpoint_previous_secret" CHECK (("webhook_endpoint"."previous_secret_enc" is null) = ("webhook_endpoint"."previous_secret_expires_at" is null)),
	CONSTRAINT "webhook_endpoint_disabled" CHECK (("webhook_endpoint"."enabled" and "webhook_endpoint"."disabled_reason" is null and "webhook_endpoint"."disabled_at" is null) or (not "webhook_endpoint"."enabled" and "webhook_endpoint"."disabled_reason" in ('failing', 'gone', 'manual') and "webhook_endpoint"."disabled_at" is not null)),
	CONSTRAINT "webhook_endpoint_failures" CHECK ("webhook_endpoint"."consecutive_failures" >= 0)
);
--> statement-breakpoint
ALTER TABLE "webhook_delivery" ADD CONSTRAINT "webhook_delivery_endpoint_id_webhook_endpoint_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "public"."webhook_endpoint"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_delivery" ADD CONSTRAINT "webhook_delivery_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_endpoint" ADD CONSTRAINT "webhook_endpoint_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_endpoint" ADD CONSTRAINT "webhook_endpoint_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "webhook_delivery_endpoint_created_idx" ON "webhook_delivery" USING btree ("endpoint_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "webhook_delivery_due_idx" ON "webhook_delivery" USING btree ("next_attempt_at") WHERE "webhook_delivery"."status" in ('pending', 'sending');--> statement-breakpoint
CREATE INDEX "webhook_delivery_coalesce_idx" ON "webhook_delivery" USING btree ("endpoint_id","comment_id","tx_id") WHERE "webhook_delivery"."status" = 'pending' and "webhook_delivery"."tx_id" is not null;--> statement-breakpoint
CREATE INDEX "webhook_delivery_project_id_idx" ON "webhook_delivery" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "webhook_delivery_created_idx" ON "webhook_delivery" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "webhook_endpoint_project_enabled_idx" ON "webhook_endpoint" USING btree ("project_id") WHERE "webhook_endpoint"."enabled";--> statement-breakpoint
CREATE INDEX "webhook_endpoint_project_id_idx" ON "webhook_endpoint" USING btree ("project_id");