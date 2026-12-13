import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { clearMailbox, readMailbox } from "./mail.ts";
import type { DemoState } from "./seed";
import type { ReceivedWebhook } from "./webhooks.ts";

// Host pages for the demo (widget design §11.1): a plain static server on another host and port
// than the instance, so the widget runs cross-origin and cross-site, like on a customer's site.

const dir = join(import.meta.dirname, "pages");

const PAGES: Record<string, string> = {
  "/": "index.html",
  "/plain": "plain.html",
  "/hostile": "hostile.html",
  "/spa": "spa.html",
  "/spa-hash": "spa.html",
  "/long": "long.html",
  "/rtl": "rtl.html",
  "/csp": "csp.html",
  // Screenshots (screenshots design §10.4): the fixture, and /csp's policy plus `img-src data:`.
  "/shots": "shots.html",
  "/csp-shots": "csp.html",
  "/iframe": "iframe.html",
  "/open": "plain.html",
  // The plain page with any project's snippet: `/site?project=pk_…` (dashboard part B, for
  // trying a project created in the dashboard on an allowed host page).
  "/site": "plain.html",
};

const ASSETS: Record<string, string> = {
  "/demo.css": "text/css; charset=utf-8",
  "/hero.svg": "image/svg+xml",
  "/shots.css": "text/css; charset=utf-8",
  "/shots.js": "text/javascript; charset=utf-8",
  "/shots-frame.html": "text/html; charset=utf-8",
};

const escapeHtml = (v: string) =>
  v.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

export interface HostPagesOptions {
  port: number;
  hostname: string;
  /** The instance's URL (the snippet's base). */
  instance: string;
  /** Filled in once seeding is done; until then pages answer 503. */
  state: () => DemoState | null;
  /** The instance's captured mail (dashboard design §11.1); null with email off. */
  mailDir?: string | null;
  /** True once the harness is ready (seeded, or started empty with DEMO_EMPTY=1). */
  ready?: () => boolean;
  /** The recording webhook receiver, for `/__demo/webhooks.json`. */
  webhooks?: { received: () => ReceivedWebhook[]; clear: () => void };
}

/** Which page file a path serves, or null. `/spa/<x>` and `/p/<page>/<anything>` included. */
export function pageFor(path: string): { file: string; project: "shop" | "open" | "lab" } | null {
  if (path.startsWith("/spa/")) return { file: "spa.html", project: "shop" };
  // `/lab/<page>`: the same fixture on project Lab, whose settings browser tests change.
  const lab = /^\/lab(\/[a-z-]+)$/.exec(path);
  if (lab?.[1] && PAGES[lab[1]]) return { file: PAGES[lab[1]] as string, project: "lab" };
  const fresh = /^\/p\/([a-z-]+)\/[A-Za-z0-9_-]+$/.exec(path);
  const key = fresh ? `/${fresh[1]}` : path;
  const file = PAGES[key];
  if (!file) return null;
  return { file, project: key === "/open" ? "open" : "shop" };
}

export function startHostPages(options: HostPagesOptions): Promise<Server> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", `http://${options.hostname}:${options.port}`);
    const path = url.pathname;
    const state = options.state();
    const isReady = options.ready ? options.ready() : state !== null;
    if (path === "/__demo/ready") {
      res.writeHead(isReady ? 200 : 503, {
        "content-type": "text/plain",
        "cache-control": "no-store",
      });
      res.end(isReady ? "ready" : "seeding");
      return;
    }
    // The newest captured message to `to`, with the links in its text; DELETE clears.
    if (path === "/__demo/mail") {
      const headers = { "content-type": "application/json", "cache-control": "no-store" };
      if (!options.mailDir) {
        res.writeHead(404, headers);
        res.end(JSON.stringify({ error: "email is off (DEMO_NO_EMAIL=1)" }));
        return;
      }
      if (req.method === "DELETE") {
        clearMailbox(options.mailDir);
        res.writeHead(204, headers);
        res.end();
        return;
      }
      const to = (url.searchParams.get("to") ?? "").toLowerCase();
      const message = readMailbox(options.mailDir)
        .filter((m) => m.to === to)
        .at(-1);
      res.writeHead(message ? 200 : 404, headers);
      res.end(
        JSON.stringify(
          message
            ? { subject: message.subject, text: message.text, links: message.links, at: message.at }
            : null,
        ),
      );
      return;
    }
    // What the recording webhook receiver got (MCP and webhooks design §4.2); DELETE clears.
    if (path === "/__demo/webhooks.json") {
      const headers = { "content-type": "application/json", "cache-control": "no-store" };
      if (!options.webhooks) {
        res.writeHead(404, headers);
        res.end("[]");
        return;
      }
      if (req.method === "DELETE") {
        options.webhooks.clear();
        res.writeHead(204, headers);
        res.end();
        return;
      }
      res.writeHead(200, headers);
      res.end(JSON.stringify(options.webhooks.received()));
      return;
    }
    if (path === "/__demo/state.json") {
      res.writeHead(state ? 200 : 503, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify(state, null, 2));
      return;
    }
    const asset = ASSETS[path];
    if (asset) {
      res.writeHead(200, { "content-type": asset, "cache-control": "no-cache" });
      res.end(readFileSync(join(dir, path.slice(1))));
      return;
    }
    const page = pageFor(path);
    if (!page) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not found");
      return;
    }
    if (!state) {
      res.writeHead(503, { "content-type": "text/plain", "retry-after": "2" });
      res.end("The demo is still seeding; reload in a moment.");
      return;
    }
    const sitePk = path === "/site" ? (url.searchParams.get("project") ?? "") : null;
    if (sitePk !== null && !/^pk_[A-Za-z0-9_-]{16,64}$/.test(sitePk)) {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("Add ?project=pk_… (a project's public key).");
      return;
    }
    const pk = sitePk ?? state.projects[page.project].publicKey;
    // The theme comes from a cookie, not the query string: another query string is another
    // version of the page, and its seeded pins would move to "Other versions". `?theme=dark`
    // still works once: it sets the cookie and redirects to the same page without it.
    const asked = url.searchParams.get("theme");
    if (asked !== null) {
      url.searchParams.delete("theme");
      const set = asked === "dark" || asked === "light";
      res.writeHead(303, {
        location: `${url.pathname}${url.search}`,
        "set-cookie": `om-demo-theme=${set ? asked : ""}; Path=/; SameSite=Lax${set ? "" : "; Max-Age=0"}`,
        "cache-control": "no-store",
      });
      res.end();
      return;
    }
    const theme = /(?:^|;\s*)om-demo-theme=(dark|light)\b/.exec(req.headers.cookie ?? "")?.[1];
    const attrs = [
      `src="${escapeHtml(options.instance)}/w.js"`,
      `data-project="${escapeHtml(pk)}"`,
      theme === "dark" || theme === "light" ? `data-theme="${theme}"` : "",
      url.searchParams.has("button") ? "data-button" : "",
      // `?position=…` puts the site owner's `data-position` on the tag (§14); it does not make
      // another version of the page for the seeded pins only when a test uses a fresh path.
      url.searchParams.has("position")
        ? `data-position="${escapeHtml(url.searchParams.get("position") ?? "")}"`
        : "",
      url.searchParams.has("hotkey")
        ? `data-hotkey="${escapeHtml(url.searchParams.get("hotkey") ?? "")}"`
        : "",
      "async",
    ].filter(Boolean);
    const snippet = `<script ${attrs.join(" ")}></script>`;
    const people = Object.values(state.people)
      .map((e) => `<code>${escapeHtml(e)}</code>`)
      .join(", ");
    let html = readFileSync(join(dir, page.file), "utf8")
      .replace("{{SNIPPET}}", snippet)
      .replaceAll("{{FOREIGN}}", escapeHtml(state.foreignHost))
      .replaceAll("{{INSTANCE}}", escapeHtml(state.instance))
      .replaceAll("{{INVITE}}", escapeHtml(state.invites.reporter))
      .replaceAll("{{MODINVITE}}", escapeHtml(state.invites.moderator))
      .replaceAll("{{REVOKED}}", escapeHtml(state.invites.revoked))
      .replaceAll("{{PASSWORD}}", escapeHtml(state.password))
      .replaceAll("{{PEOPLE}}", people);
    if (theme === "dark" || theme === "light") {
      html = html.replace(/<html([^>]*)>/, `<html$1 class="${theme}">`);
    }
    const headers: Record<string, string> = {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    };
    if (page.file === "csp.html") {
      const base = new URL(options.instance).origin;
      // `img-src` names only the host page's own /favicon.ico (a path source matches exactly
      // that URL): Firefox fetches it for every page and would report it, though it is not the
      // widget's. Everything the widget loads stays under `default-src 'none'` and the instance.
      // `/csp-shots` adds `data:`, the one line a site adds for screenshots (screenshots §4.5).
      const data = /^\/(?:lab\/|p\/)?csp-shots\b/.test(path) ? " data:" : "";
      headers["content-security-policy"] =
        `default-src 'none'; script-src ${base}; connect-src ${base}; img-src ${url.origin}/favicon.ico${data}; require-trusted-types-for 'script'; trusted-types overmark`;
    }
    res.writeHead(200, headers);
    res.end(html);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.hostname, () => resolve(server));
  });
}
