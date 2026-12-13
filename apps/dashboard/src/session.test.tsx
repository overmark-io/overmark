// @vitest-environment jsdom
import type { MeResponse } from "@overmark/shared/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pendingInvite, setPendingInvite } from "./account/pending-invite";
import { api } from "./api/client";
import { keys } from "./api/keys";
import { readCurrentOrg, writeCurrentOrg } from "./lib/current-org";
import { createQueryClient, initSession, signOut } from "./session";
import { type FakeServer, fakeServer } from "./test/server";

// Dashboard design §2.7, §10.3: a 401 clears the cache and goes to sign-in; another tab's
// sign-out does the same; a different user clears every per-user entry before rendering.

const me = (id: string): MeResponse => ({
  actor: { type: "user", userId: id, isInstanceAdmin: false, orgRoles: {}, projectRoles: {} },
  user: { id, name: id, email: `${id}@x.test`, emailVerified: true, hasPassword: true },
  isInstanceAdmin: false,
  can: { createOrganization: false },
  organizations: [],
  projects: [],
});

class FakeChannel {
  static all: FakeChannel[] = [];
  onmessage: ((e: MessageEvent) => void) | null = null;
  constructor(readonly name: string) {
    FakeChannel.all.push(this);
  }
  postMessage(data: unknown) {
    for (const c of FakeChannel.all)
      if (c !== this && c.name === this.name) c.onmessage?.({ data } as MessageEvent);
  }
  close() {
    FakeChannel.all = FakeChannel.all.filter((c) => c !== this);
  }
}

describe("session", () => {
  let server: FakeServer;
  let cleanup: () => void;
  const signIns: (string | null)[] = [];
  const qc = createQueryClient();

  beforeEach(() => {
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    server = fakeServer();
    signIns.length = 0;
    qc.clear();
    cleanup = initSession({ queryClient: qc, toSignIn: (n) => signIns.push(n) });
  });
  afterEach(() => {
    cleanup();
    server.restore();
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("a 401 anywhere clears the cache and storage, and goes to sign-in with the notice", async () => {
    qc.setQueryData(keys.me, me("u1"));
    qc.setQueryData(keys.projects("u1", "mine"), [{ name: "Secret project" }]);
    writeCurrentOrg("org1");
    setPendingInvite("omi_aaaaaaaaaaaaaaaaaaaaaaaa");
    server.on("GET", "/api/v1/projects", () => ({
      status: 401,
      body: { error: { code: "unauthenticated", message: "" } },
    }));
    await api("GET", "/projects").catch(() => {});
    expect(qc.getQueryData(keys.projects("u1", "mine"))).toBeUndefined();
    expect(qc.getQueryData(keys.me)).toBeNull();
    expect(readCurrentOrg()).toBeNull();
    expect(pendingInvite()).toBeNull();
    expect(signIns).toEqual(["signed-out"]);
  });

  it("sign-out tells the other tabs, which clear and leave too", async () => {
    const otherQc = createQueryClient();
    const otherSignIns: (string | null)[] = [];
    const other = new FakeChannel("overmark-dashboard");
    other.onmessage = (e) => {
      if ((e.data as { type: string }).type === "signed-out") {
        otherQc.clear();
        otherSignIns.push(null);
      }
    };
    otherQc.setQueryData(["u1", "projects", "mine"], ["x"]);
    server.on("POST", "/api/auth/sign-out", () => ({ body: { success: true } }));
    qc.setQueryData(keys.me, me("u1"));
    await signOut();
    expect(server.calls.some((c) => c.path === "/api/auth/sign-out")).toBe(true);
    expect(otherQc.getQueryData(["u1", "projects", "mine"])).toBeUndefined();
    expect(otherSignIns).toHaveLength(1);
    expect(signIns).toEqual([null]);
    other.close();
  });

  it("another tab's sign-out clears this tab", () => {
    qc.setQueryData(keys.me, me("u1"));
    qc.setQueryData(["u1", "org", "o"], { secret: true });
    new FakeChannel("overmark-dashboard").postMessage({ type: "signed-out" });
    expect(qc.getQueryData(["u1", "org", "o"])).toBeUndefined();
    expect(signIns).toEqual([null]);
  });

  it("a different user in /me drops every other entry first", () => {
    qc.setQueryData(keys.me, me("u1"));
    qc.setQueryData(keys.instance, { version: "1" });
    qc.setQueryData(["u1", "projects", "mine"], ["Mine"]);
    qc.setQueryData(keys.me, me("u2"));
    expect(qc.getQueryData(["u1", "projects", "mine"])).toBeUndefined();
    expect(qc.getQueryData(keys.instance)).toEqual({ version: "1" });
    expect(qc.getQueryData<MeResponse>(keys.me)?.user?.id).toBe("u2");
  });

  it("sign-out with stay keeps the pending invite", async () => {
    server.on("POST", "/api/auth/sign-out", () => ({ body: { success: true } }));
    setPendingInvite("omi_bbbbbbbbbbbbbbbbbbbbbbbb");
    await signOut({ stay: true });
    expect(pendingInvite()?.token).toBe("omi_bbbbbbbbbbbbbbbbbbbbbbbb");
    expect(signIns).toEqual([]);
  });
});
