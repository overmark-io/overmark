import { EMAIL_PREVIEW_IDS, type EmailPreviewList } from "@overmark/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makePng } from "../../test/images";
import { tempLocalStorage } from "../../test/storage";
import { createWorld, type World } from "../../test/world";
import { databaseReachable } from "../../test-db";
import { PREVIEW_CSP, previewLogoSrc } from "./email-previews";

const reachable = await databaseReachable();

// Notifications design §7 and §10.2 N13.

describe.skipIf(!reachable)("email previews (N13)", () => {
  let w: World;

  beforeAll(async () => {
    w = await createWorld();
    await w.call(w.users.owner, "PUT", `/organizations/${w.O1}/branding`, {
      brandName: "Acme Studio",
      color: "#7C3AED",
    });
    await w.call(w.users.owner, "PUT", `/projects/${w.P1}/branding`, { brandName: "Shop Co" });
  });
  afterAll(() => w?.t.close());

  const base = () => `/organizations/${w.O1}/email-previews`;

  it("lists every template with its subject and sender name", async () => {
    const res = await w.call(w.users.owner, "GET", base());
    expect(res.status).toBe(200);
    const body = (await res.json()) as EmailPreviewList;
    expect(body.templates.map((t) => t.id)).toEqual(
      EMAIL_PREVIEW_IDS.filter((id) => !id.startsWith("billing-")),
    );
    const byId = new Map(body.templates.map((t) => [t.id, t]));
    expect(byId.get("notification-digest")?.subject).toBe("3 updates on Marketing site");
    expect(byId.get("notification-reply")?.fromName).toBe("Acme Studio");
    // Account emails go out with Overmark's own branding, as they are really sent.
    expect(byId.get("verify-email")?.fromName).toBe("Overmark");
    const proj = (await (
      await w.call(w.users.owner, "GET", `${base()}?projectId=${w.P1}`)
    ).json()) as EmailPreviewList;
    expect(proj.templates.find((t) => t.id === "notification-reply")?.fromName).toBe("Shop Co");
  });

  it("renders each id as HTML and text with the preview CSP", async () => {
    for (const id of EMAIL_PREVIEW_IDS) {
      if (id.startsWith("billing-")) continue;
      const html = await w.call(w.users.orgAdmin, "GET", `${base()}/${id}.html`);
      expect(html.status, id).toBe(200);
      expect(html.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(html.headers.get("content-security-policy")).toBe(PREVIEW_CSP);
      expect(html.headers.get("x-frame-options")).toBe("SAMEORIGIN");
      expect(html.headers.get("cache-control")).toBe("no-store");
      const doc = await html.text();
      expect(doc).not.toMatch(/<script/i);
      const text = await w.call(w.users.orgAdmin, "GET", `${base()}/${id}.txt`);
      expect(text.status).toBe(200);
      expect(text.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    }
  });

  it("applies the project's branding", async () => {
    const doc = await (
      await w.call(w.users.owner, "GET", `${base()}/notification-reply.html?projectId=${w.P1}`)
    ).text();
    expect(doc).toContain("Shop Co");
    expect(doc).toContain("#7C3AED");
  });

  it("refuses others: another org's project 404, project admin/reporter 403, key 403, unknown id 404", async () => {
    expect(
      (await w.call(w.users.owner, "GET", `${base()}/notification-reply.html?projectId=${w.X1}`))
        .status,
    ).toBe(404);
    expect((await w.call(w.users.padmin, "GET", base())).status).toBe(403);
    expect((await w.call(w.users.rep, "GET", `${base()}/magic-link.html`)).status).toBe(403);
    expect((await w.call(w.keys.rw, "GET", base())).status).toBe(403);
    expect((await w.call(w.users.xowner, "GET", base())).status).toBe(404);
    expect((await w.call(w.users.owner, "GET", `${base()}/nope.html`)).status).toBe(404);
    expect((await w.call(w.users.owner, "GET", `${base()}/magic-link.pdf`)).status).toBe(404);
  });

  it("the instance admin may preview (as for other org reads)", async () => {
    expect((await w.call(w.users.root, "GET", base())).status).toBe(200);
  });
});

describe("previewLogoSrc (review R13)", () => {
  const pub = "https://feedback.test";
  it("turns our own absolute logo URL into a same-origin path; anything else is dropped", () => {
    expect(previewLogoSrc(`${pub}/api/v1/logos/abc_DEF-1`, pub)).toBe("/api/v1/logos/abc_DEF-1");
    expect(previewLogoSrc(null, pub)).toBeNull();
    expect(previewLogoSrc("https://evil.test/api/v1/logos/abc", pub)).toBeNull();
    expect(previewLogoSrc(`${pub}/api/v1/logos/a/../b`, pub)).toBeNull();
  });
});

describe.skipIf(!reachable)("email preview with a logo (review R13)", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld({ storage: tempLocalStorage() });
  });
  afterAll(() => w?.t.close());

  it("the frame's <img> is a same-origin path its img-src 'self' allows, and it loads", async () => {
    const put = await w.t.request(`/api/v1/organizations/${w.O1}/branding/logo`, {
      method: "PUT",
      headers: { "content-type": "image/png", authorization: `Bearer ${w.users.owner.bearer}` },
      body: makePng(200, 40) as unknown as NonNullable<RequestInit["body"]>,
    });
    expect(put.status).toBe(200);
    const res = await w.call(
      w.users.owner,
      "GET",
      `/organizations/${w.O1}/email-previews/notification-reply.html`,
    );
    expect(res.headers.get("content-security-policy")).toContain("img-src 'self'");
    const src = /<img[^>]+src="([^"]+)"/.exec(await res.text())?.[1];
    expect(src).toMatch(/^\/api\/v1\/logos\/[A-Za-z0-9_-]+$/);
    const img = await w.t.request(src as string);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/png");
  });
});
