CREATE TABLE "widget_session" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"auth_session_id" text NOT NULL,
	"project_id" text NOT NULL,
	"origin" text NOT NULL,
	"code_hash" text,
	"code_expires_at" timestamp with time zone,
	"token_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "widget_session_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "widget_session_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "widget_session_origin_length" CHECK (char_length("widget_session"."origin") between 1 and 300),
	CONSTRAINT "widget_session_state" CHECK (("widget_session"."code_hash" is not null and "widget_session"."token_hash" is null and "widget_session"."code_expires_at" is not null) or ("widget_session"."code_hash" is null and "widget_session"."token_hash" is not null and "widget_session"."code_expires_at" is null))
);
--> statement-breakpoint
ALTER TABLE "widget_session" ADD CONSTRAINT "widget_session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "widget_session" ADD CONSTRAINT "widget_session_auth_session_id_session_id_fk" FOREIGN KEY ("auth_session_id") REFERENCES "public"."session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "widget_session" ADD CONSTRAINT "widget_session_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "widget_session_user_id_idx" ON "widget_session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "widget_session_auth_session_id_idx" ON "widget_session" USING btree ("auth_session_id");--> statement-breakpoint
CREATE INDEX "widget_session_project_id_idx" ON "widget_session" USING btree ("project_id");