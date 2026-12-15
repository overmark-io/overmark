// Icons drawn as the product draws them, as static SVG strings (no user text ever goes in).
// `widget`: packages/widget/src/ui/icons.tsx (MIT), 16 px grid, 1.5 px stroke.
// `dash`: the lucide-react 1.74.0 icons the dashboard uses (ISC), 24 px grid, strokeWidth 1.5.
// `marker`: apps/dashboard/src/comments/StatusMarker.tsx.

const svg = (box: number, body: string, cls = "") =>
  `<svg${cls ? ` class="${cls}"` : ""} viewBox="0 0 ${box} ${box}" aria-hidden="true" focusable="false">${body}</svg>`;
const paths = (...d: string[]) => d.map((p) => `<path d="${p}"/>`).join("");

export const widget = {
  close: svg(16, paths("m4 4 8 8M12 4l-8 8")),
  check: svg(16, paths("m3.25 8.5 3 3 6.5-7")),
  send: svg(16, paths("M8 13V3.5M4 7.25 8 3.25l4 4")),
  bell: svg(
    16,
    paths(
      "M4 6.5a4 4 0 0 1 8 0c0 3.25 1.25 4.5 1.25 4.5H2.75S4 9.75 4 6.5ZM6.5 13.25a1.6 1.6 0 0 0 3 0",
    ),
  ),
  inbox: svg(
    16,
    paths(
      "M1.75 9.25 3.6 3.4a1 1 0 0 1 .95-.65h6.9a1 1 0 0 1 .95.65l1.85 5.85v3a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1v-3Z",
      "M1.75 9.25h3.5l1 1.5h3.5l1-1.5h3.5",
    ),
  ),
};

export const dash = {
  check: svg(24, paths("M20 6 9 17l-5-5")),
  reopen: svg(24, paths("M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5")),
  more: svg(
    24,
    '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  ),
  external: svg(
    24,
    paths("M15 3h6v6", "M10 14 21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"),
  ),
  back: svg(24, paths("m12 19-7-7 7-7", "M19 12H5")),
  key: svg(
    24,
    `${paths("M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z")}<circle class="solid" cx="16.5" cy="7.5" r=".5"/>`,
  ),
  replies: svg(
    24,
    paths(
      "M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z",
    ),
  ),
};

/** The status marker: the pin's shape, filled; a check when resolved. */
export const marker = (resolved: boolean) =>
  svg(
    14,
    `<path class="fill" d="M7 .75a6.25 6.25 0 0 1 0 12.5H2.25a1.5 1.5 0 0 1-1.5-1.5V7A6.25 6.25 0 0 1 7 .75z"/>${resolved ? '<path class="tick" d="m4.6 7.2 1.7 1.7 3.2-3.4"/>' : ""}`,
    resolved ? "marker resolved" : "marker",
  );
