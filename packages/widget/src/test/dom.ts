// jsdom gaps the widget's DOM tests need (widget design §11.2).

/** CSS.escape per the CSSOM spec, for jsdom which lacks it. */
function cssEscape(value: string): string {
  const s = String(value);
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ch = s.charAt(i);
    if (c === 0) out += "\uFFFD";
    else if (
      (c >= 1 && c <= 31) ||
      c === 127 ||
      (i === 0 && c >= 48 && c <= 57) ||
      (i === 1 && c >= 48 && c <= 57 && s.charCodeAt(0) === 45)
    )
      out += `\\${c.toString(16)} `;
    else if (i === 0 && s.length === 1 && c === 45) out += `\\${ch}`;
    else if (
      c >= 128 ||
      c === 45 ||
      c === 95 ||
      (c >= 48 && c <= 57) ||
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122)
    )
      out += ch;
    else out += `\\${ch}`;
  }
  return out;
}

export function installDomPolyfills(): void {
  const g = globalThis as { CSS?: { escape?: (s: string) => string } };
  if (!g.CSS) g.CSS = {};
  if (!g.CSS.escape) g.CSS.escape = cssEscape;
}

/** Loads a fixture body into the test document. Tests only: never in widget code. */
export function loadFixture(html: string): void {
  document.head.textContent = "";
  document.body.replaceChildren();
  const parsed = new DOMParser().parseFromString(
    `<!doctype html><html><head></head><body>${html}</body></html>`,
    "text/html",
  );
  for (const attr of Array.from(parsed.documentElement.attributes)) {
    document.documentElement.setAttribute(attr.name, attr.value);
  }
  document.body.replaceChildren(
    ...Array.from(parsed.body.childNodes).map((n) => document.importNode(n, true)),
  );
}
