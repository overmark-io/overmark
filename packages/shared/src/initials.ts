// Initials for an avatar (restyle design §6.3), shared by dashboard and widget so the same person
// reads the same in both (review N6): the first letter of the first and of the last word, upper
// case; one word gives one letter. Whole code points, so an emoji or astral letter is not split.
// Zod-free: the widget imports it.

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0] ? Array.from(parts[0])[0] : "";
  const last = parts.length > 1 ? Array.from(parts[parts.length - 1] ?? "")[0] : "";
  return `${first ?? ""}${last ?? ""}`.toLocaleUpperCase() || "?";
}
