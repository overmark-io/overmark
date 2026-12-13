CREATE TABLE "widget_origin_seen" (
	"project_id" text NOT NULL,
	"origin" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "widget_origin_seen_project_id_origin_pk" PRIMARY KEY("project_id","origin"),
	CONSTRAINT "widget_origin_seen_origin_length" CHECK (char_length("widget_origin_seen"."origin") between 1 and 300)
);
--> statement-breakpoint
ALTER TABLE "widget_origin_seen" ADD CONSTRAINT "widget_origin_seen_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;