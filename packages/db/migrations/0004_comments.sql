CREATE TABLE "comment" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"author_type" text NOT NULL,
	"author_id" text NOT NULL,
	"author_name" text NOT NULL,
	"body" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"assignee_user_id" text,
	"resolved_at" timestamp with time zone,
	"resolved_by_type" text,
	"resolved_by_id" text,
	"resolved_by_name" text,
	"url" text NOT NULL,
	"url_path" text NOT NULL,
	"url_query" text DEFAULT '' NOT NULL,
	"page_title" text,
	"selector" text,
	"xpath" text,
	"text_snippet" text,
	"offset_x" real,
	"offset_y" real,
	"viewport_w" integer,
	"viewport_h" integer,
	"dpr" real,
	"scroll_x" integer,
	"scroll_y" integer,
	"user_agent" text,
	"console_logs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reply_count" integer DEFAULT 0 NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comment_author_type" CHECK ("comment"."author_type" in ('user', 'guest', 'api_key')),
	CONSTRAINT "comment_author_name_length" CHECK (char_length("comment"."author_name") between 1 and 80),
	CONSTRAINT "comment_body_length" CHECK (char_length("comment"."body") between 1 and 10000),
	CONSTRAINT "comment_status" CHECK ("comment"."status" in ('open', 'in_progress', 'resolved')),
	CONSTRAINT "comment_resolved" CHECK (("comment"."resolved_at" is null and "comment"."resolved_by_type" is null and "comment"."resolved_by_id" is null and "comment"."resolved_by_name" is null and "comment"."status" <> 'resolved') or ("comment"."resolved_at" is not null and "comment"."resolved_by_type" is not null and "comment"."resolved_by_id" is not null and "comment"."resolved_by_name" is not null and "comment"."status" = 'resolved')),
	CONSTRAINT "comment_resolved_by_type" CHECK ("comment"."resolved_by_type" is null or "comment"."resolved_by_type" in ('user', 'guest', 'api_key')),
	CONSTRAINT "comment_resolved_by_name_length" CHECK ("comment"."resolved_by_name" is null or char_length("comment"."resolved_by_name") between 1 and 80),
	CONSTRAINT "comment_url_length" CHECK (char_length("comment"."url") between 1 and 2048),
	CONSTRAINT "comment_url_path_length" CHECK (char_length("comment"."url_path") between 1 and 2048),
	CONSTRAINT "comment_url_query_length" CHECK (char_length("comment"."url_query") between 0 and 2048),
	CONSTRAINT "comment_page_title_length" CHECK ("comment"."page_title" is null or char_length("comment"."page_title") <= 300),
	CONSTRAINT "comment_selector_length" CHECK ("comment"."selector" is null or char_length("comment"."selector") <= 1000),
	CONSTRAINT "comment_xpath_length" CHECK ("comment"."xpath" is null or char_length("comment"."xpath") <= 1000),
	CONSTRAINT "comment_text_snippet_length" CHECK ("comment"."text_snippet" is null or char_length("comment"."text_snippet") <= 500),
	CONSTRAINT "comment_user_agent_length" CHECK ("comment"."user_agent" is null or char_length("comment"."user_agent") <= 500),
	CONSTRAINT "comment_anchor" CHECK (("comment"."selector" is null and "comment"."xpath" is null and "comment"."text_snippet" is null and "comment"."offset_x" is null and "comment"."offset_y" is null) or ("comment"."selector" is not null and "comment"."xpath" is not null and "comment"."text_snippet" is not null and "comment"."offset_x" is not null and "comment"."offset_y" is not null and "comment"."offset_x" between 0 and 1 and "comment"."offset_y" between 0 and 1)),
	CONSTRAINT "comment_viewport" CHECK (("comment"."viewport_w" is null and "comment"."viewport_h" is null and "comment"."dpr" is null and "comment"."scroll_x" is null and "comment"."scroll_y" is null) or ("comment"."viewport_w" is not null and "comment"."viewport_h" is not null and "comment"."dpr" is not null and "comment"."scroll_x" is not null and "comment"."scroll_y" is not null and "comment"."viewport_w" between 1 and 20000 and "comment"."viewport_h" between 1 and 20000 and "comment"."dpr" between 0.1 and 10 and "comment"."scroll_x" between -10000000 and 10000000 and "comment"."scroll_y" between -10000000 and 10000000)),
	CONSTRAINT "comment_console_logs" CHECK (jsonb_typeof("comment"."console_logs") = 'array'),
	CONSTRAINT "comment_metadata" CHECK (jsonb_typeof("comment"."metadata") = 'object'),
	CONSTRAINT "comment_reply_count" CHECK ("comment"."reply_count" between 0 and 200)
);
--> statement-breakpoint
CREATE TABLE "comment_follower" (
	"comment_id" text NOT NULL,
	"person_type" text NOT NULL,
	"person_id" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comment_follower_person_type_person_id_comment_id_pk" PRIMARY KEY("person_type","person_id","comment_id"),
	CONSTRAINT "comment_follower_person_type" CHECK ("comment_follower"."person_type" in ('user', 'guest')),
	CONSTRAINT "comment_follower_reason" CHECK ("comment_follower"."reason" in ('author', 'reply', 'mention', 'assigned', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "comment_read" (
	"comment_id" text NOT NULL,
	"person_type" text NOT NULL,
	"person_id" text NOT NULL,
	"last_read_at" timestamp with time zone NOT NULL,
	CONSTRAINT "comment_read_person_type_person_id_comment_id_pk" PRIMARY KEY("person_type","person_id","comment_id"),
	CONSTRAINT "comment_read_person_type" CHECK ("comment_read"."person_type" in ('user', 'guest'))
);
--> statement-breakpoint
CREATE TABLE "comment_reply" (
	"id" text PRIMARY KEY NOT NULL,
	"comment_id" text NOT NULL,
	"author_type" text NOT NULL,
	"author_id" text NOT NULL,
	"author_name" text NOT NULL,
	"body" text NOT NULL,
	"edited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comment_reply_author_type" CHECK ("comment_reply"."author_type" in ('user', 'guest', 'api_key')),
	CONSTRAINT "comment_reply_author_name_length" CHECK (char_length("comment_reply"."author_name") between 1 and 80),
	CONSTRAINT "comment_reply_body_length" CHECK (char_length("comment_reply"."body") between 1 and 10000)
);
--> statement-breakpoint
CREATE TABLE "mention" (
	"id" text PRIMARY KEY NOT NULL,
	"comment_id" text NOT NULL,
	"reply_id" text,
	"person_type" text NOT NULL,
	"person_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mention_person_type" CHECK ("mention"."person_type" in ('user', 'guest'))
);
--> statement-breakpoint
ALTER TABLE "comment" ADD CONSTRAINT "comment_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment" ADD CONSTRAINT "comment_assignee_user_id_user_id_fk" FOREIGN KEY ("assignee_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_follower" ADD CONSTRAINT "comment_follower_comment_id_comment_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."comment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_read" ADD CONSTRAINT "comment_read_comment_id_comment_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."comment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_reply" ADD CONSTRAINT "comment_reply_comment_id_comment_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."comment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mention" ADD CONSTRAINT "mention_comment_id_comment_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."comment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mention" ADD CONSTRAINT "mention_reply_id_comment_reply_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."comment_reply"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comment_project_created_idx" ON "comment" USING btree ("project_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "comment_project_url_path_idx" ON "comment" USING btree ("project_id","url_path");--> statement-breakpoint
CREATE INDEX "comment_author_activity_idx" ON "comment" USING btree ("author_type","author_id","last_activity_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "comment_assignee_idx" ON "comment" USING btree ("assignee_user_id") WHERE "comment"."assignee_user_id" is not null;--> statement-breakpoint
CREATE INDEX "comment_follower_comment_id_idx" ON "comment_follower" USING btree ("comment_id");--> statement-breakpoint
CREATE INDEX "comment_read_comment_id_idx" ON "comment_read" USING btree ("comment_id");--> statement-breakpoint
CREATE INDEX "comment_reply_comment_created_idx" ON "comment_reply" USING btree ("comment_id","created_at","id");--> statement-breakpoint
CREATE INDEX "mention_person_idx" ON "mention" USING btree ("person_type","person_id","comment_id");--> statement-breakpoint
CREATE INDEX "mention_comment_id_idx" ON "mention" USING btree ("comment_id");--> statement-breakpoint
CREATE INDEX "mention_reply_id_idx" ON "mention" USING btree ("reply_id") WHERE "mention"."reply_id" is not null;