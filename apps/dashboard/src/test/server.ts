import { vi } from "vitest";

// A fake `fetch` with a route table (dashboard design §11.2): no MSW. Each handler gets the
// request and answers with a status and a JSON body (or a Response).

export type Handler = (req: {
  url: URL;
  method: string;
  body: unknown;
  headers: Headers;
}) =>
  | { status?: number; body?: unknown; headers?: Record<string, string> }
  | Response
  | Promise<{ status?: number; body?: unknown; headers?: Record<string, string> } | Response>;

export interface FakeServer {
  calls: { method: string; path: string; body: unknown; headers: Headers }[];
  on(method: string, path: string | RegExp, handler: Handler): FakeServer;
  restore(): void;
}

export function fakeServer(): FakeServer {
  const routes: { method: string; path: string | RegExp; handler: Handler }[] = [];
  const calls: FakeServer["calls"] = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : (input as Request).url,
      "http://localhost",
    );
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname, body, headers });
    const route = routes.find(
      (r) =>
        r.method === method &&
        (typeof r.path === "string" ? r.path === url.pathname : r.path.test(url.pathname)),
    );
    if (!route)
      return new Response(JSON.stringify({ error: { code: "not_found", message: "" } }), {
        status: 404,
      });
    const out = await route.handler({ url, method, body, headers });
    if (out instanceof Response) return out;
    const status = out.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(out.body ?? {}), {
      status,
      headers: { "content-type": "application/json", ...out.headers },
    });
  });
  const server: FakeServer = {
    calls,
    on(method, path, handler) {
      routes.unshift({ method, path, handler });
      return server;
    },
    restore() {
      spy.mockRestore();
    },
  };
  return server;
}

/** Polyfills jsdom lacks: `<dialog>` modality and the Popover API, enough for focus tests. */
export function installDomPolyfills(): void {
  // jsdom does not fetch stylesheets. Let React find the auth sheet already loaded.
  if (!document.querySelector('link[href="/auth.css"]')) {
    const sheet = document.createElement("link");
    sheet.rel = "stylesheet";
    sheet.href = "/auth.css";
    document.head.append(sheet);
  }
  const proto = HTMLDialogElement.prototype as HTMLDialogElement & Record<string, unknown>;
  if (!proto.showModal || String(proto.showModal).includes("not implemented")) {
    proto.showModal = function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
    proto.close = function (this: HTMLDialogElement) {
      if (!this.hasAttribute("open")) return;
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    };
  }
  const el = HTMLElement.prototype as HTMLElement & Record<string, unknown>;
  if (!document.getElementById("test-popover-style")) {
    // jsdom hides `[popover]` like a browser does but has no open state: show the open ones.
    const style = document.createElement("style");
    style.id = "test-popover-style";
    style.textContent = "[popover][data-popover-open]{display:block}";
    document.head.append(style);
  }
  if (!el.showPopover) {
    el.showPopover = function (this: HTMLElement) {
      this.dataset.popoverOpen = "";
      const event = new Event("toggle") as Event & { newState?: string };
      Object.defineProperty(event, "newState", { value: "open" });
      this.dispatchEvent(event);
    };
    el.hidePopover = function (this: HTMLElement) {
      delete this.dataset.popoverOpen;
      const event = new Event("toggle") as Event & { newState?: string };
      Object.defineProperty(event, "newState", { value: "closed" });
      this.dispatchEvent(event);
    };
  }
  // Radix's popper and checkbox measure with ResizeObserver, which jsdom lacks.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    onchange: null,
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
