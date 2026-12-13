import { existsSync } from "node:fs";
import { join } from "node:path";
import { newId, schema } from "@overmark/db";
import { eq, isNull } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as organizations from "../services/organizations";
import { insertProject, userCaller, waitFor } from "../test/helpers";
import { makePng } from "../test/images";
import { tempLocalStorage } from "../test/storage";
import {
  COMMENT_DOMAINS,
  createWorld,
  postComment,
  seedComments,
  setVisibility,
  uploadImage,
  type World,
} from "../test/world";
import { databaseReachable } from "../test-db";
import { startStorageGc } from "./gc";
import type { LocalStorage } from "./local";
import type { Storage } from "./types";
import { StorageError } from "./types";

// Screenshots design §10.3 test 11: tombstones in the deleting transaction, files deleted after
// commit by the GC worker (woken by NOTIFY), rollbacks keep everything, project and organization
// deletes, expired uploads, backoff, and SKIP LOCKED between workers.

const reachable = await databaseReachable();
const SHOP = `https://${COMMENT_DOMAINS.P1}`;
const PNG = makePng(48, 32);
const silent = pino({ level: "silent" });

describe.skipIf(!reachable)("storage GC", () => {
  let w: World;
  let storage: LocalStorage;

  beforeAll(async () => {
    storage = tempLocalStorage();
    w = await createWorld({ storage });
    await seedComments(w);
    await setVisibility(w, w.P1, "all");
  });
  afterAll(() => w?.t.close());

  const fileExists = async (attachmentId: string, key?: string) => {
    const k =
      key ??
      (
        await w.t.db
          .select({ k: schema.attachment.storageKey })
          .from(schema.attachment)
          .where(eq(schema.attachment.id, attachmentId))
      )[0]?.k;
    return k ? existsSync(join(storage.root, k)) : false;
  };
  const keyOf = async (id: string) =>
    (
      await w.t.db
        .select({ k: schema.attachment.storageKey })
        .from(schema.attachment)
        .where(eq(schema.attachment.id, id))
    )[0]?.k as string;
  const tombstones = async () =>
    (await w.t.db.select().from(schema.storageDeletion)).map((r) => r.storageKey);

  const withShot = async (
    projectId = w.P1,
    domain = SHOP,
    cred: Parameters<World["call"]>[0] = w.users.rep,
  ) => {
    const uploadId = await uploadImage(w, cred, projectId, PNG);
    const commentId = await postComment(w, cred, projectId, {
      body: "with shot",
      url: `${domain}/gc`,
      screenshot: { uploadId },
    });
    return { uploadId, commentId, key: await keyOf(uploadId) };
  };

  it("comment delete: the tombstone appears with the commit, NOTIFY wakes the worker, the file goes", {
    timeout: 15_000,
  }, async () => {
    const gc = startStorageGc({
      db: w.t.db,
      storage,
      logger: silent,
      debounceMs: 10,
      sweepMs: 3_600_000,
    });
    try {
      await gc.idle();
      const { commentId, key } = await withShot();
      expect(existsSync(join(storage.root, key))).toBe(true);
      const runsBefore = gc.runs();
      // Delete in a transaction held open: a second connection sees no tombstone yet.
      let release!: () => void;
      const held = new Promise<void>((r) => {
        release = r;
      });
      const deleting = w.t.db.$client.begin(async (sql) => {
        await sql`delete from comment where id = ${commentId}`;
        expect((await sql`select 1 from storage_deletion where storage_key = ${key}`).length).toBe(
          1,
        );
        await held;
      });
      await waitFor(async () => {
        const rows = await w.t.db.$client`
          select 1 from pg_stat_activity where state = 'idle in transaction' and datname = current_database()`;
        return rows.length > 0;
      });
      expect(await tombstones()).not.toContain(key);
      expect(existsSync(join(storage.root, key))).toBe(true);
      release();
      await deleting;
      // Woken by NOTIFY, not by the sweep (an hour away).
      await waitFor(() => !existsSync(join(storage.root, key)), 5000);
      expect(gc.runs()).toBeGreaterThan(runsBefore);
      await gc.idle();
      expect(await tombstones()).not.toContain(key);
      // The worker's own sweeps (deleting nothing) do not wake it again.
      const settled = gc.runs();
      await new Promise((r) => setTimeout(r, 300));
      expect(gc.runs()).toBe(settled);
    } finally {
      await gc.stop();
    }
  });

  it("a rolled-back delete keeps the row, the file and no tombstone", async () => {
    const { commentId, uploadId, key } = await withShot();
    await w.t.db.$client
      .begin(async (sql) => {
        await sql`delete from comment where id = ${commentId}`;
        throw new Error("roll back");
      })
      .catch(() => {});
    expect(await keyOf(uploadId)).toBe(key);
    expect(await tombstones()).not.toContain(key);
    const gc = startStorageGc({ db: w.t.db, storage, logger: silent, listen: false });
    await gc.run();
    await gc.stop();
    expect(existsSync(join(storage.root, key))).toBe(true);
  });

  it("removing a screenshot and deleting a comment over the API tombstone through the trigger", async () => {
    const a = await withShot();
    const b = await withShot();
    expect(
      (await w.call(w.users.rep, "DELETE", `/comments/${a.commentId}/screenshot`)).status,
    ).toBe(204);
    expect((await w.call(w.users.rep, "DELETE", `/comments/${b.commentId}`)).status).toBe(204);
    expect(await tombstones()).toEqual(expect.arrayContaining([a.key, b.key]));
    const gc = startStorageGc({ db: w.t.db, storage, logger: silent, listen: false });
    const result = await gc.run();
    await gc.stop();
    expect(result.deleted).toBeGreaterThanOrEqual(2);
    expect(existsSync(join(storage.root, a.key))).toBe(false);
    expect(existsSync(join(storage.root, b.key))).toBe(false);
  });

  it("project delete and organization delete remove every file, pending uploads included", async () => {
    const owner = await w.t.user(`gc-owner-${newId()}@x.test`, "GC Owner");
    const org = (
      await organizations.create(w.t.db, userCaller(owner.userId), { name: "GC Org" }, owner.userId)
    ).id;
    const pa = await insertProject(w.t.db, org, "A");
    const pb = await insertProject(w.t.db, org, "B");
    for (const p of [pa, pb]) {
      await w.t.db
        .update(schema.project)
        .set({ allowedDomains: ["gc.test"] })
        .where(eq(schema.project.id, p));
    }
    const attached = await withShot(pa, "https://gc.test", owner);
    const pending = await keyOf(await uploadImage(w, owner, pa, PNG));
    const inB = await withShot(pb, "https://gc.test", owner);
    const pendingB = await keyOf(await uploadImage(w, owner, pb, PNG));
    for (const k of [attached.key, pending, inB.key, pendingB]) {
      expect(existsSync(join(storage.root, k))).toBe(true);
    }
    const del = await w.call(owner, "DELETE", `/projects/${pa}`);
    expect(del.status).toBe(204);
    expect(await tombstones()).toEqual(expect.arrayContaining([attached.key, pending]));
    await organizations.remove(w.t.db, userCaller(owner.userId), org);
    expect(await tombstones()).toEqual(expect.arrayContaining([inB.key, pendingB]));
    const gc = startStorageGc({ db: w.t.db, storage, logger: silent, listen: false });
    await gc.run();
    await gc.stop();
    for (const k of [attached.key, pending, inB.key, pendingB]) {
      expect(existsSync(join(storage.root, k)), k).toBe(false);
    }
  });

  it("expired uploads are swept: row, then file", async () => {
    const id = await uploadImage(w, w.users.rep, w.P1, PNG);
    const key = await keyOf(id);
    await w.t.db
      .update(schema.attachment)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.attachment.id, id));
    const fresh = await uploadImage(w, w.users.rep, w.P1, PNG);
    const gc = startStorageGc({ db: w.t.db, storage, logger: silent, listen: false });
    const result = await gc.run();
    await gc.stop();
    expect(result.expired).toBeGreaterThanOrEqual(1);
    expect(await keyOf(id)).toBeUndefined();
    expect(existsSync(join(storage.root, key))).toBe(false);
    expect(await fileExists(fresh)).toBe(true);
    await w.t.db.delete(schema.attachment).where(isNull(schema.attachment.commentId));
  });

  it("a failing driver backs off (next_attempt_at grows, last_error kept) and later succeeds", async () => {
    const { commentId, key } = await withShot();
    await w.t.db.delete(schema.comment).where(eq(schema.comment.id, commentId));
    let fail = true;
    const flaky: Storage = {
      ...storage,
      delete: async (k) => {
        if (fail) throw new StorageError("s3 DELETE 503 SlowDown");
        return storage.delete(k);
      },
    };
    const gc = startStorageGc({ db: w.t.db, storage: flaky, logger: silent, listen: false });
    await gc.run();
    const [first] = await w.t.db
      .select()
      .from(schema.storageDeletion)
      .where(eq(schema.storageDeletion.storageKey, key));
    expect(first).toMatchObject({ attempts: 1, lastError: "s3 DELETE 503 SlowDown" });
    expect(first?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 60_000);
    // Due again: the second failure waits longer.
    await w.t.db
      .update(schema.storageDeletion)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(schema.storageDeletion.storageKey, key));
    await gc.run();
    const [second] = await w.t.db
      .select()
      .from(schema.storageDeletion)
      .where(eq(schema.storageDeletion.storageKey, key));
    expect(second?.attempts).toBe(2);
    expect(second?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 3 * 60_000);
    expect(existsSync(join(storage.root, key))).toBe(true);
    fail = false;
    await w.t.db
      .update(schema.storageDeletion)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(schema.storageDeletion.storageKey, key));
    await gc.run();
    await gc.stop();
    expect(await tombstones()).not.toContain(key);
    expect(existsSync(join(storage.root, key))).toBe(false);
  });

  it("logs once at error after 20 attempts", async () => {
    const { commentId, key } = await withShot();
    await w.t.db.delete(schema.comment).where(eq(schema.comment.id, commentId));
    await w.t.db
      .update(schema.storageDeletion)
      .set({ attempts: 19 })
      .where(eq(schema.storageDeletion.storageKey, key));
    const lines: { level: number; msg: string }[] = [];
    const logger = pino({ level: "info" }, { write: (l: string) => lines.push(JSON.parse(l)) });
    const broken: Storage = {
      ...storage,
      delete: async () => {
        throw new StorageError("local delete EACCES");
      },
    };
    const gc = startStorageGc({ db: w.t.db, storage: broken, logger, listen: false });
    await gc.run();
    await w.t.db
      .update(schema.storageDeletion)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(schema.storageDeletion.storageKey, key));
    await gc.run();
    await gc.stop();
    const loud = lines.filter((l) => l.msg.startsWith("could not delete screenshot file after 20"));
    expect(loud).toHaveLength(1);
    expect(loud[0]?.level).toBe(50);
    expect(loud[0]?.msg).toContain("local delete EACCES");
    expect(JSON.stringify(lines)).not.toContain(key);
    await w.t.db.delete(schema.storageDeletion).where(eq(schema.storageDeletion.storageKey, key));
  });

  it("keeps backing off past 38 attempts, capped at 6 hours (review R7)", async () => {
    const { commentId, key } = await withShot();
    await w.t.db.delete(schema.comment).where(eq(schema.comment.id, commentId));
    await w.t.db
      .update(schema.storageDeletion)
      .set({ attempts: 39 })
      .where(eq(schema.storageDeletion.storageKey, key));
    const broken: Storage = {
      ...storage,
      delete: async () => {
        throw new StorageError("local delete EACCES");
      },
    };
    const gc = startStorageGc({ db: w.t.db, storage: broken, logger: silent, listen: false });
    const result = await gc.run();
    await gc.stop();
    expect(result.failed).toBeGreaterThanOrEqual(1);
    const [row] = await w.t.db
      .select()
      .from(schema.storageDeletion)
      .where(eq(schema.storageDeletion.storageKey, key));
    expect(row?.attempts).toBe(40);
    const wait = (row?.nextAttemptAt.getTime() ?? 0) - Date.now();
    expect(wait).toBeGreaterThan(6 * 3_600_000 - 60_000);
    expect(wait).toBeLessThanOrEqual(6 * 3_600_000 + 5_000);
    await w.t.db.delete(schema.storageDeletion).where(eq(schema.storageDeletion.storageKey, key));
  });

  it("an upload claimed while the sweep waits on its lock is not swept (review R6)", {
    timeout: 15_000,
  }, async () => {
    const uploadId = await uploadImage(w, w.users.rep, w.P1, PNG);
    const key = await keyOf(uploadId);
    const commentId = await postComment(w, w.users.rep, w.P1, {
      body: "claims late",
      url: `${SHOP}/gc-race`,
    });
    await w.t.db.$client`
      update attachment set expires_at = now() + interval '1 second' where id = ${uploadId}`;
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    // The claim of comment create: the row locked while still unexpired, committed after its
    // hour (here: second) has run out.
    const claiming = w.t.db.$client.begin(async (sql) => {
      const claimed = await sql`
        update attachment set comment_id = ${commentId}, expires_at = null
        where id = ${uploadId} and comment_id is null and expires_at > now() returning id`;
      expect(claimed).toHaveLength(1);
      await held;
    });
    await waitFor(async () => {
      const rows = await w.t.db.$client`
        select 1 from pg_stat_activity where state = 'idle in transaction' and datname = current_database()`;
      return rows.length > 0;
    });
    await new Promise((r) => setTimeout(r, 1200));
    const gc = startStorageGc({ db: w.t.db, storage, logger: silent, listen: false });
    const sweeping = gc.run();
    // The sweep is waiting on the claim's row lock.
    await waitFor(async () => {
      const rows = await w.t.db.$client`
        select 1 from pg_stat_activity
        where wait_event_type = 'Lock' and datname = current_database()`;
      return rows.length > 0;
    });
    release();
    await claiming;
    await sweeping;
    await gc.stop();
    expect(await keyOf(uploadId)).toBe(key);
    expect(await tombstones()).not.toContain(key);
    expect(existsSync(join(storage.root, key))).toBe(true);
  });

  it("two workers never delete the same key twice (SKIP LOCKED + lease)", async () => {
    const keys: string[] = [];
    for (let i = 0; i < 12; i++) {
      const { commentId, key } = await withShot();
      await w.t.db.delete(schema.comment).where(eq(schema.comment.id, commentId));
      keys.push(key);
    }
    const seen: string[] = [];
    const counting: Storage = {
      ...storage,
      delete: async (k) => {
        seen.push(k);
        await new Promise((r) => setTimeout(r, 5));
        return storage.delete(k);
      },
    };
    const a = startStorageGc({ db: w.t.db, storage: counting, logger: silent, listen: false });
    const b = startStorageGc({ db: w.t.db, storage: counting, logger: silent, listen: false });
    await Promise.all([a.run(), b.run()]);
    await Promise.all([a.stop(), b.stop()]);
    for (const k of keys)
      expect(
        seen.filter((s) => s === k),
        k,
      ).toHaveLength(1);
    const left = await tombstones();
    for (const k of keys) expect(left).not.toContain(k);
  });

  it("with STORAGE_DRIVER=off, expired rows are swept but tombstones wait", async () => {
    const { commentId, key } = await withShot();
    await w.t.db.delete(schema.comment).where(eq(schema.comment.id, commentId));
    const { createOffStorage } = await import("./off");
    const gc = startStorageGc({
      db: w.t.db,
      storage: createOffStorage(),
      logger: silent,
      listen: false,
    });
    const result = await gc.run();
    await gc.stop();
    expect(result.deleted).toBe(0);
    expect(await tombstones()).toContain(key);
    const real = startStorageGc({ db: w.t.db, storage, logger: silent, listen: false });
    await real.run();
    await real.stop();
    expect(await tombstones()).not.toContain(key);
  });
});
