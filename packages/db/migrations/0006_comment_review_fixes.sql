DROP INDEX "audit_log_organization_id_created_at_idx";--> statement-breakpoint
DROP INDEX "audit_log_via_created_at_idx";--> statement-breakpoint
DROP INDEX "comment_project_created_idx";--> statement-breakpoint
DROP INDEX "comment_author_activity_idx";--> statement-breakpoint
ALTER TABLE "comment" ADD COLUMN "edited_by_type" text;--> statement-breakpoint
ALTER TABLE "comment" ADD COLUMN "edited_by_id" text;--> statement-breakpoint
ALTER TABLE "comment" ADD COLUMN "edited_by_name" text;--> statement-breakpoint
ALTER TABLE "comment_reply" ADD COLUMN "edited_by_type" text;--> statement-breakpoint
ALTER TABLE "comment_reply" ADD COLUMN "edited_by_id" text;--> statement-breakpoint
ALTER TABLE "comment_reply" ADD COLUMN "edited_by_name" text;--> statement-breakpoint
CREATE INDEX "comment_activity_idx" ON "comment" USING btree ("last_activity_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "audit_log_organization_id_created_at_idx" ON "audit_log" USING btree ("organization_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "audit_log_via_created_at_idx" ON "audit_log" USING btree ("via","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "comment_project_created_idx" ON "comment" USING btree ("project_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "comment_author_activity_idx" ON "comment" USING btree ("author_type","author_id","last_activity_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
ALTER TABLE "comment" ADD CONSTRAINT "comment_edited_by" CHECK (("comment"."edited_by_type" is null and "comment"."edited_by_id" is null and "comment"."edited_by_name" is null) or ("comment"."edited_by_type" is not null and "comment"."edited_by_id" is not null and "comment"."edited_by_name" is not null and "comment"."edited_at" is not null and "comment"."edited_by_type" in ('user', 'guest', 'api_key') and char_length("comment"."edited_by_name") between 1 and 80));--> statement-breakpoint
ALTER TABLE "comment_reply" ADD CONSTRAINT "comment_reply_edited_by" CHECK (("comment_reply"."edited_by_type" is null and "comment_reply"."edited_by_id" is null and "comment_reply"."edited_by_name" is null) or ("comment_reply"."edited_by_type" is not null and "comment_reply"."edited_by_id" is not null and "comment_reply"."edited_by_name" is not null and "comment_reply"."edited_at" is not null and "comment_reply"."edited_by_type" in ('user', 'guest', 'api_key') and char_length("comment_reply"."edited_by_name") between 1 and 80));