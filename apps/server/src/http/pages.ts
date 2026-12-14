import { createHash } from "node:crypto";
import { markSvg, wordmark } from "@overmark/shared/brand";
import { dashboardCss } from "@overmark/shared/tokens";
import { buttonTextColor } from "../mail/contrast";
import { type Branding, COLOR_PATTERN, OVERMARK_BRANDING } from "../services/branding";

const theme = dashboardCss();
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

/** Server-rendered pages use the dashboard palette and system fonts. Only the guest
 * email form may override the primary button with a customer's brand colour. */
function pageCss(color?: string): string {
  const custom = color && COLOR_PATTERN.test(color) ? color : null;
  return [
    theme,
    ...(custom
      ? [
          `body{--primary:${custom};--primary-foreground:${buttonTextColor(custom)};--primary-hover:color-mix(in oklch,${custom} 88%,black)}`,
        ]
      : []),
    "*{box-sizing:border-box}",
    "html{-webkit-text-size-adjust:100%}",
    `body{margin:0;font:14px/20px ${FONT};-webkit-font-smoothing:antialiased}`,
    ".auth{--grid:color-mix(in srgb,var(--foreground) 6%,transparent);--rule:color-mix(in srgb,var(--foreground) 20%,transparent);--step:min(25vw - 8px,112px);--top:clamp(32px,16vh,172px);display:flex;flex-direction:column;align-items:center;min-height:100dvh;padding:var(--top) 16px 48px;background-color:var(--canvas);background-image:linear-gradient(to right,var(--grid) 1px,transparent 1px),linear-gradient(to bottom,var(--grid) 1px,transparent 1px);background-size:var(--step) var(--step);background-position:calc(50% + var(--step) / 2) calc(var(--top) + 52px);color:var(--foreground)}",
    ".auth main{width:100%;max-width:448px;overflow-wrap:anywhere}",
    ".auth-bar{display:flex;justify-content:space-between;align-items:center;gap:16px;min-height:28px;margin-bottom:24px}",
    ".auth .wordmark{display:inline-flex;align-items:center;gap:8px;font:750 24px / 1.15 system-ui,sans-serif;letter-spacing:-0.042em}",
    ".auth .mark{flex:none;width:26px;height:26px}",
    ".auth-label{color:var(--muted-foreground);font:500 12px / 1.3 ui-monospace,monospace;text-transform:uppercase;letter-spacing:0.05em}",
    ".auth-sheet{--gutter:clamp(20px,6vw,40px);position:relative;padding:var(--gutter);padding-top:max(36px,var(--gutter));border-top:1px solid var(--foreground);background:var(--background);outline:1px solid var(--rule)}",
    '.auth-sheet::before{content:"";position:absolute;inset:0 0 auto;height:12px;background:linear-gradient(to right,var(--rule) 1px,transparent 1px) var(--gutter) 0 / 10px 6px repeat-x,linear-gradient(to right,var(--rule) 1px,transparent 1px) var(--gutter) 0 / 100px 12px repeat-x}',
    ".auth h1{font:650 clamp(32px,8vw,40px) / 1.06 system-ui,sans-serif;letter-spacing:-0.044em;text-wrap:balance;margin:0 0 24px}",
    '.overmark h1::after{content:"";display:inline-block;width:0.38em;height:0.38em;vertical-align:top;margin:0.05em 0 0 0.18em;border-radius:50% 50% 50% 0;background:var(--signal)}',
    "@media (max-width:600px){.auth{--top:clamp(32px,10vh,88px)}}@media (max-height:720px){.auth{--top:24px;padding-bottom:24px}}",
    "p{margin:0 0 12px;text-wrap:pretty}",
    ".muted{color:var(--muted-foreground);font-size:13px;line-height:18px}",
    ".notice{margin:16px 0;padding:12px;border-radius:8px;background:var(--warn-soft);color:var(--foreground)}",
    ".notice strong{color:var(--warn-strong)}",
    "form{margin:20px 0 8px}",
    ".continue{margin-top:20px}",
    `.button{display:flex;align-items:center;justify-content:center;width:100%;height:40px;padding:0 16px;border:0;border-radius:8px;background:var(--primary);color:var(--primary-foreground);font:500 14px/20px ${FONT};text-align:center;text-decoration:none;cursor:pointer;touch-action:manipulation;transition:background-color 120ms,transform 80ms ease-out}`,
    ".button:hover{background:var(--primary-hover)}",
    ".button:active{transform:scale(.97)}",
    ".button:focus-visible,.link:focus-visible,.field input:focus-visible{outline:2px solid var(--ring);outline-offset:2px}",
    "ol{margin:0 0 12px;padding-left:20px}li{margin:0 0 4px}",
    ".auth-sheet > :last-child{margin-bottom:0}",
    ".error{margin:16px 0;padding:12px;border-radius:8px;background:var(--danger-soft);color:var(--destructive)}",
    ".field{display:block;margin:0 0 16px}",
    ".field span{display:block;margin:0 0 6px;font-weight:500;font-size:13px;line-height:18px}",
    `.field input{display:block;width:100%;height:40px;padding:0 10px;border:1px solid var(--input);border-radius:8px;background:var(--background);color:var(--foreground);font:16px/20px ${FONT}}`,
    ".field input:focus{border-color:var(--ring);box-shadow:0 0 0 3px color-mix(in oklch,var(--ring) 22%,transparent)}",
    ".quiet{margin:12px 0 0;text-align:center}",
    `.link{display:inline-block;min-height:40px;padding:10px 12px;border:0;background:none;color:var(--brand);font:500 13px/18px ${FONT};text-decoration:underline;text-underline-offset:3px;cursor:pointer;touch-action:manipulation;border-radius:6px}`,
    ".divider{margin:24px 0 0;padding:20px 0 0;border-top:1px solid var(--border)}",
    ".no-opener{display:none}html.orphan .no-opener{display:block}html.orphan .with-opener{display:none}",
    "@media (pointer:coarse),(max-width:600px){.button,.link{min-height:44px}}",
    "@media (prefers-reduced-motion: reduce){.button{transition:none}.button:active{transform:none}}",
  ].join("");
}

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
  label?: "Widget" | "Notifications";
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
  const overmark = branding.brandName === wordmark.name;
  const css = pageCss(branding.color === OVERMARK_BRANDING.color ? undefined : branding.color);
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
    `<body class="auth${overmark ? " overmark" : ""}">`,
    "<main>",
    `<div class="auth-bar"><span class="wordmark">${overmark ? markSvg() : ""}${escapeHtml(branding.brandName)}</span>${content.label ? `<span class="auth-label">${content.label}</span>` : ""}</div>`,
    '<div class="auth-sheet">',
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
