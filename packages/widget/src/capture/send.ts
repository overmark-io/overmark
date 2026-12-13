import type { CommentDetail, CreateCommentBody } from "@overmark/shared";
import type { ApiClient } from "../api/client";
import type { Shot } from "./types";

// Sending a comment with its screenshot (screenshots design §7.1), in the chunk because only a
// comment with a screenshot (which loaded the chunk) gets here. The upload goes when the
// reporter presses Comment; a failed upload never blocks the comment, which is then sent
// without it (`l.shot` cleared, `l.lost` set). An upload the server no longer has (expired after
// an hour as "Not sent") is made again once.

export interface Sendable {
  shot?: Shot;
  upload?: string;
  lost?: boolean;
}

type Create = (s?: CreateCommentBody["screenshot"]) => Promise<{ comment: CommentDetail }>;

const status = (e: unknown) => (e as { status?: number }).status;

export async function post(api: ApiClient, l: Sendable, create: Create) {
  const up = async (again?: boolean) => {
    const s = l.shot;
    if (!s) return;
    if (again || !l.upload) {
      try {
        l.upload = (
          await api.request<{ upload: { id: string } }>("POST", "/uploads", {
            bytes: s.blob,
            noRetry: true,
            // The server ends any request after 15 s (`SERVER_TIMEOUTS`, review R21).
            timeoutMs: 15_000,
          })
        ).upload.id;
      } catch (e) {
        if (status(e) === 401) throw e;
        l.shot = undefined;
        l.lost = true;
        return;
      }
    }
    return { uploadId: l.upload, highlight: s.highlight ?? undefined, point: s.point ?? undefined };
  };
  try {
    return await create(await up());
  } catch (e) {
    const issues = (e as { details?: { issues?: { path?: unknown[] }[] } }).details?.issues;
    if (!l.shot || status(e) !== 400 || !issues?.some((i) => i.path?.includes("uploadId"))) throw e;
    return create(await up(true));
  }
}
