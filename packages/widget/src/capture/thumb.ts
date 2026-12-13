import type { Screenshot } from "@overmark/shared";
import { adopt, button, fit, type Marks, make, paint } from "./draw";
import * as S from "./strings";
import type { Shot, ShotState, SlotActions } from "./types";
import { openViewer } from "./viewer";

// The composer's screenshot slot and a thread's thumbnail (screenshots design §7.1, §7.2), built
// with the DOM inside our shadow root; the main bundle only hands over an empty element.

/** Decoded images: at most 3 per tab, the oldest closed when a fourth arrives (§7.2). */
const cache = new Map<string, Promise<ImageBitmap>>();
const shots = new WeakMap<Shot, Promise<ImageBitmap>>();

function cached(id: string, make: () => Promise<ImageBitmap>): Promise<ImageBitmap> {
  let hit = cache.get(id);
  if (hit) cache.delete(id);
  else {
    hit = make();
    hit.catch(() => cache.delete(id));
  }
  cache.set(id, hit);
  while (cache.size > 3) {
    const [oldest, p] = cache.entries().next().value as [string, Promise<ImageBitmap>];
    cache.delete(oldest);
    void p.then(
      (b) => b.close(),
      () => {},
    );
  }
  return hit;
}

const decodeShot = (shot: Shot) => {
  let p = shots.get(shot);
  if (!p) {
    p = createImageBitmap(shot.blob);
    shots.set(shot, p);
  }
  return p;
};

function canvasButton(doc: Document, label: string, w: number, h: number) {
  const b = button(doc, "shot-img", label);
  const c = make(doc, "canvas");
  c.style.setProperty("width", `${w}px`);
  c.style.setProperty("height", `${h}px`);
  b.append(c);
  return { b, c };
}

export function slot(el: HTMLElement, state: ShotState | null, actions: SlotActions): void {
  adopt(el);
  const doc = el.ownerDocument;
  const root = el.getRootNode() as ShadowRoot;
  const hadFocus = el.contains(root.activeElement);
  el.replaceChildren();
  if (!state) return;
  if (state.s === "failed") {
    el.append(make(doc, "p", "shot-note", state.why === "csp" ? S.csp : S.failed));
    return;
  }
  if (state.s === "removed") {
    const p = make(doc, "p", "shot-note", `${S.removed} · `);
    const back = button(doc, "shot-link", S.addBack, S.addBack);
    back.onclick = () => actions.set({ s: "ready", v: state.v });
    p.append(back);
    el.append(p);
    if (hadFocus) back.focus();
    return;
  }
  const row = make(doc, "div", "shot-row");
  const frame = make(doc, "div", "shot-frame");
  const text = make(doc, "div", "shot-text");
  row.append(frame, text);
  el.append(row);
  if (state.s === "busy") {
    // The thumbnail's size to come (the viewport's shape), so nothing moves when it is drawn.
    const v = doc.defaultView as Window;
    const box = fit(v.innerWidth, v.innerHeight, 120, 75);
    frame.style.setProperty("width", `${box.w}px`);
    frame.style.setProperty("height", `${box.h}px`);
    frame.classList.add("busy");
    frame.append(make(doc, "span", "shot-spin"));
    text.append(make(doc, "p", "shot-title", S.taking));
    return;
  }
  const shot = state.v;
  const size = fit(shot.width, shot.height, 120, 75);
  const { b, c } = canvasButton(doc, S.preview, size.w, size.h);
  const remove = button(doc, "shot-x", S.remove, "×");
  remove.onclick = () => actions.set({ s: "removed", v: shot });
  frame.append(b, remove);
  text.append(
    make(doc, "p", "shot-title", S.attached),
    make(doc, "p", "shot-note", actions.mask ? S.masked : S.maskedPasswords),
  );
  const marks: Marks = { highlight: shot.highlight, point: shot.point };
  void decodeShot(shot).then(
    (bmp) => {
      paint(c, bmp, size.w, size.h, marks, true);
      b.onclick = () => openViewer(b, bmp, marks);
    },
    () => {},
  );
  if (hadFocus) b.focus();
}

/** `load` rejects with the HTTP status of the failure (0 for no answer). */
export function thumb(
  el: HTMLElement,
  s: Screenshot,
  load: () => Promise<Blob>,
  remove?: (said: string) => Promise<string | null>,
): void {
  adopt(el);
  const doc = el.ownerDocument;
  const size = fit(s.width, s.height, 280, 175);
  const marks: Marks = { highlight: s.highlight, point: s.point };
  const show = () => {
    const { b, c } = canvasButton(doc, S.open, size.w, size.h);
    b.classList.add("loading");
    el.replaceChildren(b);
    cached(s.id, () => load().then((blob) => createImageBitmap(blob))).then(
      (bmp) => {
        if (!b.isConnected) return;
        b.classList.remove("loading");
        paint(c, bmp, size.w, size.h, marks, true);
        b.onclick = () => openViewer(b, bmp, marks, remove && (() => remove(S.removedNow)));
      },
      (status: unknown) => {
        if (!el.contains(b)) return;
        const focus = el.contains((el.getRootNode() as ShadowRoot).activeElement);
        if (status === 404) {
          el.replaceChildren(make(doc, "p", "shot-note", S.gone));
          return;
        }
        const p = make(doc, "p", "shot-note", `${S.loadFailed} · `);
        const again = button(doc, "shot-link", S.retry, S.retry);
        again.onclick = () => {
          show();
          (el.querySelector("button") as HTMLButtonElement | null)?.focus();
        };
        p.append(again);
        el.replaceChildren(p);
        if (focus) again.focus();
      },
    );
  };
  show();
}
