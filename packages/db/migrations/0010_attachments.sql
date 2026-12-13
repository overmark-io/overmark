CREATE TABLE "attachment" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"comment_id" text,
	"reply_id" text,
	"kind" text NOT NULL,
	"storage_key" text NOT NULL,
	"content_type" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"size" integer NOT NULL,
	"sha256" text NOT NULL,
	"highlight" jsonb,
	"point" jsonb,
	"uploader_type" text NOT NULL,
	"uploader_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attached_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	CONSTRAINT "attachment_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "attachment_kind" CHECK ("attachment"."kind" in ('screenshot')),
	CONSTRAINT "attachment_content_type" CHECK ("attachment"."content_type" in ('image/webp', 'image/png', 'image/jpeg')),
	CONSTRAINT "attachment_dimensions" CHECK ("attachment"."width" between 16 and 4096 and "attachment"."height" between 16 and 4096 and "attachment"."width"::bigint * "attachment"."height" <= 8388608),
	CONSTRAINT "attachment_size" CHECK ("attachment"."size" between 1 and 2097152),
	CONSTRAINT "attachment_highlight" CHECK ("attachment"."highlight" is null or jsonb_typeof("attachment"."highlight") = 'object'),
	CONSTRAINT "attachment_point" CHECK ("attachment"."point" is null or jsonb_typeof("attachment"."point") = 'object'),
	CONSTRAINT "attachment_uploader_type" CHECK ("attachment"."uploader_type" in ('user', 'guest', 'api_key')),
	CONSTRAINT "attachment_pending" CHECK (("attachment"."comment_id" is null) = ("attachment"."expires_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "storage_deletion" (
	"storage_key" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text
);
--> statement-breakpoint
ALTER TABLE "attachment" ADD CONSTRAINT "attachment_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachment" ADD CONSTRAINT "attachment_comment_id_comment_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."comment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachment" ADD CONSTRAINT "attachment_reply_id_comment_reply_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."comment_reply"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attachment_comment_screenshot_idx" ON "attachment" USING btree ("comment_id") WHERE "attachment"."kind" = 'screenshot' and "attachment"."comment_id" is not null;--> statement-breakpoint
CREATE INDEX "attachment_pending_expires_idx" ON "attachment" USING btree ("expires_at") WHERE "attachment"."comment_id" is null;--> statement-breakpoint
CREATE INDEX "attachment_pending_uploader_idx" ON "attachment" USING btree ("uploader_type","uploader_id") WHERE "attachment"."comment_id" is null;--> statement-breakpoint
CREATE INDEX "attachment_project_id_idx" ON "attachment" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "storage_deletion_next_attempt_idx" ON "storage_deletion" USING btree ("next_attempt_at");