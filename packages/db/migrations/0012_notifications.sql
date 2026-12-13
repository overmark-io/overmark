CREATE TABLE "guest_email_request" (
	"id" text PRIMARY KEY NOT NULL,
	"guest_id" text NOT NULL,
	"kind" text NOT NULL,
	"token_hash" text NOT NULL,
	"email" text,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guest_email_request_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "guest_email_request_kind" CHECK ("guest_email_request"."kind" in ('code', 'confirm')),
	CONSTRAINT "guest_email_request_email" CHECK (("guest_email_request"."kind" = 'code' and "guest_email_request"."email" is null) or ("guest_email_request"."kind" = 'confirm' and "guest_email_request"."email" is not null and char_length("guest_email_request"."email") between 3 and 254))
);
--> statement-breakpoint
CREATE TABLE "notification_item" (
	"id" text PRIMARY KEY NOT NULL,
	"outbox_id" text NOT NULL,
	"person_type" text NOT NULL,
	"person_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" text NOT NULL,
	"comment_id" text NOT NULL,
	"reply_id" text,
	"reason" text NOT NULL,
	"event_id" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_item_person_type" CHECK ("notification_item"."person_type" in ('user', 'guest')),
	CONSTRAINT "notification_item_reason" CHECK ("notification_item"."reason" in ('new_comment', 'reply', 'mention', 'assigned', 'resolved')),
	CONSTRAINT "notification_item_actor_type" CHECK ("notification_item"."actor_type" in ('user', 'guest', 'api_key', 'system'))
);
--> statement-breakpoint
CREATE TABLE "notification_preference" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"event" text NOT NULL,
	"project_id" text,
	"enabled" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_preference_unique" UNIQUE NULLS NOT DISTINCT("user_id","event","project_id"),
	CONSTRAINT "notification_preference_event" CHECK ("notification_preference"."event" in ('all', 'new_comment', 'reply', 'mention', 'assigned', 'resolved')),
	CONSTRAINT "notification_preference_project" CHECK ("notification_preference"."project_id" is null or "notification_preference"."event" = 'new_comment')
);
--> statement-breakpoint
ALTER TABLE "email_outbox" DROP CONSTRAINT "email_outbox_status";--> statement-breakpoint
ALTER TABLE "branding" ADD COLUMN "logo_id" text;--> statement-breakpoint
ALTER TABLE "branding" ADD COLUMN "logo_content_type" text;--> statement-breakpoint
ALTER TABLE "branding" ADD COLUMN "logo_width" integer;--> statement-breakpoint
ALTER TABLE "branding" ADD COLUMN "logo_height" integer;--> statement-breakpoint
ALTER TABLE "branding" ADD COLUMN "logo_size" integer;--> statement-breakpoint
ALTER TABLE "branding" ADD COLUMN "logo_sha256" text;--> statement-breakpoint
ALTER TABLE "project_guest" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "project_guest" ADD COLUMN "email_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project_guest" ADD COLUMN "email_notify" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "guest_email_request" ADD CONSTRAINT "guest_email_request_guest_id_project_guest_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."project_guest"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_item" ADD CONSTRAINT "notification_item_outbox_id_email_outbox_id_fk" FOREIGN KEY ("outbox_id") REFERENCES "public"."email_outbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_item" ADD CONSTRAINT "notification_item_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_item" ADD CONSTRAINT "notification_item_comment_id_comment_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."comment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_item" ADD CONSTRAINT "notification_item_reply_id_comment_reply_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."comment_reply"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preference" ADD CONSTRAINT "notification_preference_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preference" ADD CONSTRAINT "notification_preference_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "guest_email_request_guest_created_idx" ON "guest_email_request" USING btree ("guest_id","created_at");--> statement-breakpoint
CREATE INDEX "guest_email_request_expires_idx" ON "guest_email_request" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_item_unique_idx" ON "notification_item" USING btree ("outbox_id","event_id","reason","person_type","person_id");--> statement-breakpoint
CREATE INDEX "notification_item_comment_id_idx" ON "notification_item" USING btree ("comment_id");--> statement-breakpoint
CREATE INDEX "notification_item_reply_id_idx" ON "notification_item" USING btree ("reply_id") WHERE "notification_item"."reply_id" is not null;--> statement-breakpoint
CREATE INDEX "notification_item_project_id_idx" ON "notification_item" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "notification_preference_project_id_idx" ON "notification_preference" USING btree ("project_id") WHERE "notification_preference"."project_id" is not null;--> statement-breakpoint
ALTER TABLE "branding" ADD CONSTRAINT "branding_logo_id_unique" UNIQUE("logo_id");--> statement-breakpoint
ALTER TABLE "branding" ADD CONSTRAINT "branding_logo" CHECK (("branding"."logo_storage_key" is null and "branding"."logo_id" is null and "branding"."logo_content_type" is null and "branding"."logo_width" is null and "branding"."logo_height" is null and "branding"."logo_size" is null and "branding"."logo_sha256" is null) or ("branding"."logo_storage_key" is not null and "branding"."logo_id" is not null and "branding"."logo_content_type" in ('image/png', 'image/jpeg', 'image/webp') and "branding"."logo_width" between 16 and 2048 and "branding"."logo_height" between 16 and 2048 and "branding"."logo_size" between 1 and 262144 and "branding"."logo_sha256" is not null));--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_status" CHECK ("email_outbox"."status" in ('pending', 'sending', 'sent', 'failed', 'skipped'));--> statement-breakpoint
ALTER TABLE "project_guest" ADD CONSTRAINT "project_guest_email" CHECK (("project_guest"."email" is null or char_length("project_guest"."email") between 3 and 254) and ("project_guest"."email_verified_at" is null or "project_guest"."email" is not null));