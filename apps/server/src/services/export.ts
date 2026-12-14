import { type Db, schema } from "@overmark/db";
import { type Actor, ApiError } from "@overmark/shared";
import { type SQL, sql } from "drizzle-orm";
import type { Context } from "hono";
import { stream } from "hono/streaming";
import type { Logger } from "../logger";
import { safeError } from "../safe-error";
import { listAccessibleProjects } from "./access";
import { commentScope, visibleComments } from "./comments/visibility";

/** One consistent snapshot, a bounded batch in memory and no file on the server. Unconfirmed
 * addresses, bearer hashes, pending uploads and private storage keys stay private. */
export function exportOrganization(
  c: Context,
  db: Db,
  actor: Extract<Actor, { type: "user" }>,
  id: string,
  logger: Logger,
) {
  c.header("Content-Type", "application/json");
  c.header("Content-Disposition", `attachment; filename="overmark-${id}.json"`);
  return stream(
    c,
    async (out) => {
      await db.transaction(
        async (tx) => {
          await tx.execute(sql`set local statement_timeout = '2min'`);
          await tx.execute(sql`set local idle_in_transaction_session_timeout = '5min'`);
          const [org] = await tx.execute(
            sql`select o.id,o.name,o.slug,o.created_at from organization o join member m on m.organization_id=o.id where o.id=${id} and m.user_id=${actor.userId} and m.role='owner'`,
          );
          if (!org) throw new ApiError("forbidden", "Only the owner can export this organization.");
          const projects = await listAccessibleProjects(tx, actor, id);
          const visible = visibleComments(
            { type: "user", id: actor.userId },
            commentScope(actor, projects),
          );
          const { comment } = schema;
          const sections: Record<string, SQL> = {
            members: sql`select m.user_id,m.role,m.created_at,u.name,u.email from member m join "user" u on u.id=m.user_id where m.organization_id=${id}`,
            projectMembers: sql`select m.project_id,m.user_id,m.role,m.created_at,u.name,u.email from project_member m join project p on p.id=m.project_id join "user" u on u.id=m.user_id where p.organization_id=${id}`,
            guests: sql`select g.id,g.name,case when g.email_verified_at is not null then g.email end as email,g.project_id,g.created_at,g.last_seen_at,g.revoked_at,g.self_registered from project_guest g join project p on p.id=g.project_id where p.organization_id=${id}`,
            comments: sql`select * from ${comment} where ${visible}`,
            replies: sql`select r.* from comment_reply r join ${comment} on ${comment.id}=r.comment_id where ${visible}`,
            screenshots: sql`select a.id,a.size,a.comment_id,a.project_id,('/api/v1/attachments/' || a.id) as path from attachment a join ${comment} on ${comment.id}=a.comment_id where ${visible} and a.project_id=${comment.projectId}`,
            auditLog: sql`select * from audit_log where organization_id=${id}`,
          };
          await out.write(
            `{"organization":${JSON.stringify(org)},"projects":${JSON.stringify(projects)}`,
          );
          for (const [name, query] of Object.entries(sections)) {
            await out.write(`,"${name}":[`);
            await tx.execute(sql`declare export_rows no scroll cursor for ${query}`);
            let first = true;
            while (!out.aborted) {
              const rows = await tx.execute(sql`fetch forward 64 from export_rows`);
              if (!rows.length) break;
              await out.write((first ? "" : ",") + JSON.stringify(rows).slice(1, -1));
              first = false;
            }
            if (out.aborted) return;
            await tx.execute(sql`close export_rows`);
            await out.write("]");
          }
          await out.write("}");
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },
    async (error) => {
      logger.warn({ orgId: id, code: safeError(error).code }, "Organization export interrupted");
    },
  );
}
