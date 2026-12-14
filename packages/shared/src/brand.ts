/** The two nested pin silhouettes. Use currentColor for both paths for a one-ink print. */
export const mark = {
  viewBox: "0 0 34 34",
  ring: "M0 34V17A17 17 0 1 1 17 34ZM7 27H17A10 10 0 1 0 7 17Z",
  pin: "M12 22V17a5 5 0 1 1 5 5Z",
} as const;

/** Keep the name as real text for accessible HTML and email clients that block images. */
export const wordmark = { mark, name: "Overmark" } as const;

export function markSvg(monochrome = false): string {
  return `<svg class="mark" viewBox="${mark.viewBox}" aria-hidden="true" focusable="false"><path fill="currentColor" fill-rule="evenodd" d="${mark.ring}"/><path fill="${monochrome ? "currentColor" : "var(--signal)"}" d="${mark.pin}"/></svg>`;
}
