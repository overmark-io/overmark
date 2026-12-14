CREATE TABLE "billing_event" (
	"webhook_id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"polar_subscription_id" text,
	"organization_id" text,
	"outcome" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_event_outcome" CHECK ("billing_event"."outcome" in ('applied','stale','ignored','conflict'))
);
--> statement-breakpoint
CREATE TABLE "billing_notice" (
	"organization_id" text NOT NULL,
	"kind" text NOT NULL,
	"period_key" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_notice_organization_id_kind_period_key_pk" PRIMARY KEY("organization_id","kind","period_key")
);
--> statement-breakpoint
CREATE TABLE "billing_trial" (
	"email_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization_billing" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"plan" text,
	"interval" text,
	"trial_ends_at" timestamp with time zone,
	"current_period_end" timestamp with time zone,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"past_due_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"billing_user_id" text,
	"polar_subscription_id" text,
	"polar_modified_at" timestamp with time zone,
	"override_plan" text,
	"override_until" timestamp with time zone,
	"override_note" text,
	"suspended_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_billing_polar_subscription_id_unique" UNIQUE("polar_subscription_id"),
	CONSTRAINT "billing_status" CHECK ("organization_billing"."status" in ('trialing','active','past_due','ended')),
	CONSTRAINT "billing_plan" CHECK ("organization_billing"."plan" in ('studio','agency')),
	CONSTRAINT "billing_override" CHECK ("organization_billing"."override_plan" in ('studio','agency')),
	CONSTRAINT "billing_interval" CHECK ("organization_billing"."interval" in ('month','year'))
);
--> statement-breakpoint
ALTER TABLE "billing_notice" ADD CONSTRAINT "billing_notice_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_billing" ADD CONSTRAINT "organization_billing_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_billing" ADD CONSTRAINT "organization_billing_billing_user_id_user_id_fk" FOREIGN KEY ("billing_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "billing_event_received" ON "billing_event" USING btree ("received_at");