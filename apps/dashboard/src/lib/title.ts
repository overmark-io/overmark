// The document title (dashboard design §7, §8): screens set their base title as text; the unread
// count is put in front as `(<n>) ` while the inbox has unread threads.

let base = "Overmark";
let unread = 0;

function apply(): void {
  if (typeof document === "undefined") return;
  const n = unread >= 100 ? "99+" : String(unread);
  document.title = unread > 0 ? `(${n}) ${base}` : base;
}

/** A screen's title, e.g. "Members · Acme"; " · Overmark" is added. Empty: just "Overmark". */
export function setTitle(title: string): void {
  base = title ? `${title} · Overmark` : "Overmark";
  apply();
}

export function setUnreadInTitle(total: number): void {
  unread = total;
  apply();
}
