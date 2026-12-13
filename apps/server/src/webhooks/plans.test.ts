import { newId } from "@overmark/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorld, type World } from "../test/world";
import { databaseReachable } from "../test-db";

// Review S2: the webhook statements that run often are served by their indexes on a busy
// instance (60 000 deliveries of one endpoint, 20 000 of them retries waiting), read from their
// query plans:
// - the delivery list of a quiet endpoint walks webhook_delivery_endpoint_created_idx in order;
// - the listener's per-endpoint backlog count reads the pending partial index, not the log;
// - the worker's "due" condition is two index ranges, not a sequential scan.

const reachable = await databaseReachable();

interface PlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Sort Key"?: string[];
  Plans?: PlanNode[];
}

const nodes = (plan: PlanNode): PlanNode[] => [plan, ...(plan.Plans ?? []).flatMap(nodes)];

describe.skipIf(!reachable)("webhook query plans on a busy instance (review S2)", () => {
  let w: World;
  const busy = newId();
  const quiet = newId();
  let captured: { query: string; params: unknown[] }[] | null = null;

  beforeAll(async () => {
    w = await createWorld();
    const sql = w.t.db.$client;
    for (const id of [busy, quiet]) {
      await sql`insert into webhook_endpoint (id, project_id, url, events, secret_enc, secret_start)
        values (${id}, ${w.P1}, 'https://hooks.example.com/h', array['comment.created'], 'v1.a.b.c', 'whsec_abcdef')`;
    }
    await sql.unsafe(
      `insert into webhook_delivery (id, message_id, endpoint_id, project_id, event_type, payload, status, tx_id, next_attempt_at, created_at)
       select 'bd' || g, 'msg_' || g, $1, $2, 'comment.created', '{}',
              case when g % 3 = 0 then 'pending' else 'delivered' end, g,
              now() + interval '1 hour', now() - g * interval '40 seconds'
       from generate_series(1, 60000) g`,
      [busy, w.P1],
    );
    await sql.unsafe(
      `insert into webhook_delivery (id, message_id, endpoint_id, project_id, event_type, payload, status, created_at)
       select 'qd' || g, 'msg_q' || g, $1, $2, 'comment.created', '{}', 'delivered',
              now() - interval '20 days' - g * interval '1 minute'
       from generate_series(1, 3) g`,
      [quiet, w.P1],
    );
    await sql.unsafe("analyze webhook_delivery");
    const unsafe = sql.unsafe.bind(sql);
    sql.unsafe = ((query: string, params?: unknown[], ...rest: unknown[]) => {
      captured?.push({ query, params: params ?? [] });
      return (unsafe as (...a: unknown[]) => unknown)(query, params, ...rest);
    }) as typeof sql.unsafe;
  }, 60_000);
  afterAll(() => w?.t.close());

  async function explain(query: string, params: unknown[] = []): Promise<PlanNode[]> {
    const rows = await w.t.db.$client.unsafe(`explain (format json) ${query}`, params as never[]);
    const json = (rows[0] as Record<string, unknown>)["QUERY PLAN"] as { Plan: PlanNode }[];
    return nodes((json[0] as { Plan: PlanNode }).Plan);
  }

  const seqScans = (plan: PlanNode[]) =>
    plan.filter((n) => n["Node Type"] === "Seq Scan" && n["Relation Name"] === "webhook_delivery");

  it("the delivery list of a quiet endpoint walks its index in order, without a sort", async () => {
    captured = [];
    const res = await w.call(
      w.users.owner,
      "GET",
      `/projects/${w.P1}/webhooks/${quiet}/deliveries?limit=50`,
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { items: unknown[] }).items).toHaveLength(3);
    const seen = captured;
    captured = null;
    const list = seen.find(
      (q) => /from "webhook_delivery"/.test(q.query) && /order by/i.test(q.query),
    );
    expect(list).toBeDefined();
    const plan = await explain(list?.query ?? "", list?.params);
    expect(plan.some((n) => n["Index Name"] === "webhook_delivery_endpoint_created_idx")).toBe(
      true,
    );
    expect(plan.filter((n) => /Sort/.test(n["Node Type"]))).toEqual([]);
    expect(seqScans(plan)).toEqual([]);
  });

  it("the listener's backlog count reads pending rows only (same statement as listener.ts)", async () => {
    const backlog = (id: string) =>
      explain(
        `select count(*)::int as n from (
           select 1 from webhook_delivery
           where endpoint_id = $1 and status = 'pending'
           limit 10001) x`,
        [id],
      );
    // A quiet endpoint on a busy instance: the endpoint-led pending index, not every pending row
    // of the instance nor the endpoint's whole log.
    const quietPlan = await backlog(quiet);
    expect(quietPlan.some((n) => n["Index Name"] === "webhook_delivery_coalesce_idx")).toBe(true);
    expect(seqScans(quietPlan)).toEqual([]);
    // The busy endpoint: any index that holds pending rows only.
    const busyPlan = await backlog(busy);
    const used = busyPlan.map((n) => n["Index Name"]).filter(Boolean);
    expect(used.length).toBeGreaterThan(0);
    for (const index of used) {
      expect(["webhook_delivery_coalesce_idx", "webhook_delivery_pending_due_idx"]).toContain(
        index,
      );
    }
    expect(seqScans(busyPlan)).toEqual([]);
  });

  it("the worker's due condition is two index ranges (same condition as worker.ts)", async () => {
    const plan = await explain(
      `select d.endpoint_id from webhook_delivery d
       where ((d.status = 'pending' and d.next_attempt_at <= now())
           or (d.status = 'sending' and d.locked_until < now()))`,
    );
    const used = plan.map((n) => n["Index Name"]).filter(Boolean);
    expect(used).toEqual(
      expect.arrayContaining([
        "webhook_delivery_pending_due_idx",
        "webhook_delivery_sending_lease_idx",
      ]),
    );
    expect(seqScans(plan)).toEqual([]);
  });
});
