import { button, type Marks, make, paint } from "./draw";
import * as S from "./strings";

// The lightbox (screenshots design §7.2): a full-view dialog in our shadow root. The image is
// fitted; Fit, 100 %, zoom in and out, the highlight switch, Remove (when allowed) and Close;
// wheel and pinch zoom around the pointer, drag to pan; keys + − 0 arrows Esc. Focus stays
// inside and goes back to what opened it. No animation on zoom or pan: they follow the hand or
// the key at once.

const STEP = 1.25;

/** Removes the screenshot; resolves to null when done, else the message to show (R-fixes 10). */
export type Remove = () => Promise<string | null>;

export function openViewer(
  opener: HTMLElement,
  bmp: ImageBitmap,
  marks: Marks,
  remove?: Remove,
): void {
  const doc = opener.ownerDocument;
  const win = doc.defaultView as Window;
  const root = opener.closest(".root");
  if (!root) return;
  // Where focus goes when the opener is gone (the thread, after a removal).
  const home = opener.closest<HTMLElement>("[role=dialog]");
  const ratio = win.devicePixelRatio || 1;
  // 100 %: one image pixel per device pixel.
  const baseW = bmp.width / ratio;
  const baseH = bmp.height / ratio;
  let show = true;

  const layer = make(doc, "div", "viewer");
  layer.setAttribute("role", "dialog");
  layer.setAttribute("aria-modal", "true");
  layer.setAttribute("aria-label", S.dialog);
  // Focusable, so a press on the image keeps focus (and the keys) in the dialog (review R3).
  layer.tabIndex = -1;
  const bar = make(doc, "div", "viewer-bar");
  const bFit = button(doc, "vbtn", S.fit, S.fit);
  const bActual = button(doc, "vbtn", S.actual, S.actual);
  const bOut = button(doc, "vbtn icon", S.zoomOut, "−");
  const level = make(doc, "span", "viewer-zoom");
  level.setAttribute("aria-live", "polite");
  const bIn = button(doc, "vbtn icon", S.zoomIn, "+");
  const bMarks = button(doc, "vbtn marks", S.highlight, "");
  bMarks.append(
    make(doc, "span", "long", S.highlight),
    make(doc, "span", "short", S.highlightShort),
  );
  bMarks.setAttribute("aria-pressed", "true");
  const bClose = button(doc, "vbtn icon close", S.close, "×");
  const sep = () => make(doc, "span", "viewer-sep");
  // The tools scroll sideways on a narrow screen; Remove and Close stay in view.
  const tools = make(doc, "div", "viewer-tools");
  tools.append(bFit, bActual, sep(), bOut, level, bIn, sep(), bMarks);
  bar.append(tools);
  if (remove) bar.append(confirmRemove(doc, bar, tools, remove, () => close(true)));
  bar.append(bClose);
  const stage = make(doc, "div", "viewer-stage");
  const canvas = make(doc, "canvas", "viewer-img");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", S.image);
  stage.append(canvas);
  layer.append(bar, stage);
  if (!marks.highlight && !marks.point) bMarks.hidden = true;

  // Painted once the canvas is in the shadow root: the colours are its inherited tokens.
  const draw = () => paint(canvas, bmp, baseW, baseH, marks, show, { w: bmp.width, h: bmp.height });

  let z = 1;
  let tx = 0;
  let ty = 0;
  let fitZ = 1;
  const view = () => ({ w: stage.clientWidth, h: stage.clientHeight });
  const bounds = () => ({ lo: Math.min(fitZ, 1), hi: Math.max(fitZ * 4, 1) });
  /** Keep the image on screen: centred when smaller than the view, edges inside when larger. */
  const clamp = () => {
    const v = view();
    const w = baseW * z;
    const h = baseH * z;
    tx = w <= v.w ? (v.w - w) / 2 : Math.min(0, Math.max(v.w - w, tx));
    ty = h <= v.h ? (v.h - h) / 2 : Math.min(0, Math.max(v.h - h, ty));
  };
  const apply = () => {
    clamp();
    canvas.style.setProperty("transform", `translate(${tx}px,${ty}px) scale(${z})`);
    level.textContent = S.zoom(Math.round(z * 100));
    const b = bounds();
    bOut.disabled = z <= b.lo + 1e-6;
    bIn.disabled = z >= b.hi - 1e-6;
    stage.classList.toggle("pannable", baseW * z > view().w + 1 || baseH * z > view().h + 1);
  };
  /** Zoom to `next` keeping the image point under (`px`, `py`) in place. */
  const zoomTo = (next: number, px = view().w / 2, py = view().h / 2) => {
    const b = bounds();
    const n = Math.min(b.hi, Math.max(b.lo, next));
    tx = px - ((px - tx) * n) / z;
    ty = py - ((py - ty) * n) / z;
    z = n;
    apply();
  };
  const toFit = () => {
    const v = view();
    fitZ = Math.min(v.w / baseW, v.h / baseH);
    z = Math.min(fitZ, 1);
    apply();
  };

  bFit.onclick = toFit;
  bActual.onclick = () => zoomTo(1);
  bIn.onclick = () => zoomTo(z * STEP);
  bOut.onclick = () => zoomTo(z / STEP);
  bMarks.onclick = () => {
    show = !show;
    bMarks.setAttribute("aria-pressed", String(show));
    draw();
  };

  /** `removed`: the thumbnail goes away, so focus goes to the thread instead. */
  const close = (removed?: boolean) => {
    win.removeEventListener("resize", onResize);
    layer.remove();
    (!removed && opener.isConnected ? opener : home)?.focus({ preventScroll: true });
  };
  bClose.onclick = () => close();
  const onResize = () => {
    const was = z <= fitZ + 1e-6;
    const v = view();
    fitZ = Math.min(v.w / baseW, v.h / baseH);
    if (was) z = Math.min(fitZ, 1);
    apply();
  };
  win.addEventListener("resize", onResize);

  layer.addEventListener("keydown", (e) => {
    const k = e.key;
    let done = true;
    if (k === "Escape") {
      // Escape leaves the removal question first.
      const no = bar.querySelector<HTMLButtonElement>(".viewer-ask:not([hidden]) .vbtn");
      if (no) no.click();
      else close();
    } else if (k === "+" || k === "=") zoomTo(z * STEP);
    else if (k === "-" || k === "_") zoomTo(z / STEP);
    else if (k === "0") toFit();
    else if (k === "1") zoomTo(1);
    else if (k.startsWith("Arrow")) {
      const d = 48;
      tx += k === "ArrowLeft" ? d : k === "ArrowRight" ? -d : 0;
      ty += k === "ArrowUp" ? d : k === "ArrowDown" ? -d : 0;
      apply();
    } else if (k === "Tab") {
      // Focus stays in the dialog.
      const items = [...bar.querySelectorAll<HTMLButtonElement>("button")].filter(
        (b) => !b.disabled && !b.closest("[hidden]"),
      );
      const active = (layer.getRootNode() as ShadowRoot).activeElement;
      const i = items.indexOf(active as HTMLButtonElement);
      const next = items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length];
      next?.focus();
    } else done = false;
    if (done) {
      e.preventDefault();
      e.stopPropagation();
    }
  });

  // Wheel and pinch zoom around the pointer; drag pans.
  stage.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      zoomTo(
        z * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)),
        e.clientX - r.left,
        e.clientY - r.top,
      );
    },
    { passive: false },
  );
  // No wheel reaches the host page while the dialog is open (review R13).
  layer.addEventListener("wheel", (e) => e.preventDefault(), { passive: false });
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch = 0;
  let moved = false;
  // Where the press started: with the pointer captured, `pointerup` always targets the stage.
  let onDark = false;
  stage.addEventListener("pointerdown", (e) => {
    onDark = e.target === stage;
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    moved = false;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      pinch = Math.hypot(a.x - b.x, a.y - b.y);
    }
  });
  stage.addEventListener("pointermove", (e) => {
    const last = pointers.get(e.pointerId);
    if (!last) return;
    const now = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, now);
    if (Math.abs(now.x - last.x) + Math.abs(now.y - last.y) > 0) moved = true;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const r = stage.getBoundingClientRect();
      if (pinch) zoomTo((z * d) / pinch, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
      pinch = d;
    } else {
      tx += now.x - last.x;
      ty += now.y - last.y;
      apply();
    }
  });
  const up = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    pinch = 0;
    // A click on the dark area around the image closes, like most lightboxes; one on the image
    // does not (review R2).
    if (!moved && onDark && e.type === "pointerup" && !pointers.size) close();
  };
  stage.addEventListener("pointerup", up);
  stage.addEventListener("pointercancel", up);
  stage.addEventListener("dblclick", () => (z <= fitZ + 1e-6 ? zoomTo(1) : toFit()));

  root.append(layer);
  draw();
  toFit();
  bClose.focus({ preventScroll: true });
}

/**
 * "Remove" and its question in the bar (R-fixes 10): the tools give way to "Remove the
 * screenshot?" with Cancel (focused) and Remove. A failure stays in the question.
 */
function confirmRemove(
  doc: Document,
  bar: HTMLElement,
  tools: HTMLElement,
  remove: Remove,
  done: () => void,
): HTMLElement {
  const wrap = make(doc, "div", "viewer-remove");
  const ask = button(doc, "vbtn", S.remove, S.removeShort);
  const q = make(doc, "div", "viewer-ask");
  q.setAttribute("role", "group");
  q.setAttribute("aria-label", S.removeAsk);
  const no = button(doc, "vbtn", S.cancel, S.cancel);
  const yes = button(doc, "vbtn danger", S.remove, S.removeShort);
  const msg = make(doc, "span", "viewer-msg");
  msg.setAttribute("role", "alert");
  q.append(make(doc, "span", "viewer-q", S.removeAsk), msg, no, yes);
  q.hidden = true;
  wrap.append(ask, q);
  const show = (on: boolean) => {
    q.hidden = !on;
    ask.hidden = on;
    tools.hidden = on;
    bar.classList.toggle("asking", on);
    msg.textContent = "";
    (on ? no : ask).focus({ preventScroll: true });
  };
  ask.onclick = () => show(true);
  no.onclick = () => show(false);
  yes.onclick = async () => {
    if (yes.disabled) return;
    yes.disabled = true;
    yes.setAttribute("aria-busy", "true");
    let text: string | null;
    try {
      text = await remove();
    } catch {
      text = S.removeFailed;
    }
    yes.disabled = false;
    yes.removeAttribute("aria-busy");
    if (text) {
      msg.textContent = text;
      no.focus({ preventScroll: true });
    } else done();
  };
  return wrap;
}
