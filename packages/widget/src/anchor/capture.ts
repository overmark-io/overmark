import type { CommentAnchor, CommentViewport, CreateCommentBody } from "@overmark/shared";
import { collectDiagnostics } from "../capture/diagnostics";
import { cleanMultiLine, cleanSingleLine } from "../core/text";
import { pageUrl } from "../core/url";
import { buildSelector } from "./selector";
import { snippetOf } from "./snippet";
import { buildXPath } from "./xpath";

// What a new comment carries (widget design §5.2).

export interface Pick {
  el: Element;
  /** Viewport point of the click; null for a keyboard pick (offset 0.5, 0.5). */
  point: { x: number; y: number } | null;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function offsetsFor(rect: DOMRectReadOnly, point: Pick["point"]) {
  if (!point) return { offsetX: 0.5, offsetY: 0.5 };
  const fx = rect.width > 0 ? (point.x - rect.left) / rect.width : 0.5;
  const fy = rect.height > 0 ? (point.y - rect.top) / rect.height : 0.5;
  // Four decimals: well under a pixel on any real element, and a short request body.
  const round = (v: number) => Math.round(clamp(v, 0, 1) * 10_000) / 10_000;
  return { offsetX: round(fx), offsetY: round(fy) };
}

export function buildAnchor(pick: Pick): CommentAnchor | null {
  const selector = buildSelector(pick.el);
  const xpath = buildXPath(pick.el);
  const textSnippet = cleanMultiLine(snippetOf(pick.el), 200);
  if (!selector || !xpath || !textSnippet) return null;
  return {
    selector,
    xpath,
    textSnippet,
    ...offsetsFor(pick.el.getBoundingClientRect(), pick.point),
  };
}

export function viewportOf(win: Window): CommentViewport {
  const size = (v: number) => clamp(Math.round(v) || 1, 1, 20_000);
  const scroll = (v: number) => clamp(Math.round(v) || 0, -10_000_000, 10_000_000);
  return {
    w: size(win.innerWidth),
    h: size(win.innerHeight),
    dpr: clamp(Math.round((win.devicePixelRatio || 1) * 100) / 100, 0.1, 10),
    scrollX: scroll(win.scrollX),
    scrollY: scroll(win.scrollY),
  };
}

/** The request body of a new comment, without its text. */
export function captureContext(
  win: Window,
  pick: Pick | null,
  mode: string | null,
): Omit<CreateCommentBody, "body"> {
  const out: Omit<CreateCommentBody, "body"> = {
    url: pageUrl(win.location),
    viewport: viewportOf(win),
  };
  const title = cleanSingleLine(win.document.title, 300);
  if (title) out.pageTitle = title;
  const anchor = pick ? buildAnchor(pick) : null;
  if (anchor) out.anchor = anchor;
  const ua = cleanSingleLine(win.navigator.userAgent, 500);
  if (ua) out.userAgent = ua;
  if (mode) out.metadata = { mode };
  return { ...out, ...collectDiagnostics() };
}
