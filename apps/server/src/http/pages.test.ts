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

  it("light and dark tokens, the pin mark, and the brand colour on the button", () => {
    expect(page.html).toContain("color-scheme:light dark");
    expect(page.html).toContain("@media (prefers-color-scheme: dark)");
    expect(page.html).toContain("--canvas:#F6F7F9");
    expect(page.html).toContain("--canvas:#121316");
    expect(page.html).toMatch(/<svg class="mark"[^>]*aria-hidden="true"/);
    expect(page.html).toContain("background:#2563EB");
  });

  it("the style block is allowed by its hash, nothing inline otherwise", () => {
    const css = /<style>([^<]*)<\/style>/.exec(page.html)?.[1] ?? "";
    const { createHash } = require("node:crypto") as typeof import("node:crypto");
    const hash = createHash("sha256").update(css).digest("base64");
    expect(page.headers["Content-Security-Policy"]).toContain(`style-src 'sha256-${hash}'`);
    expect(page.html).not.toMatch(/\sstyle="/);
  });

  it("a quiet link opens in a new tab without an opener", () => {
    expect(page.html).toContain(
      '<a class="link" href="https://o.test/forgot-password" target="_blank" rel="noopener">Forgot password?</a>',
    );
  });
});
