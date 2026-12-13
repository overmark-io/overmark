import { schema } from "@overmark/db";
import type { Actor, Comment, CommentCounts } from "@overmark/shared";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveActor } from "../../auth/actor";
import {
  createWorld,
  insertMention,
  postComment,
  type SeededComments,
  seedComments,
  setVisibility,
  type World,
} from "../../test/world";
import { databaseReachable } from "../../test-db";
import { commentScope, principalOf, visibleComments } from "./visibility";

// Comments design §3, part A test 4, and the brief's table: for every actor of the world, both
// reporter-visibility settings, own and others' threads, the exact visible set through list,
// get, counts and every list filter. Filters may only narrow the visible set.

const reachable = await databaseReachable();

type ActorName =
  | "anon"
  | "root"
  | "owner"
  | "orgAdmin"
  | "padmin"
  | "mod"
  | "rep"
  | "rep2"
  | "stranger"
  | "xowner"
  | "keyRW"
  | "keyRO"
  | "keyP2"
  | "keyX"
  | "guestP1"
  | "guestP2"
  | "guestX1";

const ACTORS: ActorName[] = [
  "anon",
  "root",
  "owner",
  "orgAdmin",
  "padmin",
  "mod",
  "rep",
  "rep2",
  "stranger",
  "xowner",
  "keyRW",
  "keyRO",
  "keyP2",
  "keyX",
  "guestP1",
  "guestP2",
  "guestX1",
];

type Thread = keyof SeededComments;
const P1_THREADS: Thread[] = ["rep", "mod", "guest", "key"];

/** What each actor reaches on P1: nothing (404), all four threads, or only their own. */
type P1Access = "none" | "all" | "own";

function p1Access(name: ActorName, visibility: "all" | "own"): P1Access {
  switch (name) {
    case "root":
    case "owner":
    case "orgAdmin":
    case "padmin":
    case "mod":
    case "keyRW":
    case "keyRO":
      return "all";
    case "rep":
    case "guestP1":
      return visibility;
    default:
      return "none";
  }
}

/** The P1 thread each reporter-level actor wrote. */
const OWN_THREAD: Partial<Record<ActorName, Thread>> = { rep: "rep", guestP1: "guest" };

/** Which seeded thread is visible to `name` (every project), as GET must answer. */
function visibleThreads(name: ActorName, visibility: "all" | "own"): Set<Thread> {
  const out = new Set<Thread>();
  const access = p1Access(name, visibility);
  if (access === "all") for (const t of P1_THREADS) out.add(t);
  if (access === "own") out.add(OWN_THREAD[name] as Thread);
  // P2 is always in `all` mode here: invited-only, no override.
  if (["root", "owner", "orgAdmin", "keyRW", "keyRO", "keyP2", "rep2", "guestP2"].includes(name)) {
    out.add("p2");
  }
  if (["root", "xowner", "keyX", "guestX1"].includes(name)) out.add("x1");
  return out;
}

/** Seeded P1 thread attributes, for computing what each filter must return. */
interface ThreadFacts {
  status: "open" | "in_progress" | "resolved";
  path: string;
  query: string;
  assignee: "padmin" | null;
  author: { type: "user" | "guest" | "api_key"; who: ActorName };
  body: string;
}

const FACTS: Record<"rep" | "mod" | "guest" | "key", ThreadFacts> = {
  rep: {
    status: "open",
    path: "/a",
    query: "",
    assignee: null,
    author: { type: "user", who: "rep" },
    body: "Reporter's thread",
  },
  mod: {
    status: "in_progress",
    path: "/b",
    query: "",
    assignee: "padmin",
    author: { type: "user", who: "mod" },
    body: "Moderator's thread",
  },
  guest: {
    status: "open",
    path: "/a",
    query: "id=5",
    assignee: null,
    author: { type: "guest", who: "guestP1" },
    body: "Guest's thread",
  },
  key: {
    status: "resolved",
    path: "/c",
    query: "",
    assignee: null,
    author: { type: "api_key", who: "keyRW" },
    body: "Key's thread",
  },
};

interface Filter {
  name: string;
  query: (w: World) => string;
  /** Whether a thread passes the filter, for the asking actor. */
  passes: (facts: ThreadFacts, me: ActorName) => boolean;
}

const FILTERS: Filter[] = [
  { name: "none", query: () => "", passes: () => true },
  { name: "status=open", query: () => "status=open", passes: (f) => f.status === "open" },
  {
    name: "status=in_progress,resolved",
    query: () => "status=in_progress,resolved",
    passes: (f) => f.status !== "open",
  },
  {
    name: "url path /a",
    query: () => `url=${encodeURIComponent("https://shop.test/a/?utm_source=x")}`,
    passes: (f) => f.path === "/a",
  },
  {
    name: "url exact /a?id=5",
    query: () => `url=${encodeURIComponent("https://staging.shop.test/a?id=5")}&match=exact`,
    passes: (f) => f.path === "/a" && f.query === "id=5",
  },
  { name: "assignee=none", query: () => "assignee=none", passes: (f) => f.assignee === null },
  {
    name: "assignee=me",
    query: () => "assignee=me",
    passes: (f, me) => f.assignee !== null && f.assignee === me,
  },
  {
    name: "assignee=<padmin>",
    query: (w) => `assignee=${w.users.padmin.userId}`,
    passes: (f) => f.assignee === "padmin",
  },
  {
    name: "author=me",
    query: () => "author=me",
    passes: (f, me) => f.author.who === me,
  },
  {
    name: "author=user:<rep>",
    query: (w) => `author=user:${w.users.rep.userId}`,
    passes: (f) => f.author.who === "rep",
  },
  {
    name: "author=guest:<guestP1>",
    query: (w) => `author=guest:${w.guests.p1.id}`,
    passes: (f) => f.author.who === "guestP1",
  },
  {
    name: "author=api_key:<rw>",
    query: (w) => `author=api_key:${w.keyIds.rw}`,
    passes: (f) => f.author.who === "keyRW",
  },
  { name: "q=thread", query: () => "q=thread", passes: () => true },
  { name: "q=GUEST (case)", query: () => "q=GUEST", passes: (f) => f.body.startsWith("Guest") },
  { name: "q=xyz (nothing)", query: () => "q=xyz", passes: () => false },
  {
    name: "combined status=open & url /a & q=rep",
    query: () => `status=open&url=${encodeURIComponent("https://shop.test/a")}&q=rep`,
    passes: (f) => f.status === "open" && f.path === "/a" && f.body.includes("Rep"),
  },
];

describe.skipIf(!reachable)("comment visibility", () => {
  let w: World;
  let s: SeededComments;
  let threadName: Map<string, Thread>;

  const cred = (name: ActorName) => {
    switch (name) {
      case "anon":
        return null;
      case "keyRW":
        return w.keys.rw;
      case "keyRO":
        return w.keys.ro;
      case "keyP2":
        return w.keys.p2;
      case "keyX":
        return w.keys.x;
      case "guestP1":
        return w.guests.p1.token;
      case "guestP2":
        return w.guests.p2.token;
      case "guestX1":
        return w.guests.x1.token;
      default:
        return w.users[name];
    }
  };

  const actorOf = async (name: ActorName): Promise<Actor> => {
    const c = cred(name);
    const headers = new Headers();
    if (c === null) return { type: "anonymous" };
    if (typeof c === "string") headers.set("authorization", `Bearer ${c}`);
    else headers.set("cookie", c.cookie);
    return (await resolveActor(w.t, headers)).actor;
  };

  beforeAll(async () => {
    w = await createWorld();
    s = await seedComments(w);
    threadName = new Map(Object.entries(s).map(([k, v]) => [v, k as Thread]));
    // Make the facts true: mod's thread in progress and assigned to the project admin, the
    // key's resolved.
    expect(
      (
        await w.call(w.users.mod, "PATCH", `/comments/${s.mod}`, {
          status: "in_progress",
          assigneeId: w.users.padmin.userId,
        })
      ).status,
    ).toBe(200);
    expect(
      (await w.call(w.keys.rw, "PATCH", `/comments/${s.key}`, { status: "resolved" })).status,
    ).toBe(200);
  });
  afterAll(() => w?.t.close());

  const names = (items: { id: string }[]) =>
    items.map((i) => threadName.get(i.id) ?? `?${i.id}`).sort();

  describe.each(["all", "own"] as const)("P1 in %s mode", (visibility) => {
    beforeAll(async () => {
      await setVisibility(w, w.P1, visibility);
    });

    describe.each(ACTORS)("%s", (name) => {
      const access = () => p1Access(name, visibility);

      const expectedP1 = (filter: Filter): Thread[] => {
        const visible = [...visibleThreads(name, visibility)].filter((t) => P1_THREADS.includes(t));
        return visible
          .filter((t) => filter.passes(FACTS[t as keyof typeof FACTS], name))
          .sort() as Thread[];
      };

      it.each(FILTERS.map((f) => [f.name, f] as const))(
        "list with filter %s returns exactly the visible matching threads",
        async (_, filter) => {
          const qs = filter.query(w);
          const res = await w.call(cred(name), "GET", `/projects/${w.P1}/comments?${qs}`);
          if (name === "anon") return expect(res.status).toBe(401);
          if (access() === "none") return expect(res.status).toBe(404);
          expect(res.status).toBe(200);
          const body = (await res.json()) as { items: Comment[]; nextCursor: string | null };
          expect(names(body.items)).toEqual(expectedP1(filter));
          expect(body.nextCursor).toBeNull();
        },
      );

      it("counts equal the visible threads per status", async () => {
        const res = await w.call(cred(name), "GET", `/projects/${w.P1}/comments/counts`);
        if (name === "anon") return expect(res.status).toBe(401);
        if (access() === "none") return expect(res.status).toBe(404);
        const counts = (await res.json()) as CommentCounts;
        const all = expectedP1(FILTERS[0] as Filter).map((t) => FACTS[t as keyof typeof FACTS]);
        expect(counts).toEqual({
          open: all.filter((f) => f.status === "open").length,
          inProgress: all.filter((f) => f.status === "in_progress").length,
          resolved: all.filter((f) => f.status === "resolved").length,
        });
      });

      it("get answers 200 exactly for visible threads and one identical 404 otherwise", async () => {
        const visible = visibleThreads(name, visibility);
        const missing = await w.call(cred(name), "GET", "/comments/AAAAAAAAAAAAAAAAAAAA");
        const missingBody = await missing.text();
        for (const [thread, id] of Object.entries(s) as [Thread, string][]) {
          const res = await w.call(cred(name), "GET", `/comments/${id}`);
          if (name === "anon") {
            expect(res.status).toBe(401);
            continue;
          }
          if (visible.has(thread)) {
            expect(res.status, `${name} GET ${thread}`).toBe(200);
          } else {
            expect(res.status, `${name} GET ${thread}`).toBe(404);
            expect(await res.text()).toBe(missingBody);
          }
        }
      });

      it("the list on P2 and X1 shows only what the actor reaches there", async () => {
        for (const [project, thread] of [
          [w.P2, "p2"],
          [w.X1, "x1"],
        ] as const) {
          const res = await w.call(cred(name), "GET", `/projects/${project}/comments`);
          if (name === "anon") {
            expect(res.status).toBe(401);
            continue;
          }
          if (!visibleThreads(name, visibility).has(thread)) {
            expect(res.status).toBe(404);
            continue;
          }
          expect(res.status).toBe(200);
          expect(names(((await res.json()) as { items: Comment[] }).items)).toEqual([thread]);
        }
      });
    });
  });

  describe("commentScope", () => {
    it("partitions P1, P2 and X1 for every actor by can() only", async () => {
      await setVisibility(w, w.P1, "own");
      const rows = await w.t.db
        .select()
        .from(schema.project)
        .where(inArray(schema.project.id, [w.P1, w.P2, w.X1]));
      const label = (id: string) => (id === w.P1 ? "P1" : id === w.P2 ? "P2" : "X1");
      const expected: Record<ActorName, { all: string[]; own: string[] }> = {
        anon: { all: [], own: [] },
        root: { all: ["P1", "P2", "X1"], own: [] },
        owner: { all: ["P1", "P2"], own: [] },
        orgAdmin: { all: ["P1", "P2"], own: [] },
        padmin: { all: ["P1"], own: [] },
        mod: { all: ["P1"], own: [] },
        rep: { all: [], own: ["P1"] },
        rep2: { all: ["P2"], own: [] },
        stranger: { all: [], own: [] },
        xowner: { all: ["X1"], own: [] },
        keyRW: { all: ["P1", "P2"], own: [] },
        keyRO: { all: ["P1", "P2"], own: [] },
        keyP2: { all: ["P2"], own: [] },
        keyX: { all: ["X1"], own: [] },
        guestP1: { all: [], own: ["P1"] },
        guestP2: { all: ["P2"], own: [] },
        guestX1: { all: ["X1"], own: [] },
      };
      for (const name of ACTORS) {
        const scope = commentScope(await actorOf(name), rows);
        expect(
          { all: scope.all.map(label).sort(), own: scope.own.map(label).sort() },
          name,
        ).toEqual(expected[name]);
      }
    });

    it("visibleComments with both arrays empty matches nothing", async () => {
      const rows = await w.t.db
        .select({ id: schema.comment.id })
        .from(schema.comment)
        .where(visibleComments({ type: "user", id: w.users.rep.userId }, { all: [], own: [] }));
      expect(rows).toEqual([]);
    });
  });

  describe("mentions and assignments add exactly that thread (own mode)", () => {
    const visibleIds = async (name: ActorName, projectIds: string[]) => {
      const actor = await actorOf(name);
      const me = principalOf(actor);
      if (!me) throw new Error("anonymous");
      const rows = await w.t.db
        .select()
        .from(schema.project)
        .where(inArray(schema.project.id, projectIds));
      const found = await w.t.db
        .select({ id: schema.comment.id })
        .from(schema.comment)
        .where(visibleComments(me, commentScope(actor, rows)));
      return found.map((r) => threadName.get(r.id) ?? r.id).sort();
    };

    beforeAll(async () => {
      await setVisibility(w, w.P1, "own");
    });

    it("a mention of the reporter adds the moderator's thread, and only it", async () => {
      expect(await visibleIds("rep", [w.P1, w.P2, w.X1])).toEqual(["rep"]);
      await insertMention(w, s.mod, { type: "user", id: w.users.rep.userId });
      expect(await visibleIds("rep", [w.P1, w.P2, w.X1])).toEqual(["mod", "rep"]);
      expect((await w.call(w.users.rep, "GET", `/comments/${s.mod}`)).status).toBe(200);
      const list = await w.call(w.users.rep, "GET", `/projects/${w.P1}/comments`);
      expect(names(((await list.json()) as { items: Comment[] }).items)).toEqual(["mod", "rep"]);
      await w.t.db.delete(schema.mention).where(eq(schema.mention.commentId, s.mod));
      expect(await visibleIds("rep", [w.P1])).toEqual(["rep"]);
      expect((await w.call(w.users.rep, "GET", `/comments/${s.mod}`)).status).toBe(404);
    });

    it("a mention in a reply counts the same", async () => {
      const reply = await w.call(w.users.mod, "POST", `/comments/${s.mod}/replies`, {
        body: "ping",
      });
      const replyId = ((await reply.json()) as { reply: { id: string } }).reply.id;
      await insertMention(w, s.mod, { type: "guest", id: w.guests.p1.id }, replyId);
      expect(await visibleIds("guestP1", [w.P1])).toEqual(["guest", "mod"]);
      await w.t.db.delete(schema.mention).where(eq(schema.mention.commentId, s.mod));
      expect(await visibleIds("guestP1", [w.P1])).toEqual(["guest"]);
    });

    it("an assignment adds exactly the assigned thread", async () => {
      const t = await postComment(w, w.users.mod, w.P1, {
        body: "assign me",
        url: "https://shop.test/z",
      });
      threadName.set(t, "assigned" as Thread);
      expect(await visibleIds("rep", [w.P1])).toEqual(["rep"]);
      expect(
        (await w.call(w.users.mod, "PATCH", `/comments/${t}`, { assigneeId: w.users.rep.userId }))
          .status,
      ).toBe(200);
      expect(await visibleIds("rep", [w.P1])).toEqual(["assigned", "rep"]);
      expect((await w.call(w.users.rep, "GET", `/comments/${t}`)).status).toBe(200);
      const counts = await w.call(w.users.rep, "GET", `/projects/${w.P1}/comments/counts`);
      expect(await counts.json()).toEqual({ open: 2, inProgress: 0, resolved: 0 });
      await w.t.db.delete(schema.comment).where(eq(schema.comment.id, t));
    });

    it("a mention in another project never reaches across", async () => {
      // rep has no role on P2 (same organization) nor X1 (another organization).
      await insertMention(w, s.p2, { type: "user", id: w.users.rep.userId });
      await insertMention(w, s.x1, { type: "user", id: w.users.rep.userId });
      // Even a mention row with a P1 principal pointing at a P2 thread grants nothing.
      expect(await visibleIds("rep", [w.P1, w.P2, w.X1])).toEqual(["rep"]);
      expect((await w.call(w.users.rep, "GET", `/comments/${s.p2}`)).status).toBe(404);
      expect((await w.call(w.users.rep, "GET", `/comments/${s.x1}`)).status).toBe(404);
      expect((await w.call(w.users.rep, "GET", `/projects/${w.P2}/comments`)).status).toBe(404);
      expect(
        (await w.call(w.users.rep, "PATCH", `/comments/${s.p2}`, { status: "resolved" })).status,
      ).toBe(404);
      await w.t.db
        .delete(schema.mention)
        .where(
          and(
            inArray(schema.mention.commentId, [s.p2, s.x1]),
            eq(schema.mention.personId, w.users.rep.userId),
          ),
        );
    });

    it("a mention of a guest of another project grants nothing on P1", async () => {
      await insertMention(w, s.rep, { type: "guest", id: w.guests.p2.id });
      expect((await w.call(w.guests.p2.token, "GET", `/comments/${s.rep}`)).status).toBe(404);
      await w.t.db.delete(schema.mention).where(eq(schema.mention.commentId, s.rep));
    });
  });
});
