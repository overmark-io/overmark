import type { Intent, IntentReason, LoaderContext, LoaderHandle } from "./context";
import {
  KEY_PATTERN,
  MODE_PATTERN,
  matchHotkey,
  parseHotkey,
  resolveHints,
  THREAD_PATTERN,
  takeInvite,
  takeParam,
} from "./parse";

// The loader, `w.js` (widget design §1.3). Synchronous, no network until a trigger fires; then
// one <script> for the bundle named by content hash. Budget: 2 048 bytes gzip.

type Script = HTMLScriptElement & { __om?: LoaderContext; __omtt?: TrustedTypePolicyLike };
interface TrustedTypePolicyLike {
  createScriptURL(url: string): string;
}

declare global {
  interface Window {
    Overmark?: { open(options?: { mode?: string }): void; close(): void };
    trustedTypes?: {
      createPolicy(
        name: string,
        rules: { createScriptURL(url: string): string },
      ): TrustedTypePolicyLike;
    };
  }
}

const w = window;
const d = document;
const me = (d.currentScript ??
  d.querySelector('script[data-project][src*="/w.js"]')) as Script | null;
const ds = me?.dataset ?? {};
const pk = ds.project ?? "";
const warn = (m: string) => console.warn(`Overmark: ${m}`);

if (!me || !KEY_PATTERN.test(pk)) {
  warn("the script tag needs data-project with the project’s public key");
} else if (!w.Overmark?.open || ds.resume) {
  const base = me.src.replace(/\/w\.js([?#].*)?$/, "");
  const key = (n: string) => `overmark:${pk}:${n}`;
  const read = (area: "localStorage" | "sessionStorage", n: string) => {
    try {
      return w[area].getItem(key(n));
    } catch {
      return null;
    }
  };
  const hints = resolveHints(ds, read("localStorage", "c"), Date.now());
  const theme = ds.theme;
  let handle: LoaderHandle | undefined;
  let loaded = 0;
  let dead = 0;
  // Page errors before the bundle is there, for the console of a comment (screenshots §6.2).
  const errs: Event[] = [];
  const keep = (e: Event) => handle || errs.length > 19 || errs.push(e);
  w.addEventListener("error", keep, true);
  w.addEventListener("unhandledrejection", keep);
  const ctx: LoaderContext = {
    v: 1,
    pk,
    base,
    hints: {
      hotkey: hints.hotkey,
      button: hints.button,
      theme: theme === "light" || theme === "dark" ? theme : "auto",
    },
    intents: [],
    e: errs,
    ready(h) {
      handle = h;
    },
  };

  const load = (reason: IntentReason) => {
    if (loaded++) return;
    const url = `${base}/w/${__OM_APP__}`;
    let tt = me.__omtt;
    try {
      tt ??= w.trustedTypes?.createPolicy("overmark", {
        // Only this instance's widget files: the bundle, or a fresh loader after an upgrade
        // (whose bundle has another hash, and reuses this policy).
        createScriptURL: (u) =>
          u.indexOf(base) ||
          !/^\/w(\/app\.[0-9a-f]{16}\.js|\.js\?v=\d+)$/.test(u.slice(base.length))
            ? ""
            : u,
      });
    } catch {}
    const add = (src: string, configure: (s: Script) => void) => {
      const s = d.createElement("script") as Script;
      s.async = true;
      if (me.nonce) s.nonce = me.nonce;
      configure(s);
      s.src = tt ? tt.createScriptURL(src) : src;
      d.head.append(s);
    };
    add(url, (s) => {
      s.__om = ctx;
      s.onerror = () => {
        if (ds.resume) return warn(`could not load ${url}`);
        // A stale loader after an upgrade: fetch the current one once, which resumes.
        dead = 1;
        add(`${base}/w.js?v=${Date.now()}`, (r) => {
          for (const a of me.attributes)
            if (a.name.startsWith("data-")) r.setAttribute(a.name, a.value);
          r.dataset.resume = reason;
          r.__omtt = tt;
        });
      };
    });
  };

  const fire = (
    reason: IntentReason,
    open: boolean,
    mode?: string,
    token?: string,
    thread?: string,
  ) => {
    if (dead) return;
    const intent: Intent = { reason, open, token };
    if (thread) intent.thread = thread;
    if (mode && MODE_PATTERN.test(mode)) intent.mode = mode;
    if (handle) handle.trigger(intent);
    else {
      ctx.intents.push(intent);
      load(reason);
    }
  };

  // A thread link (SA9): removed from the address bar, then the bundle opens the thread.
  const thread = () => {
    const t = takeParam(location.href, THREAD_PATTERN);
    if (t) {
      history.replaceState(history.state, "", t.cleaned);
      fire("hash", true, undefined, undefined, t.token);
    }
    return t;
  };

  const hash = () => {
    if (location.hash === "#overmark") {
      history.replaceState(history.state, "", location.href.replace(/#.*$/, ""));
      fire("hash", true);
    }
  };

  // Invite token (§2.2): kept for this tab, removed from the address bar at once; at startup
  // and when the fragment changes on an open page.
  const takeInv = () => {
    const i = takeInvite(location.href);
    if (i) {
      try {
        sessionStorage.setItem(key("i"), i.token);
      } catch {}
      history.replaceState(history.state, "", i.cleaned);
    }
    return i?.token;
  };
  const invite = takeInv();
  w.addEventListener("hashchange", () => {
    const t = takeInv();
    if (t) fire("invite", true, "", t);
    else if (!thread() && hints.element) hash();
  });

  const hk = parseHotkey(hints.hotkey);
  if (hk) {
    w.addEventListener(
      "keydown",
      (e) => {
        if (!dead && matchHotkey(hk, e)) {
          e.preventDefault();
          fire("hotkey", true);
        }
      },
      true,
    );
  }
  if (hints.element) {
    d.addEventListener(
      "click",
      (e) => {
        const el =
          !dead &&
          (e.target as Element).closest?.<HTMLElement>('[data-overmark-open],a[href$="#overmark"]');
        if (el) {
          e.preventDefault();
          fire("element", true, el.dataset.overmarkMode);
        }
      },
      true,
    );
  }
  w.Overmark = {
    open: (o) => fire("api", true, o?.mode),
    close() {
      if (handle) handle.close();
      else {
        ctx.intents.length = 0;
        try {
          sessionStorage.setItem(key("h"), "1");
        } catch {}
      }
    },
  };

  const resume = ds.resume as IntentReason | undefined;
  const idle = (reason: IntentReason) =>
    (w.requestIdleCallback ?? ((f: () => void) => setTimeout(f, 1500)))(() => fire(reason, false));
  if (resume) fire(resume, resume !== "session" && resume !== "button");
  else if (invite || read("sessionStorage", "i")) fire("invite", true, "", invite);
  if (!thread() && hints.element) hash();
  if (!loaded) {
    if (hints.session && read("localStorage", "s") && !read("sessionStorage", "h")) idle("session");
    else if (hints.button) idle("button");
  }
}
