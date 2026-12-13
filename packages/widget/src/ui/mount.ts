// The widget's host and shadow root (widget design §3.2, §3.3): a <div> appended to <html>,
// shown in the top layer as a manual popover, with one constructable stylesheet in an open
// shadow root. Events are fenced at the container so page handlers never see our input.

export const FENCED_EVENTS = [
  "keydown",
  "keyup",
  "keypress",
  "beforeinput",
  "input",
  "compositionstart",
  "compositionupdate",
  "compositionend",
  "paste",
  "copy",
  "cut",
  "focusin",
  "focusout",
  "pointerdown",
  "pointerup",
  "pointermove",
  "mousedown",
  "mouseup",
  "click",
  "dblclick",
  "contextmenu",
  "touchstart",
  "touchend",
  "touchmove",
  "wheel",
] as const;

/** At most this many re-appends a minute when the page removes our host (Turbo, htmx). */
const REATTACH_PER_MINUTE = 5;

export interface Mounted {
  host: HTMLDivElement;
  root: ShadowRoot;
  /** Preact renders into this. */
  container: HTMLDivElement;
  setTheme(theme: "auto" | "light" | "dark"): void;
  /** True when the page is right-to-left. */
  rtl: boolean;
}

export function mount(doc: Document, css: string, now: () => number = Date.now): Mounted {
  const host = doc.createElement("div");
  host.setAttribute("data-overmark", "");
  host.popover = "manual";
  doc.documentElement.appendChild(host);
  const show = () => {
    try {
      if (host.isConnected && !host.matches(":popover-open")) host.showPopover();
    } catch {}
  };
  show();

  const root = host.attachShadow({ mode: "open" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [sheet];

  const container = doc.createElement("div");
  container.className = "root";
  root.appendChild(container);
  for (const type of FENCED_EVENTS) {
    container.addEventListener(type, (event) => event.stopPropagation(), { passive: true });
  }

  // A page popover opened later would sit above us; go back on top.
  const onToggle = (event: Event) => {
    const e = event as ToggleEvent;
    if (e.newState === "open" && e.target !== host) {
      try {
        host.hidePopover();
      } catch {}
      show();
    }
  };
  doc.addEventListener("toggle", onToggle, true);

  // The host hangs under <html>; if a page replaces it anyway, put it back (rate limited).
  const reattached: number[] = [];
  const observer = new MutationObserver(() => {
    if (host.isConnected) return;
    const t = now();
    while (reattached.length && t - (reattached[0] as number) > 60_000) reattached.shift();
    if (reattached.length >= REATTACH_PER_MINUTE) return;
    reattached.push(t);
    doc.documentElement.appendChild(host);
    show();
  });
  observer.observe(doc.documentElement, { childList: true });

  let rtl = false;
  try {
    rtl = getComputedStyle(doc.documentElement).direction === "rtl";
  } catch {}

  return {
    host,
    root,
    container,
    rtl,
    setTheme(theme) {
      if (theme === "auto") host.removeAttribute("data-theme");
      else host.setAttribute("data-theme", theme);
    },
  };
}
