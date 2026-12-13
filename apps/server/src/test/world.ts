import { schema } from "@overmark/db";
import { eq } from "drizzle-orm";
import type { DomainEvent } from "../events";
import { createPlans } from "../plans";
import * as apiKeys from "../services/api-keys";
import * as organizations from "../services/organizations";
import {
  createTestApp,
  jsonHeaders,
  type SignedIn,
  type TestApp,
  type TestAppOptions,
} from "./harness";
import { insertInvite, insertProject, userCaller } from "./helpers";

// A populated instance for route tests: the instance admin (member of nothing), organization O1
// with an owner, an admin and projects P1/P2 with every project role, a second organization O2
// with its own owner and project, API keys of every kind, a guest on P1 and P2, and invites.

export type Credential =
  | { kind: "cookie"; value: string }
  | { kind: "bearer"; value: string }
  | { kind: "none" };

export interface World {
  t: TestApp;
  users: {
    root: SignedIn; // instance admin, no membership
    owner: SignedIn; // O1 owner
    orgAdmin: SignedIn; // O1 admin
    padmin: SignedIn; // P1 project admin
    mod: SignedIn; // P1 moderator
    rep: SignedIn; // P1 reporter
    rep2: SignedIn; // P2 reporter only
    stranger: SignedIn; // no role anywhere
    xowner: SignedIn; // O2 owner
  };
  O1: string;
  O2: string;
  P1: string;
  P2: string;
  X1: string; // project of O2
  keys: { rw: string; ro: string; p2: string; x: string };
  keyIds: { rw: string; x: string };
  guests: {
    p1: { id: string; token: string };
    p2: { id: string; token: string };
    x1: { id: string; token: string };
  };
  invites: { o1: string; p1: string; p2: string; o2: string; x1: string };
  /** Request with a credential (and the dashboard's Origin for cookie writes). */
  call(
    cred: Credential | SignedIn | string | null,
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<Response>;
}

export async function createWorld(options: TestAppOptions = {}): Promise<World> {
  const t = await createTestApp({ openSignup: true, ...options });
  const root = await t.user("root@x.test", "Root");
  const owner = await t.user("owner@x.test", "Owner");
  const orgAdmin = await t.user("orgadmin@x.test", "Org Admin");
  const padmin = await t.user("padmin@x.test", "Project Admin");
  const mod = await t.user("mod@x.test", "Moderator");
  const rep = await t.user("rep@x.test", "Reporter");
  const rep2 = await t.user("rep2@x.test", "Reporter Two");
  const stranger = await t.user("stranger@x.test", "Stranger");
  const xowner = await t.user("xowner@x.test", "Other Owner");

  const O1 = (
    await organizations.create(t.db, userCaller(owner.userId), { name: "Org One" }, owner.userId)
  ).id;
  const O2 = (
    await organizations.create(t.db, userCaller(xowner.userId), { name: "Org Two" }, xowner.userId)
  ).id;
  await organizations.addMember(t.db, O1, orgAdmin.userId);
  const P1 = await insertProject(t.db, O1, "Shop");
  const P2 = await insertProject(t.db, O1, "Blog");
  const X1 = await insertProject(t.db, O2, "Elsewhere");
  await t.db.insert(schema.projectMember).values([
    { projectId: P1, userId: padmin.userId, role: "admin" },
    { projectId: P1, userId: mod.userId, role: "moderator" },
    { projectId: P1, userId: rep.userId, role: "reporter" },
    { projectId: P2, userId: rep2.userId, role: "reporter" },
  ]);

  const deps = { db: t.db, auth: t.auth, plans: createPlans(t.config) };
  const mk = (org: string, input: apiKeys.CreateApiKeyInput) =>
    apiKeys.create(deps, userCaller(owner.userId), org, input);
  const rw = await mk(O1, { name: "rw" });
  const ro = await mk(O1, { name: "ro", readOnly: true });
  const p2 = await mk(O1, { name: "p2", projectIds: [P2] });
  const x = await apiKeys.create(deps, userCaller(xowner.userId), O2, { name: "x" });

  const world: World = {
    t,
    users: { root, owner, orgAdmin, padmin, mod, rep, rep2, stranger, xowner },
    O1,
    O2,
    P1,
    P2,
    X1,
    keys: { rw: rw.key, ro: ro.key, p2: p2.key, x: x.key },
    keyIds: { rw: rw.apiKey.id, x: x.apiKey.id },
    guests: undefined as unknown as World["guests"],
    invites: {
      o1: await inviteId(t, await insertInvite(t.db, { organizationId: O1 })),
      p1: await inviteId(t, await insertInvite(t.db, { organizationId: O1, projectId: P1 })),
      p2: await inviteId(t, await insertInvite(t.db, { organizationId: O1, projectId: P2 })),
      o2: await inviteId(t, await insertInvite(t.db, { organizationId: O2 })),
      x1: await inviteId(t, await insertInvite(t.db, { organizationId: O2, projectId: X1 })),
    },
    call(cred, method, path, body, extraHeaders = {}) {
      const headers: Record<string, string> = { ...extraHeaders };
      const c: Credential =
        cred === null
          ? { kind: "none" }
          : typeof cred === "string"
            ? { kind: "bearer", value: cred }
            : "kind" in cred
              ? cred
              : { kind: "cookie", value: cred.cookie };
      if (c.kind === "cookie") headers.cookie = c.value;
      if (c.kind === "bearer") headers.authorization = `Bearer ${c.value}`;
      if (body !== undefined) Object.assign(headers, jsonHeaders(), extraHeaders);
      else if (method !== "GET" && c.kind === "cookie" && !("origin" in headers)) {
        headers.origin = jsonHeaders().origin;
      }
      // Through `world.t`, so a test may swap in a rebuilt app over the same database.
      return world.t.request(`/api/v1${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    },
  };
  world.guests = {
    p1: await joinGuest(world, P1, O1, "Gina"),
    p2: await joinGuest(world, P2, O1, "Gus"),
    x1: await joinGuest(world, X1, O2, "Xena"),
  };
  return world;
}

async function inviteId(t: TestApp, token: string): Promise<string> {
  const { hashToken } = await import("../tokens");
  const [row] = await t.db
    .select({ id: schema.invite.id })
    .from(schema.invite)
    .where(eq(schema.invite.tokenHash, hashToken(token)));
  if (!row) throw new Error("invite not found");
  return row.id;
}

/** Joins as a guest through a fresh reporter link invite, over HTTP. */
export async function joinGuest(
  w: Pick<World, "t" | "call">,
  projectId: string,
  organizationId: string,
  name: string,
): Promise<{ id: string; token: string }> {
  const token = await insertInvite(w.t.db, { organizationId, projectId, role: "reporter" });
  const res = await w.call(null, "POST", "/invites/guest", { token, name });
  if (res.status !== 201) throw new Error(`guest join failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { guest: { id: string }; token: string };
  return { id: body.guest.id, token: body.token };
}

// Comments (comments design §12): allowed domains on P1, P2 and X1, and one thread each by the
// reporter, the moderator, guest p1 and key rw on P1, by rep2 on P2 and by xowner on X1.

export const COMMENT_DOMAINS = { P1: "shop.test", P2: "blog.test", X1: "else.test" } as const;

export interface SeededComments {
  /** P1 threads. */
  rep: string;
  mod: string;
  guest: string;
  key: string;
  /** P2 thread by rep2. */
  p2: string;
  /** X1 thread by xowner. */
  x1: string;
}

/** Sets a project's reporter visibility (`own` or `all`) directly. */
export async function setVisibility(
  w: Pick<World, "t">,
  projectId: string,
  visibility: "own" | "all" | null,
): Promise<void> {
  const [row] = await w.t.db
    .select({ settings: schema.project.settings })
    .from(schema.project)
    .where(eq(schema.project.id, projectId));
  await w.t.db
    .update(schema.project)
    .set({
      settings: { ...((row?.settings as object) ?? {}), reporterVisibility: visibility },
    })
    .where(eq(schema.project.id, projectId));
}

/** Creates a comment over HTTP and returns its id; fails the test on anything but 201. */
export async function postComment(
  w: Pick<World, "call">,
  cred: Parameters<World["call"]>[0],
  projectId: string,
  body: Record<string, unknown>,
): Promise<string> {
  const res = await w.call(cred, "POST", `/projects/${projectId}/comments`, body);
  if (res.status !== 201) {
    throw new Error(`comment create failed: ${res.status} ${await res.text()}`);
  }
  return ((await res.json()) as { comment: { id: string } }).comment.id;
}

export async function seedComments(w: World): Promise<SeededComments> {
  for (const [key, domain] of Object.entries(COMMENT_DOMAINS)) {
    const id = w[key as keyof typeof COMMENT_DOMAINS];
    await w.t.db
      .update(schema.project)
      .set({ allowedDomains: [domain] })
      .where(eq(schema.project.id, id));
  }
  const at = (domain: string, path: string) => `https://${domain}${path}`;
  return {
    rep: await postComment(w, w.users.rep, w.P1, {
      body: "Reporter's thread",
      url: at(COMMENT_DOMAINS.P1, "/a"),
    }),
    mod: await postComment(w, w.users.mod, w.P1, {
      body: "Moderator's thread",
      url: at(COMMENT_DOMAINS.P1, "/b"),
    }),
    guest: await postComment(w, w.guests.p1.token, w.P1, {
      body: "Guest's thread",
      url: at(COMMENT_DOMAINS.P1, "/a?id=5"),
    }),
    key: await postComment(w, w.keys.rw, w.P1, {
      body: "Key's thread",
      url: at(COMMENT_DOMAINS.P1, "/c"),
    }),
    p2: await postComment(w, w.users.rep2, w.P2, {
      body: "P2 thread",
      url: at(COMMENT_DOMAINS.P2, "/"),
    }),
    x1: await postComment(w, w.users.xowner, w.X1, {
      body: "X1 thread",
      url: at(COMMENT_DOMAINS.X1, "/"),
    }),
  };
}

/** Inserts a mention row directly (part B writes them from bodies). */
export async function insertMention(
  w: Pick<World, "t">,
  commentId: string,
  person: { type: "user" | "guest"; id: string },
  replyId: string | null = null,
): Promise<void> {
  const { newId } = await import("@overmark/db");
  await w.t.db.insert(schema.mention).values({
    id: newId(),
    commentId,
    replyId,
    personType: person.type,
    personId: person.id,
  });
}

// Part B: events, people, widget calls.

/** Registers a listener that keeps every event; returns the list (cleared with `.length = 0`). */
export function recordEvents(w: Pick<World, "t">): DomainEvent[] {
  const seen: DomainEvent[] = [];
  w.t.events.on(async (_tx, event) => {
    seen.push(event);
  });
  return seen;
}

/** The token that mentions a person in a body. */
export const mentionOf = (p: { type: "user" | "guest"; id: string }) => `@[${p.type}:${p.id}]`;

export const userRef = (u: SignedIn) => ({ type: "user" as const, id: u.userId });
export const guestRef = (g: { id: string }) => ({ type: "guest" as const, id: g.id });

/** A project's public key. */
export async function publicKeyOf(w: Pick<World, "t">, projectId: string): Promise<string> {
  const [row] = await w.t.db
    .select({ key: schema.project.publicKey })
    .from(schema.project)
    .where(eq(schema.project.id, projectId));
  if (!row) throw new Error("no such project");
  return row.key;
}

/** Sets a project's `access.whoCanComment` (and optionally `captcha`) directly. */
export async function setAccess(
  w: Pick<World, "t">,
  projectId: string,
  access: { whoCanComment?: "invited" | "anyone"; captcha?: boolean },
): Promise<void> {
  const [row] = await w.t.db
    .select({ settings: schema.project.settings })
    .from(schema.project)
    .where(eq(schema.project.id, projectId));
  const settings = (row?.settings ?? {}) as { access?: object };
  await w.t.db
    .update(schema.project)
    .set({ settings: { ...settings, access: { ...(settings.access ?? {}), ...access } } })
    .where(eq(schema.project.id, projectId));
}

/**
 * A request to the widget API as a browser on `origin` sends it: `Origin` set (unless null), a
 * bearer (a token string) or none, JSON body when given. Extra headers override.
 */
export function widgetCall(
  w: Pick<World, "t">,
  publicKey: string,
  origin: string | null,
  token: string | null,
  method: string,
  path: string,
  body?: unknown,
  extra: Record<string, string> = {},
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (origin !== null) headers.origin = origin;
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  Object.assign(headers, extra);
  return w.t.request(`/api/v1/w/${publicKey}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// Screenshots (screenshots design §10.3).

/** A raw image upload over REST (`POST /projects/:id/uploads`), with a credential. */
export function uploadCall(
  w: Pick<World, "t">,
  cred: Parameters<World["call"]>[0],
  projectId: string,
  bytes: Uint8Array,
  type = "image/png",
  extra: Record<string, string> = {},
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": type };
  if (typeof cred === "string") headers.authorization = `Bearer ${cred}`;
  else if (cred && "cookie" in cred) {
    headers.cookie = cred.cookie;
    headers.origin = jsonHeaders().origin;
  } else if (cred && "kind" in cred && cred.kind === "bearer") {
    headers.authorization = `Bearer ${cred.value}`;
  } else if (cred && "kind" in cred && cred.kind === "cookie") {
    headers.cookie = cred.value;
    headers.origin = jsonHeaders().origin;
  }
  Object.assign(headers, extra);
  return w.t.request(`/api/v1/projects/${projectId}/uploads`, {
    method: "POST",
    headers,
    body: bytes as unknown as NonNullable<RequestInit["body"]>,
  });
}

/** Uploads over REST and returns the upload id; fails the test on anything but 201. */
export async function uploadImage(
  w: Pick<World, "t">,
  cred: Parameters<World["call"]>[0],
  projectId: string,
  bytes: Uint8Array,
  type = "image/png",
): Promise<string> {
  const res = await uploadCall(w, cred, projectId, bytes, type);
  if (res.status !== 201) throw new Error(`upload failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { upload: { id: string } }).upload.id;
}
