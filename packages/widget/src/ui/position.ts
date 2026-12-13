// Where the toolbar docks (widget design §14): a side of the visual viewport and an alignment
// along it, 12 positions. Pure, so it is unit-tested without layout. `placement()` turns one into
// the custom properties the stylesheet places the dock and everything hanging off it with.

import * as S from "../core/strings";

export type Side = "top" | "right" | "bottom" | "left";
/** `at`: 0 start (left or top), 1 centre, 2 end (right or bottom). */
export interface Pos {
  side: Side;
  at: number;
}

export const SIDES: Side[] = ["top", "right", "bottom", "left"];
export const vertical = (s: Side) => s === "left" || s === "right";

/** The `data-position` value: `bottom-right`, `left-center`, … */
export const posName = (p: Pos) =>
  `${p.side}-${(vertical(p.side) ? ["top", "center", "bottom"] : ["left", "center", "right"])[p.at]}`;
/** The accessible name: "Bottom, right", "Left, middle". */
export const posLabel = (p: Pos) =>
  `${S.sides[SIDES.indexOf(p.side)]}, ${S.along[+vertical(p.side)]?.[p.at]}`;

export const ALL: Pos[] = SIDES.flatMap((side) => [0, 1, 2].map((at) => ({ side, at })));

/** One of the 12 names, or null (the caller then uses the default). */
export const parsePos = (v: string | null | undefined): Pos | null =>
  ALL.find((p) => posName(p) === v) ?? null;

/**
 * What is drawn for a chosen position (null: none chosen). Without one: bottom right (bottom left
 * on right-to-left pages); on narrow screens bottom centre, except the launcher, which keeps the
 * corner. Narrow screens show left and right at the bottom; the choice itself stays stored.
 */
export function effective(place: Pos | null, narrow: boolean, rtl: boolean, launcher = false): Pos {
  if (!place) return { side: "bottom", at: narrow && !launcher ? 1 : rtl ? 0 : 2 };
  return narrow && vertical(place.side)
    ? { side: "bottom", at: place.side === "left" ? 0 : 2 }
    : place;
}

/** The position nearest a point (where the toolbar was dropped) in a `w` × `h` view. */
export function nearest(x: number, y: number, w: number, h: number, narrow = false): Pos {
  const d = [y, w - x, h - y, x];
  let i = 0;
  for (let j = 1; j < 4; j++) if ((d[j] as number) < (d[i] as number) && !(narrow && j % 2)) i = j;
  const t = i % 2 ? y / h : x / w;
  return { side: SIDES[i] as Side, at: t < 1 / 3 ? 0 : t > 2 / 3 ? 2 : 1 };
}

/**
 * Where an arrow key moves from `p`, or null (not an arrow, or nothing that way). Along the side
 * it steps start, centre, end, and past the end turns the corner onto the next side; across, it
 * goes to the opposite side at the same alignment. Narrow screens stay on the top and bottom.
 */
export function step({ side, at }: Pos, key: string, narrow = false): Pos | null {
  const k = ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"].indexOf(key);
  if (k < 0) return null;
  const v = vertical(side);
  const d = k > 1 ? 1 : -1;
  // A horizontal key along the top or bottom, a vertical one along the left or right.
  if (k % 2 === +v) {
    const to = at + d;
    if (to >= 0 && to < 3) return { side, at: to };
    if (narrow) return null;
    return {
      side: SIDES[(k + 3) % 4] as Side,
      at: side === "top" || side === "left" ? 0 : 2,
    };
  }
  const far = SIDES[(k + 3) % 4] as Side;
  return far === side ? null : { side: far, at };
}

/**
 * The custom properties for a position, written on the root (`app/start.ts`). The dock and the
 * panel span the view inside its edges (16 px, 12 px narrow, or the safe area: static CSS).
 * - `--om-dd`, `--om-da`: the dock's flex direction (the toolbar at its side, a session card
 *   after it, away from the edge) and alignment along the side.
 * - `--om-pm`: the panel's, the page composer's and the toast's margins: the toolbar and 8 px on its side,
 *   0 at the aligned end, `auto` elsewhere (centred when the toolbar is); `--om-tm`: the docked
 *   thread's, 368 px further (beside the 360 px panel), inwards on the top and bottom.
 * - `--om-mn`: the ⋯ menu at its button (at the right on narrow screens, where the toolbar is
 *   nearly as wide as the screen).
 * - `--om-tt`: the toast's margins while the ⋯ menu, the panel, a docked layer or the session card
 *   is open: the corner across from the toolbar (far edge, far end; right or bottom when centred).
 *   `--om-ts`: under a narrow sheet: the top of the view, below a toolbar there.
 * - `--om-o`, `--om-mo`: transform origins; `--om-in`: the entry offset, from the toolbar's side.
 */
export function placement({ side, at }: Pos, narrow: boolean): Record<string, string> {
  const v = vertical(side);
  const i = SIDES.indexOf(side);
  const end = SIDES[(v ? 0 : 3) - (at ? (v ? -2 : 2) : 0)] as Side;
  const me = narrow ? "right" : end;
  const box = (o: Record<string, string>) => SIDES.map((s) => o[s] ?? "auto").join(" ");
  const bar = "calc(var(--om-bar) + 8px)";
  const pm: Record<string, string> = at === 1 ? { [side]: bar } : { [end]: "0", [side]: bar };
  return {
    "--om-dd": ["column-reverse", "row", "column", "row-reverse"][i] as string,
    "--om-da": ["flex-start", "center", "flex-end"][at] as string,
    "--om-pm": box(pm),
    "--om-tm": box(
      v
        ? { ...pm, [side]: `calc(var(--om-bar) + 376px)` }
        : {
            ...pm,
            ...(at === 1 ? { right: "min(50% + 172px, 100% - 372px)" } : { [end]: "368px" }),
          },
    ),
    "--om-mn": box({ [side]: "calc(100% + 8px)", [me]: "0" }),
    "--om-tt": box({
      [SIDES[(i + 2) % 4] as Side]: "0",
      [SIDES[((at > 1 ? 3 : 1) + +v) % 4] as Side]: "0",
    }),
    "--om-ts": `${i ? 0 : bar} auto auto`,
    "--om-o": `${side} ${at === 1 ? "center" : end}`,
    "--om-mo": `${side} ${me}`,
    "--om-in": ["0 -4px", "4px 0", "0 4px", "-4px 0"][i] as string,
  };
}
