import type { Db } from "@overmark/db";
import { type Actor, ApiError } from "@overmark/shared";
import { MCP_LIMITS, type ScreenshotNotEmbeddedReason } from "@overmark/shared/mcp";
import type { Logger } from "../logger";
import { readAttachment } from "../services/attachments";
import { type Storage, StorageError, StorageOffError } from "../storage/types";

// `get_comment`'s screenshot (MCP design §2.3): the stored bytes as an MCP image block when the
// file is at most `screenshotEmbedBytes`, never re-encoded. The visibility check is the serve
// route's (`readAttachment`, screenshots design §5.4).

export type ScreenshotRead =
  | { embedded: true; data: string; mimeType: string }
  | { embedded: false; reason: ScreenshotNotEmbeddedReason };

/** Reads `stream` into one buffer; more than `max` bytes is refused (the row's size lied). */
async function readAtMost(stream: ReadableStream<Uint8Array>, max: number): Promise<Buffer | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) return null;
      chunks.push(value);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks, total);
}

export async function readScreenshot(
  deps: { db: Db; storage: Storage; logger: Logger },
  actor: Actor,
  attachmentId: string,
  size: number,
): Promise<ScreenshotRead> {
  if (size > MCP_LIMITS.screenshotEmbedBytes) return { embedded: false, reason: "too_large" };
  try {
    const found = await readAttachment(deps.db, deps.storage, actor, attachmentId);
    if (!found) {
      deps.logger.warn({ component: "mcp", attachmentId }, "screenshot file missing from storage");
      return { embedded: false, reason: "missing" };
    }
    const bytes = await readAtMost(found.object.body, size);
    if (bytes === null) return { embedded: false, reason: "too_large" };
    return { embedded: true, data: bytes.toString("base64"), mimeType: found.contentType };
  } catch (error) {
    if (error instanceof StorageError || error instanceof StorageOffError) {
      return { embedded: false, reason: "storage_unavailable" };
    }
    // Hidden between reading the thread and its image (deleted, moved): the image is gone.
    if (error instanceof ApiError && error.code === "not_found") {
      return { embedded: false, reason: "missing" };
    }
    throw error;
  }
}
