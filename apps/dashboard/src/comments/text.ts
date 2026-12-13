import { splitBody } from "@overmark/shared/mentions";
import type { CommentStatus, Person, PrincipalRef } from "@overmark/shared/types";
import { isFailure } from "../api/client";
import { messageFor } from "../api/messages";

// Words of the comment screens (dashboard design §6, §9.10), shared by the list, the thread and
// the inbox. Plain strings only; nothing here builds markup.

export const STATUS_WORDS: Record<CommentStatus, string> = {
  open: "Open",
  in_progress: "In progress",
  resolved: "Resolved",
};

export const STATUSES: CommentStatus[] = ["open", "in_progress", "resolved"];

/** The chip after a name: guests and API keys are always marked (§8). */
export const kindWord = (type: PrincipalRef["type"] | Person["type"]) =>
  type === "guest" ? "Guest" : type === "api_key" ? "API key" : null;

/** A body as one line of text: mentions as `@Name`, unknown tokens literal. */
export function plainBody(body: string, mentions: readonly Person[]): string {
  return splitBody(body, mentions)
    .map((s) => ("mention" in s ? `@${s.mention.name}` : s.text))
    .join("");
}

/**
 * The message for a failed comment write (§4.2 plus the comment cases): a refused mention, a
 * full thread and a too-long body get their own words.
 */
export function commentErrorText(error: unknown, kind: "reply" | "other" = "other"): string {
  if (isFailure(error)) {
    if (error.code === "validation" && "mentions" in error.details) {
      return "Someone you mentioned can’t be mentioned here.";
    }
    if (error.code === "validation") return "That couldn’t be sent. Check the text and try again.";
    if (error.code === "conflict" && kind === "reply") return "This thread is full (200 replies).";
  }
  return messageFor(error);
}
