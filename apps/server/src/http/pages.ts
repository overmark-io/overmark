import { createHash } from "node:crypto";
import { buttonTextColor } from "../mail/contrast";
import { type Branding, OVERMARK_BRANDING } from "../services/branding";

// Small self-contained HTML pages the server answers with itself, for the emailed links that
// must not act on a bare GET (review N4) and the widget's sign-in popup (widget design §4.6).
// No external asset, no framing; one inline style block allowed by its hash, and on the
// popup's hand-off page one static inline script allowed by its hash. They carry Overmark's
// default branding, like the account emails, and work on a phone.

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

/**
 * The dashboard's tokens (dashboard design §9.2, SA10), light and dark. The brand colour stays a
 * parameter: the button uses it, with a text colour picked for contrast.
 */
function styles(branding: Branding): string {
  const color = branding.color;
  return [
    "*{box-sizing:border-box}",
    ":root{color-scheme:light dark;--canvas:#F6F7F9;--bg:#FFFFFF;--bg-2:#F1F2F5;--fg:#16181D;--fg-2:#5B6170;--line:rgb(0 0 0/.08);--field:#7C8292;--accent:#2563EB;--accent-fg:#1D4ED8;--focus:#2563EB;--warn-soft:#FDF3E7;--warn-fg:#7A3A04;--danger-soft:#FDECEC;--danger:#B91C1C;--shadow-1:0 0 0 1px rgb(0 0 0/.05),0 1px 2px rgb(0 0 0/.05)}",
    "@media (prefers-color-scheme: dark){:root{--canvas:#121316;--bg:#1B1D22;--bg-2:#24272D;--fg:#F2F3F5;--fg-2:#A8AEBB;--line:#2B2E35;--field:#7F8696;--accent:#2F6BEA;--accent-fg:#8AB4FF;--focus:#8AB4FF;--warn-soft:#2E2416;--warn-fg:#F2A65A;--danger-soft:#3A1F1F;--danger:#FF8F85;--shadow-1:0 0 0 1px rgb(255 255 255/.06)}}",
    "html{-webkit-text-size-adjust:100%}",
    `body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;background:var(--canvas);color:var(--fg);font:14px/20px ${FONT};-webkit-font-smoothing:antialiased}`,
    "main{width:100%;max-width:400px}",
    ".brand{display:flex;align-items:center;justify-content:center;gap:8px;margin:0 0 20px;font-weight:600;font-size:14px;line-height:20px}",
    ".mark{flex:none;width:18px;height:18px;fill:var(--accent)}",
    ".card{background:var(--bg);border-radius:12px;box-shadow:var(--shadow-1);padding:24px}",
    "h1{margin:0 0 12px;font-size:20px;line-height:28px;font-weight:600;letter-spacing:-0.01em;text-wrap:balance}",
    "p{margin:0 0 12px;text-wrap:pretty}",
    ".muted{color:var(--fg-2);font-size:13px;line-height:18px}",
    ".notice{margin:16px 0;padding:12px;border-radius:8px;background:var(--warn-soft);color:var(--fg)}",
    ".notice strong{color:var(--warn-fg)}",
    "form{margin:20px 0 8px}",
    ".continue{margin-top:20px}",
    `.button{display:flex;align-items:center;justify-content:center;width:100%;height:40px;padding:0 16px;border:0;border-radius:8px;background:${color};color:${buttonTextColor(color)};font:500 14px/20px ${FONT};text-align:center;text-decoration:none;cursor:pointer;touch-action:manipulation;transition:background-color 120ms,transform 80ms ease-out}`,
    `.button:hover{background:color-mix(in oklch,${color} 88%,black)}`,
    ".button:active{transform:scale(.97)}",
    ".button:focus-visible,.link:focus-visible,.field input:focus-visible{outline:2px solid var(--focus);outline-offset:2px}",
    "ol{margin:0 0 12px;padding-left:20px}li{margin:0 0 4px}",
    "footer{margin:16px 4px 0;color:var(--fg-2);font-size:13px}",
    ".error{margin:16px 0;padding:12px;border-radius:8px;background:var(--danger-soft);color:var(--danger)}",
    ".field{display:block;margin:0 0 16px}",
    ".field span{display:block;margin:0 0 6px;font-weight:500;font-size:13px;line-height:18px}",
    `.field input{display:block;width:100%;height:40px;padding:0 10px;border:1px solid var(--field);border-radius:8px;background:var(--bg);color:var(--fg);font:16px/20px ${FONT}}`,
    ".field input:focus{border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in oklch,var(--accent) 22%,transparent)}",
    ".quiet{margin:12px 0 0;text-align:center}",
    `.link{display:inline-block;min-height:40px;padding:10px 12px;border:0;background:none;color:var(--accent-fg);font:500 13px/18px ${FONT};text-decoration:underline;text-underline-offset:3px;cursor:pointer;touch-action:manipulation;border-radius:6px}`,
    ".divider{margin:24px 0 0;padding:20px 0 0;border-top:1px solid var(--line)}",
    ".no-opener{display:none}html.orphan .no-opener{display:block}html.orphan .with-opener{display:none}",
    "@media (prefers-reduced-motion: reduce){.button{transition:none}.button:active{transform:none}}",
  ].join("");
}

/** The pin mark (dashboard design §9.6): the widget's pin shape, drawn inline. */
const MARK =
  '<svg class="mark" viewBox="0 0 18 18" aria-hidden="true" focusable="false"><path d="M9 1a8 8 0 0 1 0 16H3a2 2 0 0 1-2-2V9a8 8 0 0 1 8-8z"/></svg>';

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch,
  );

/** Text with **bold** spans; everything else escaped. */
const text = (value: string) => escapeHtml(value).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");

export interface PageField {
  name: string;
  label: string;
  type: "email" | "password" | "text";
  autocomplete: string;
  value?: string;
}

export interface PageForm {
  action: string;
  /** Hidden fields. */
  fields: Record<string, string>;
  /** Visible fields with labels, above the button. */
  inputs?: PageField[];
  button: string;
}

/** Values the hand-off script posts to the opener (widget design §4.6). */
export interface PageHandoff {
  code: string;
  state: string;
  origin: string;
}

/**
 * The one script a page may carry: it posts the connect code to the window that opened the
 * popup, to the validated origin only, and closes the popup. It reads its values from its own
 * `data-` attributes, so the text is static and allowed by its hash. Without an opener it shows
 * the "can't reach the site" message instead.
 */
export const HANDOFF_SCRIPT =
  '(function(){var s=document.currentScript,d=s.dataset,o=window.opener;if(!o||o.closed){document.documentElement.className="orphan";return}o.postMessage({overmark:"connect",code:d.code,state:d.state},d.origin);setTimeout(function(){window.close()},50)})();';

export const HANDOFF_SCRIPT_HASH = createHash("sha256").update(HANDOFF_SCRIPT).digest("base64");

export interface PageContent {
  title: string;
  /** Paragraphs; `**bold**` is allowed. */
  body: string[];
  /** A highlighted paragraph. */
  notice?: string[];
  /** Numbered steps. */
  steps?: string[];
  /** An error message above the form (`role="alert"`). */
  error?: string;
  /** A form that posts back to `action`; the only thing that acts. */
  form?: PageForm;
  /** A second, quieter form under the main one (a text button). */
  quietForm?: PageForm;
  /** A further form under a divider, styled as the main button (the magic-link form). */
  secondForm?: PageForm & { intro?: string };
  /** A plain link styled as the main button. */
  link?: { href: string; label: string };
  /** A quiet text link under everything, e.g. "Forgot password?"; opens in a new tab. */
  quietLink?: { href: string; label: string };
  /** Small print under the button. */
  footnote?: string;
  /** The hand-off script, with its values (connect popup only). */
  handoff?: PageHandoff;
  /** Seconds and target of a `<meta http-equiv="refresh">`. */
  refresh?: { seconds: number; url: string };
  /**
   * `Cross-Origin-Opener-Policy`; default `same-origin`. The connect popup needs `unsafe-none`
   * so `window.opener` survives (widget design §4.6).
   */
  coop?: "same-origin" | "unsafe-none";
}

function hidden(fields: Record<string, string>): string {
  return Object.entries(fields)
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`,
    )
    .join("");
}

function inputs(list: PageField[] | undefined): string {
  return (list ?? [])
    .map(
      (f) =>
        `<label class="field"><span>${escapeHtml(f.label)}</span><input type="${f.type}" name="${escapeHtml(f.name)}" autocomplete="${escapeHtml(f.autocomplete)}" required${f.value ? ` value="${escapeHtml(f.value)}"` : ""}></label>`,
    )
    .join("");
}

function formHtml(form: PageForm, buttonClass: string, formClass?: string): string {
  return `<form method="post" action="${escapeHtml(form.action)}"${formClass ? ` class="${formClass}"` : ""}>${hidden(form.fields)}${inputs(form.inputs)}<button class="${buttonClass}" type="submit">${escapeHtml(form.button)}</button></form>`;
}

export interface RenderedPage {
  html: string;
  headers: Record<string, string>;
}

export function renderPage(content: PageContent, branding: Branding = OVERMARK_BRANDING) {
  const css = styles(branding);
  const hash = createHash("sha256").update(css).digest("base64");
  const html = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex">',
    `<title>${escapeHtml(content.title)} · ${escapeHtml(branding.brandName)}</title>`,
    `<style>${css}</style>`,
    ...(content.refresh
      ? [
          `<meta http-equiv="refresh" content="${content.refresh.seconds}; url=${escapeHtml(content.refresh.url)}">`,
        ]
      : []),
    "</head>",
    "<body>",
    "<main>",
    `<p class="brand">${MARK}<span>${escapeHtml(branding.brandName)}</span></p>`,
    '<div class="card">',
    `<h1>${escapeHtml(content.title)}</h1>`,
    ...(content.handoff ? ['<div class="with-opener">'] : []),
    ...content.body.map((p) => `<p>${text(p)}</p>`),
    ...(content.handoff
      ? [
          "</div>",
          '<div class="no-opener"><p>This window can\'t reach the site. Close it and try again there.</p></div>',
        ]
      : []),
    ...(content.error
      ? [`<div class="error" role="alert"><p>${text(content.error)}</p></div>`]
      : []),
    ...(content.notice
      ? [`<div class="notice">${content.notice.map((p) => `<p>${text(p)}</p>`).join("")}</div>`]
      : []),
    ...(content.steps
      ? [`<ol>${content.steps.map((s) => `<li>${text(s)}</li>`).join("")}</ol>`]
      : []),
    ...(content.form ? [formHtml(content.form, "button")] : []),
    ...(content.quietForm ? [formHtml(content.quietForm, "link", "quiet")] : []),
    ...(content.secondForm
      ? [
          '<div class="divider">',
          ...(content.secondForm.intro ? [`<p>${text(content.secondForm.intro)}</p>`] : []),
          formHtml(content.secondForm, "button"),
          "</div>",
        ]
      : []),
    ...(content.link
      ? [
          `<p class="continue"><a class="button" href="${escapeHtml(content.link.href)}">${escapeHtml(content.link.label)}</a></p>`,
        ]
      : []),
    ...(content.footnote ? [`<p class="muted">${text(content.footnote)}</p>`] : []),
    ...(content.quietLink
      ? [
          // A new tab, so a popup keeps its opener (widget connect).
          `<p class="quiet"><a class="link" href="${escapeHtml(content.quietLink.href)}" target="_blank" rel="noopener">${escapeHtml(content.quietLink.label)}</a></p>`,
        ]
      : []),
    "</div>",
    "</main>",
    ...(content.handoff
      ? [
          `<script data-code="${escapeHtml(content.handoff.code)}" data-state="${escapeHtml(content.handoff.state)}" data-origin="${escapeHtml(content.handoff.origin)}">${HANDOFF_SCRIPT}</script>`,
        ]
      : []),
    "</body>",
    "</html>",
  ].join("");
  return {
    html,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": `default-src 'none'; style-src 'sha256-${hash}';${content.handoff ? ` script-src 'sha256-${HANDOFF_SCRIPT_HASH}';` : ""} form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      // Not "no-referrer": under it browsers send `Origin: null` on the form POST, which the
      // same-origin check must refuse. "same-origin" still sends nothing to other sites.
      "Referrer-Policy": "same-origin",
      "Cross-Origin-Opener-Policy": content.coop ?? "same-origin",
    },
  } satisfies RenderedPage;
}
