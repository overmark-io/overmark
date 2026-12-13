import { type Db, schema } from "@overmark/db";
import type { CommentStatus, NotificationEvent } from "@overmark/shared";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { guestActorById, userActor } from "../auth/actor";
import type { Prepared, PrepareRow } from "../mail/outbox";
import { loadForNotification } from "../services/comments/notify-read";
import { buildModel, type CommentFacts, type LiveItem, type Reason } from "./digest-model";
import { createUnsubscribeToken } from "./unsubscribe";

// Building a digest at send time (notifications design §2.3), in the outbox worker: the pool,
// no transaction. Everything is decided again on every attempt: the recipient's access, their
// address, their preferences, whether each thread is still visible and each reason still true.
// Null means nothing is left to tell: the row ends as `skipped`.

const { mention, notificationItem, notificationPreference, project, projectGuest, user } = schema;

export interface DigestDeps {
  db: Db;
  publicUrl: string;
  authSecret: string;
}

type Prefs = { all: boolean; event: Map<string, boolean>; project: Map<string, boolean> };

/** §3.1 resolution for one user and project. */
export function wants(prefs: Prefs, reason: NotificationEvent, projectId: string): boolean {
  if (!prefs.all) return false;
  if (reason === "new_comment") {
    const own = prefs.project.get(projectId);
    if (own !== undefined) return own;
  }
  return prefs.event.get(reason) ?? true;
}

async function loadPrefs(db: Db, userId: string): Promise<Prefs> {
  const rows = await db
    .select()
    .from(notificationPreference)
    .where(eq(notificationPreference.userId, userId));
  const prefs: Prefs = { all: true, event: new Map(), project: new Map() };
  for (const r of rows) {
    if (r.event === "all") prefs.all = r.enabled;
    else if (r.projectId === null) prefs.event.set(r.event, r.enabled);
    else prefs.project.set(r.projectId, r.enabled);
  }
  return prefs;
}

function host(publicUrl: string): string {
  return new URL(publicUrl).hostname;
}

/**
 * `List-Id` display text inside a quoted string: no line breaks, angle brackets, quotes or
 * backslashes (a trailing `\` would escape the closing quote; review R7).
 */
export const headerText = (value: string) => value.replace(/[\r\n<>"\\]+/g, " ").trim();

export function createPrepare(deps: DigestDeps) {
  const { db, publicUrl } = deps;
  return async (row: PrepareRow): Promise<Prepared | null> => {
    // 1. Items, oldest first.
    const items = await db
      .select()
      .from(notificationItem)
      .where(eq(notificationItem.outboxId, row.id))
      .orderBy(asc(notificationItem.createdAt), asc(notificationItem.id));
    const first = items[0];
    if (!first) return null;
    const person = { type: first.personType as "user" | "guest", id: first.personId };
    const [projectRow] = await db.select().from(project).where(eq(project.id, first.projectId));
    if (!projectRow) return null;

    // 2–3. The recipient's actor and address, as they are now.
    let actor: Awaited<ReturnType<typeof userActor>>["actor"];
    let to: string;
    let wanted: (reason: Reason) => boolean;
    if (person.type === "user") {
      const [u] = await db
        .select({
          id: user.id,
          name: user.name,
          email: user.email,
          emailVerified: user.emailVerified,
        })
        .from(user)
        .where(eq(user.id, person.id));
      if (!u?.emailVerified) return null;
      const resolved = await userActor(db, u);
      actor =
        resolved.actor.type === "user"
          ? { ...resolved.actor, isInstanceAdmin: false }
          : resolved.actor;
      to = u.email;
      // 4. Preferences.
      const prefs = await loadPrefs(db, u.id);
      wanted = (reason) => wants(prefs, reason, projectRow.id);
    } else {
      const [g] = await db
        .select({
          email: projectGuest.email,
          verified: projectGuest.emailVerifiedAt,
          notify: projectGuest.emailNotify,
        })
        .from(projectGuest)
        .where(and(eq(projectGuest.id, person.id), isNull(projectGuest.revokedAt)));
      if (!g?.email || !g.verified || !g.notify) return null;
      const resolved = await guestActorById(db, person.id);
      if (resolved?.actor.type !== "guest" || resolved.actor.projectId !== projectRow.id) {
        return null;
      }
      actor = resolved.actor;
      to = g.email;
      wanted = (reason) => reason === "reply" || reason === "resolved" || reason === "mention";
    }
    const asked = items.filter((i) => wanted(i.reason as Reason));
    if (asked.length === 0) return null;

    // 5. Content the recipient may see now.
    const content = await loadForNotification(
      db,
      actor,
      projectRow,
      asked.map((i) => i.commentId),
      asked.flatMap((i) => (i.replyId ? [i.replyId] : [])),
      publicUrl,
    );
    // 6. Still true now.
    const mentionIds = asked.filter((i) => i.reason === "mention").map((i) => i.commentId);
    const mentions =
      mentionIds.length === 0
        ? []
        : await db
            .select({ commentId: mention.commentId, replyId: mention.replyId })
            .from(mention)
            .where(
              and(
                inArray(mention.commentId, mentionIds),
                eq(mention.personType, person.type),
                eq(mention.personId, person.id),
              ),
            );
    const mentionedIn = new Set(mentions.map((m) => `${m.commentId}:${m.replyId ?? ""}`));
    const live: LiveItem[] = [];
    for (const i of asked) {
      const c = content.comments.get(i.commentId);
      if (!c) continue;
      if (i.replyId !== null && !content.replies.has(i.replyId)) continue;
      const reason = i.reason as Reason;
      if (reason === "resolved" && c.status !== "resolved") continue;
      if (reason === "assigned" && !(person.type === "user" && c.assigneeUserId === person.id))
        continue;
      if (reason === "mention" && !mentionedIn.has(`${i.commentId}:${i.replyId ?? ""}`)) continue;
      live.push({
        reason,
        commentId: i.commentId,
        replyId: i.replyId,
        actorName: i.actorName,
        at: i.createdAt.toISOString(),
      });
    }
    // 7–8.
    const comments = new Map<string, CommentFacts>();
    for (const [id, c] of content.comments) {
      comments.set(id, {
        id,
        status: c.status as CommentStatus,
        body: c.body,
        url: c.url,
        pageTitle: c.pageTitle,
        hasScreenshot: c.shotId !== null,
      });
    }
    const token = createUnsubscribeToken(deps.authSecret, person);
    const unsubscribeUrl = `${publicUrl}/unsubscribe?token=${token}`;
    const model = buildModel({
      recipient: { kind: person.type },
      projectName: projectRow.name,
      publicUrl,
      unsubscribeUrl,
      items: live,
      comments,
      replies: new Map([...content.replies].map(([id, r]) => [id, { body: r.body }])),
      mentions: content.mentions,
    });
    if (!model) return null;
    const h = host(publicUrl);
    const headers: Record<string, string> = {
      "List-Unsubscribe": `<${unsubscribeUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      "List-Id": `"${headerText(projectRow.name)}" <${projectRow.id}.notifications.${h}>`,
    };
    // One thread: clients group the emails of a thread.
    if (model.threads.length === 1) headers.References = `<c-${model.threads[0]?.commentId}@${h}>`;
    return {
      to,
      target: { organizationId: projectRow.organizationId, projectId: projectRow.id },
      message: { template: "notification", payload: model },
      headers,
    };
  };
}
