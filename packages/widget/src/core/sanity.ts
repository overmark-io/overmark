// Runs before anything else (widget design §3.3): a page that patched built-ins the widget
// relies on gets one warning and no widget, rather than a widget that breaks in odd ways.

export function builtInsSane(): boolean {
  try {
    return (
      Array.from(new Set([1, 1])).length === 1 &&
      [1, 2].map((x) => x * 2)[1] === 4 &&
      JSON.parse('{"a":[1]}').a[0] === 1 &&
      typeof Promise.prototype.finally === "function" &&
      typeof Element.prototype.attachShadow === "function"
    );
  } catch {
    return false;
  }
}

/** Popover API and constructable stylesheets: Chrome/Edge 114+, Firefox 125+, Safari 17+. */
export function browserSupported(): boolean {
  try {
    return (
      typeof HTMLElement.prototype.showPopover === "function" &&
      typeof CSSStyleSheet.prototype.replaceSync === "function" &&
      "adoptedStyleSheets" in Document.prototype
    );
  } catch {
    return false;
  }
}
