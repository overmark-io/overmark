import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createWorld,
  mentionOf,
  type SeededComments,
  seedComments,
  setVisibility,
  userRef,
  type World,
} from "../../test/world";
import { databaseReachable } from "../../test-db";

// Comments review M2 and M3, read from the query plans of the statements the routes send, on a
// project with 30 000 comments inserted directly:
// - M3: inbox counts, the three inbox lists, and the list and counts for a reader in `own` mode
//   do no sequential scan of `comment` for a person with nothing to show; they start from the
//   indexed sets (author, assignee, follower, mention) and join `comment`.
// - M2: the main list, its cursor pages, the inbox order and the audit log are served in index
//   order (no Sort node over the table).

const reachable = await databaseReachable();

interface PlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Sort Key"?: string[];
  Plans?: PlanNode[];
}

function nodes(plan: PlanNode): PlanNode[] {
  return [plan, ...(plan.Plans ?? []).flatMap(nodes)];
}

describe.skipIf(!reachable)("query plans on a large project (review M2, M3)", () => {
  let w: World;
  let s: SeededComments;
  let captured: { query: string; params: unknown[] }[] | null = null;

  beforeAll(async () => {
    w = await createWorld();
    s = await seedComments(w);
    await setVisibility(w, w.P1, "own");
    const sql = w.t.db.$client;
    await sql.unsafe(
      `insert into comment (id, project_id, author_type, author_id, author_name, body, url, url_path, url_query, last_activity_at, created_at)
       select 'big' || lpad(g::text, 8, '0'), $1, 'api_key', $2, 'rw', 'body ' || g,
              'https://shop.test/p/' || (g % 100), '/p/' || (g % 100), '',
              timestamptz '2026-10-01' + g * interval '1 minute', timestamptz '2026-10-01' + g * interval '1 minute'
       from generate_series(1, 30000) g`,
      [w.P1, w.keyIds.rw],
    );
    await sql.unsafe(
      `insert into audit_log (id, created_at, actor_type, actor_id, actor_label, via, organization_id, action, meta)
       select 'aud' || g, timestamptz '2026-10-01' + g * interval '1 second', 'user', $2, 'x', 'organization', $1, 'x.y', '{}'
       from generate_series(1, 30000) g`,
      [w.O1, w.users.owner.userId],
    );
    // The owner follows every thread: the inbox order must come from an index, not a sort.
    await sql.unsafe(
      `insert into comment_follower (comment_id, person_type, person_id, reason)
       select id, 'user', $1, 'manual' from comment where project_id = $2 on conflict do nothing`,
      [w.users.owner.userId, w.P1],
    );
    await sql.unsafe("analyze");
    const unsafe = sql.unsafe.bind(sql);
    sql.unsafe = ((query: string, params?: unknown[], ...rest: unknown[]) => {
      captured?.push({ query, params: params ?? [] });
      return (unsafe as (...a: unknown[]) => unknown)(query, params, ...rest);
    }) as typeof sql.unsafe;
  }, 60_000);
  afterAll(() => w?.t.close());

  /** The plans of the read statements on `table` that one request sends. */
  async function plansOf(call: () => Promise<Response>, table: RegExp): Promise<PlanNode[]> {
    captured = [];
    const res = await call();
    expect(res.status).toBe(200);
    await res.text();
    const seen = captured;
    captured = null;
    const plans: PlanNode[] = [];
    for (const q of seen) {
      if (
        !/^\s*select/i.test(q.query) ||
        !table.test(q.query) ||
        / for (update|share)/i.test(q.query)
      ) {
        continue;
      }
      const rows = await w.t.db.$client.unsafe(
        `explain (format json) ${q.query}`,
        q.params as never[],
      );
      const json = (rows[0] as Record<string, unknown>)["QUERY PLAN"] as { Plan: PlanNode }[];
      plans.push((json[0] as { Plan: PlanNode }).Plan);
    }
    expect(plans.length).toBeGreaterThan(0);
    return plans;
  }

  const seqScansOfComment = (plans: PlanNode[]) =>
    plans
      .flatMap(nodes)
      .filter((n) => n["Node Type"] === "Seq Scan" && n["Relation Name"] === "comment");

  const COMMENT = /"comment"/;

  it("M3: no sequential scan of comment for people with nothing (or little) to show", async () => {
    const guest = w.guests.p1.token;
    const rep2 = w.users.rep2; // reaches P2 only, owns one thread there
    const rep = w.users.rep; // own mode on P1, one thread of their own
    const cases: [string, () => Promise<Response>][] = [
      ["inbox counts, guest", () => w.call(guest, "GET", "/inbox/counts")],
      ["inbox counts, reporter", () => w.call(rep, "GET", "/inbox/counts")],
      ["inbox counts, rep2", () => w.call(rep2, "GET", "/inbox/counts")],
      ["inbox mine, guest", () => w.call(guest, "GET", "/inbox?list=mine")],
      ["inbox following, guest", () => w.call(guest, "GET", "/inbox?list=following")],
      ["inbox mentions, guest", () => w.call(guest, "GET", "/inbox?list=mentions")],
      ["inbox mine, reporter unread", () => w.call(rep, "GET", "/inbox?list=mine&unread=true")],
      ["list, reporter own mode", () => w.call(rep, "GET", `/projects/${w.P1}/comments`)],
      ["counts, reporter own mode", () => w.call(rep, "GET", `/projects/${w.P1}/comments/counts`)],
      ["list, guest own mode", () => w.call(guest, "GET", `/projects/${w.P1}/comments`)],
      ["counts, guest own mode", () => w.call(guest, "GET", `/projects/${w.P1}/comments/counts`)],
    ];
    for (const [label, call] of cases) {
      expect(seqScansOfComment(await plansOf(call, COMMENT)), label).toEqual([]);
    }
  });

  it("M3: the rewritten statements still return the same threads", async () => {
    const r = await w.call(w.users.mod, "POST", `/comments/${s.mod}/replies`, {
      body: `see ${mentionOf(userRef(w.users.rep))}`,
    });
    expect(r.status).toBe(201);
    const counts = await (await w.call(w.users.rep, "GET", "/inbox/counts")).json();
    expect(counts).toEqual({ mine: 0, following: 1, mentions: 1, total: 1 });
    const list = (await (
      await w.call(w.users.rep, "GET", `/projects/${w.P1}/comments`)
    ).json()) as { items: { id: string }[] };
    expect(list.items.map((i) => i.id).sort()).toEqual([s.rep, s.mod].sort());
  });

  /** The plan reads `index` and sorts nothing on its way to the rows. */
  function servedByIndex(plans: PlanNode[], index: string) {
    const all = plans.flatMap(nodes);
    expect(all.some((n) => n["Index Name"] === index)).toBe(true);
    expect(
      all.filter((n) => n["Node Type"] === "Sort" || n["Node Type"] === "Incremental Sort"),
    ).toEqual(
      expect.not.arrayContaining([
        expect.objectContaining({
          "Sort Key": expect.arrayContaining([
            expect.stringMatching(/created_at|last_activity_at/),
          ]),
        }),
      ]),
    );
  }

  it("M2: the main list and a cursor page walk comment_project_created_idx without sorting", async () => {
    const first = await plansOf(
      () => w.call(w.keys.rw, "GET", `/projects/${w.P1}/comments?limit=50`),
      /from "comment" left join/,
    );
    servedByIndex(first, "comment_project_created_idx");
    const page = (await (
      await w.call(w.keys.rw, "GET", `/projects/${w.P1}/comments?limit=50`)
    ).json()) as { nextCursor: string };
    const next = await plansOf(
      () =>
        w.call(w.keys.rw, "GET", `/projects/${w.P1}/comments?limit=50&cursor=${page.nextCursor}`),
      /from "comment" left join/,
    );
    servedByIndex(next, "comment_project_created_idx");
  });

  it("M2: the inbox order of a long list walks comment_activity_idx without sorting", async () => {
    const plans = await plansOf(
      () => w.call(w.users.owner, "GET", "/inbox?list=following&limit=50"),
      /from "comment" left join/,
    );
    servedByIndex(plans, "comment_activity_idx");
  });

  it("M2: the organization audit log walks its index without sorting", async () => {
    const plans = await plansOf(
      () => w.call(w.users.owner, "GET", `/organizations/${w.O1}/audit?limit=50`),
      /from "audit_log"/,
    );
    servedByIndex(plans, "audit_log_organization_id_created_at_idx");
  });
});
