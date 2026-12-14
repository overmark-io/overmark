import { createHash } from "node:crypto";
import { markSvg } from "@overmark/shared/brand";
import { dashboardCss } from "@overmark/shared/tokens";
import { describe, expect, it } from "vitest";
import { renderPage } from "./pages";

// Dashboard design SA10: the server pages wear the dashboard's tokens, with dark mode.

describe("server pages", () => {
  const page = renderPage({
    title: "Sign in",
    body: ["Hello **there**"],
    form: { action: "/x", fields: { token: "t" }, button: "Go" },
    quietLink: { href: "https://o.test/forgot-password", label: "Forgot password?" },
  });

  it("shares the dashboard theme and mark, preserving guest button colours", () => {
    expect(page.html).toContain(dashboardCss());
    expect(page.html).toContain(markSvg());
    const guest = renderPage(
      { title: "Confirm", body: [] },
      { brandName: "Acme", color: "#ffcc00", logoUrl: null },
    );
    expect(guest.html).toContain("--primary:#ffcc00;--primary-foreground:#111827");
    expect(guest.html).not.toContain(markSvg());
    expect(guest.html).toContain('<body class="auth">');
  });

  it("the style block is allowed by its hash, nothing inline otherwise", () => {
    const css = /<style>([^<]*)<\/style>/.exec(page.html)?.[1] ?? "";
    expect(page.html.match(/<style>/g)).toHaveLength(1);
    expect(page.html).not.toMatch(/<link|<img|@font-face|url\(/i);
    const hash = createHash("sha256").update(css).digest("base64");
    expect(page.headers["Content-Security-Policy"]).toBe(
      `default-src 'none'; style-src 'sha256-${hash}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
    );
    expect(page.html).not.toMatch(/\sstyle="/);
  });

  it("a quiet link opens in a new tab without an opener", () => {
    expect(page.html).toContain(
      '<a class="link" href="https://o.test/forgot-password" target="_blank" rel="noopener">Forgot password?</a>',
    );
  });
});
