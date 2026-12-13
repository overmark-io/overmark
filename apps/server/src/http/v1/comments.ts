import { createCommentBody, markReadBody, replyBody, updateCommentBody } from "@overmark/shared";
import { Hono } from "hono";
import { loadProject } from "../../services/access";
import { pathId, type V1Env, type Who, who, write, writeBytes } from "../middleware";
import * as h from "./comment-handlers";
import type { V1Deps } from "./context";
import * as uploads from "./uploads";

// REST comment routes under /api/v1 (comments design §8.2). Only path mapping: writes
// read their body first (`write()`), then the handlers load, authorize and call the services.

export function commentRoutes(deps: V1Deps) {
  const app = new Hono<V1Env>();

  const project = async (w: Who, id: string): Promise<h.ProjectCtx> => ({
    w,
    project: await loadProject(deps.db, w.actor, id),
  });

  app.get("/projects/:projectId/comments", async (c) => {
    const w = await who(c, deps);
    return h.listComments(c, deps, await project(w, pathId(c, "projectId")));
  });

  app.get("/projects/:projectId/comments/counts", async (c) => {
    const w = await who(c, deps);
    return h.commentCounts(c, deps, await project(w, pathId(c, "projectId")));
  });

  app.post("/projects/:projectId/comments", async (c) => {
    const { w, body } = await write(c, deps, createCommentBody);
    return h.createComment(c, deps, await project(w, pathId(c, "projectId")), body);
  });

  app.post("/projects/:projectId/uploads", uploads.uploadBody(deps), async (c) => {
    const { w, bytes, type } = await writeBytes(c, deps, uploads.UPLOAD_BODY);
    return uploads.upload(c, deps, await project(w, pathId(c, "projectId")), bytes, type);
  });

  app.get("/attachments/:attachmentId", async (c) => {
    const w = await who(c, deps);
    return uploads.serve(c, deps, { w, project: null }, pathId(c, "attachmentId"), "rest");
  });

  app.delete("/comments/:commentId/screenshot", async (c) => {
    const { w } = await write(c, deps, null);
    return uploads.removeScreenshot(c, deps, { w, project: null }, pathId(c, "commentId"));
  });

  app.get("/projects/:projectId/people", async (c) => {
    const w = await who(c, deps);
    return h.people(c, deps, await project(w, pathId(c, "projectId")));
  });

  app.get("/comments/:commentId", async (c) => {
    const w = await who(c, deps);
    return h.getComment(c, deps, { w, project: null }, pathId(c, "commentId"));
  });

  app.patch("/comments/:commentId", async (c) => {
    const { w, body } = await write(c, deps, updateCommentBody);
    return h.updateComment(c, deps, { w, project: null }, pathId(c, "commentId"), body);
  });

  app.delete("/comments/:commentId", async (c) => {
    const { w } = await write(c, deps, null);
    return h.deleteComment(c, deps, { w, project: null }, pathId(c, "commentId"));
  });

  app.post("/comments/:commentId/replies", async (c) => {
    const { w, body } = await write(c, deps, replyBody);
    return h.createReply(c, deps, { w, project: null }, pathId(c, "commentId"), body.body);
  });

  app.patch("/comments/:commentId/replies/:replyId", async (c) => {
    const { w, body } = await write(c, deps, replyBody);
    return h.updateReply(
      c,
      deps,
      { w, project: null },
      pathId(c, "commentId"),
      pathId(c, "replyId"),
      body.body,
    );
  });

  app.delete("/comments/:commentId/replies/:replyId", async (c) => {
    const { w } = await write(c, deps, null);
    return h.deleteReply(
      c,
      deps,
      { w, project: null },
      pathId(c, "commentId"),
      pathId(c, "replyId"),
    );
  });

  app.put("/comments/:commentId/follow", async (c) => {
    const { w } = await write(c, deps, null);
    return h.follow(c, deps, { w, project: null }, pathId(c, "commentId"));
  });

  app.delete("/comments/:commentId/follow", async (c) => {
    const { w } = await write(c, deps, null);
    return h.unfollow(c, deps, { w, project: null }, pathId(c, "commentId"));
  });

  app.post("/comments/:commentId/read", async (c) => {
    const { w, body } = await write(c, deps, markReadBody);
    return h.read(c, deps, { w, project: null }, pathId(c, "commentId"), body);
  });

  return app;
}
