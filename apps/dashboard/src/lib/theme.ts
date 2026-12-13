// The theme (dashboard design §5.2, SA8): System, Light or Dark. An explicit choice lives in the
// cookie `overmark-theme`, which the server reads to paint `<html data-theme>` before any
// script runs; System deletes it and follows `prefers-color-scheme`.

export type Theme = "system" | "light" | "dark";

const COOKIE = "overmark-theme";
const YEAR = 365 * 24 * 3600;

export function readTheme(): Theme {
  const match = /(?:^|;\s*)overmark-theme=(light|dark)(?:;|$)/.exec(document.cookie);
  return (match?.[1] as Theme | undefined) ?? "system";
}

export function applyTheme(theme: Theme): void {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  if (theme === "system") {
    // biome-ignore lint/suspicious/noDocumentCookie: the server reads this cookie (SA8); not a credential.
    document.cookie = `${COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
    delete document.documentElement.dataset.theme;
  } else {
    // biome-ignore lint/suspicious/noDocumentCookie: as above.
    document.cookie = `${COOKIE}=${theme}; Path=/; Max-Age=${YEAR}; SameSite=Lax${secure}`;
    document.documentElement.dataset.theme = theme;
  }
}
