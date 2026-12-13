import { createContext, destroyContext, domToCanvas } from "modern-screenshot";
import { createHooks, prepare } from "./clone";
import { type Canvasish, encode } from "./encode";
import { createFetchFn } from "./images";
import { highlightOf, pageBackground, pointOf, scaleFor } from "./plan";
import type { ShootOptions, ShootResult } from "./types";

// One capture (screenshots design §4.2–§4.6): the viewport as the reporter saw it at pick time,
// cloned without the widget, with masks, off-screen boxes left empty, fixed and sticky elements
// kept where they were, no network request, and drawn in a sandbox frame of our own.

const DEADLINE = 8000;
const WEEK = 7 * 24 * 3600 * 1000;
const SVG_PROBE =
  "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='1'%20height='1'/%3E";

let probed: Promise<boolean> | undefined;

/** Whether this page lets an `<img>` show `data:` SVG, which the renderer needs (§4.5). */
const svgAllowed = () =>
  (probed ??= new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(true);
    img.onerror = () => resolve(false);
    img.src = SVG_PROBE;
  }));

function blockedRecently(win: Window, key: string): boolean {
  try {
    const t = JSON.parse(win.localStorage.getItem(key) ?? "null")?.t;
    return typeof t === "number" && Date.now() - t < WEEK;
  } catch {
    return false;
  }
}

function remember(win: Window, key: string) {
  try {
    win.localStorage.setItem(key, JSON.stringify({ t: Date.now() }));
  } catch {}
}

export async function shoot(win: Window, o: ShootOptions): Promise<ShootResult> {
  const key = `overmark:${o.pk}:x`;
  // A page whose policy refused `data:` images: one report per browser per week at most.
  if (blockedRecently(win, key)) return { ok: false, reason: "csp" };
  if (!(await svgAllowed())) {
    remember(win, key);
    return { ok: false, reason: "csp" };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<ShootResult>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, reason: "timeout" }), DEADLINE);
  });
  try {
    return await Promise.race([run(win, o, Date.now() + DEADLINE), late]);
  } catch {
    return { ok: false, reason: "failed" };
  } finally {
    clearTimeout(timer);
  }
}

async function run(win: Window, o: ShootOptions, deadline: number): Promise<ShootResult> {
  const doc = win.document;
  const { w, h } = o.view;
  const prepared = prepare(doc, win);
  if (!prepared) return { ok: false, reason: "too_large" };
  const scale = scaleFor(w, h, win.devicePixelRatio);
  const hooks = createHooks(win, prepared, {
    host: o.host,
    w,
    h,
    sx: o.view.x,
    sy: o.view.y,
    dx: win.scrollX - o.view.x,
    dy: win.scrollY - o.view.y,
    mask: o.mask,
  });
  // Our own sandbox, in our shadow root: the library would make one from markup, a Trusted Types sink.
  const sandbox = doc.createElement("iframe");
  sandbox.width = sandbox.height = "0";
  sandbox.tabIndex = -1;
  sandbox.setAttribute("aria-hidden", "true");
  sandbox.style.setProperty("position", "absolute");
  sandbox.style.setProperty("visibility", "hidden");
  sandbox.style.setProperty("border", "0");
  o.root.append(sandbox);
  // Created on a detached element, so the library does not wait for every image of the page to
  // load (lazy images off screen never would); the page is what it clones.
  const ctx = await createContext(doc.createElement("div") as HTMLElement, {
    width: w,
    height: h,
    scale,
    backgroundColor: pageBackground(doc, win),
    font: false,
    timeout: 3000,
    fetchFn: createFetchFn(doc, deadline - 1000),
    filter: hooks.filter,
    onCloneEachNode: hooks.onCloneEachNode,
    // Safari redraws once per embedded image, 100 ms apart, so its decoder catches up: at most 3.
    onEmbedNode: () => {
      ctx.drawImageCount = Math.min(ctx.drawImageCount, 3);
    },
    // Nested scrollers drawn at their scroll position.
    features: { restoreScrollPosition: true },
    style: { transform: `translate(${-o.view.x}px,${-o.view.y}px)` },
  });
  (ctx as { node: Node }).node = doc.documentElement;
  ctx.sandbox = sandbox;
  try {
    const canvas = await domToCanvas(ctx);
    if (hooks.broken()) return { ok: false, reason: "failed" };
    const shrink = (f: number): Canvasish => {
      const c = doc.createElement("canvas");
      c.width = Math.max(16, Math.floor(canvas.width * f));
      c.height = Math.max(16, Math.floor(canvas.height * f));
      c.getContext("2d")?.drawImage(canvas, 0, 0, c.width, c.height);
      return c;
    };
    const out = await encode(canvas, shrink);
    if (!out) return { ok: false, reason: "too_large" };
    return {
      ok: true,
      shot: {
        ...out,
        highlight: highlightOf(o.view.r, w, h),
        point: pointOf(o.view.p, w, h),
      },
    };
  } finally {
    destroyContext(ctx);
    sandbox.remove();
  }
}
