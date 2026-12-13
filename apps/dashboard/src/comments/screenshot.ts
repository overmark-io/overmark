import type { Screenshot } from "@overmark/shared/types";

// What the figure and the viewer share about a screenshot (screenshots design §7.3).

/**
 * The image's same-origin path. `Screenshot.url` is absolute to PUBLIC_URL; the dashboard is
 * served by the same instance, so its path reaches the same route with the session cookie.
 */
export function screenshotPath(s: Pick<Screenshot, "id" | "url">): string {
  try {
    const u = new URL(s.url);
    if (u.pathname.startsWith("/api/v1/attachments/")) return u.pathname;
  } catch {
    // Not a URL: build the path from the id below.
  }
  return `/api/v1/attachments/${encodeURIComponent(s.id)}`;
}

const EXT: Record<Screenshot["contentType"], string> = {
  "image/webp": "webp",
  "image/png": "png",
  "image/jpeg": "jpg",
};

/** The name "Download" saves the file under. */
export const downloadName = (commentId: string, s: Pick<Screenshot, "contentType">) =>
  `overmark-${commentId}.${EXT[s.contentType] ?? "png"}`;

/** The image's text alternative. */
export const screenshotAlt = (c: { pageTitle: string | null; urlPath: string }) =>
  `Screenshot of ${c.pageTitle || c.urlPath} when the comment was written`;

/** A box in fractions of the image as CSS percentages. */
export const percentBox = (r: { x: number; y: number; w: number; h: number }) => ({
  left: `${r.x * 100}%`,
  top: `${r.y * 100}%`,
  width: `${r.w * 100}%`,
  height: `${r.h * 100}%`,
});
