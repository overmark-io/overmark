// biome-ignore-all format: the matrix is laid out as aligned columns
import { describe, expect, it } from "vitest";
import { can, canGrant } from "./can";
import { ACTIONS, type Action } from "./matrix";
import { ROLE_RANK, rank } from "./roles";
import type { Actor, Decision, EffectiveRole, Resource } from "./types";

// The permission matrix, written out by hand from design §5.3/§5.4 (not derived from
// PERMISSIONS). One row per action and resource; one column per actor, in ACTOR_ORDER.
//
// Codes: U = 401 unauthenticated, F = 403 forbidden, R = 403 read_only, N = 404 not_found;
//        o = allowed via organization, p = via project, i = via instance (the instance admin),
//        k = via api_key, g = via guest.

const O1 = "org-1";
const O2 = "org-2";
const P1 = "proj-1";
const P2 = "proj-2";

const ACTORS = {
  anon: { type: "anonymous" },
  none: user("u-none"),
  r1: user("u-r1", {}, { [P1]: "reporter" }),
  m1: user("u-m1", {}, { [P1]: "moderator" }),
  a1: user("u-a1", {}, { [P1]: "admin" }),
  r2: user("u-r2", {}, { [P2]: "reporter" }),
  m2: user("u-m2", {}, { [P2]: "moderator" }),
  a2: user("u-a2", {}, { [P2]: "admin" }),
  oA: user("u-oA", { [O1]: "admin" }),
  oO: user("u-oO", { [O1]: "owner" }),
  xO: user("u-xO", { [O2]: "owner" }),
  iA: { ...user("u-iA"), isInstanceAdmin: true },
  iO: { ...user("u-iO", { [O1]: "admin" }), isInstanceAdmin: true },
  kRW: key("k-rw", O1, null, false),
  kRO: key("k-ro", O1, null, true),
  kP2: key("k-p2", O1, [P2], false),
  kX: key("k-x", O2, null, false),
  g1: { type: "guest", guestId: "g-1", projectId: P1, organizationId: O1, userId: null },
  g2: { type: "guest", guestId: "g-2", projectId: P2, organizationId: O1, userId: null },
} satisfies Record<string, Actor>;

type ActorName = keyof typeof ACTORS;
const ACTOR_ORDER: ActorName[] = [
  "anon", "none", "r1", "m1", "a1", "r2", "m2", "a2", "oA", "oO",
  "xO", "iA", "iO", "kRW", "kRO", "kP2", "kX", "g1", "g2",
];

type ResourceName =
  | "instAdmin"
  | "instAnyone"
  | "org1"
  | "p1All"
  | "p1Own"
  | "commentOwn"
  | "commentOther";

function resourceFor(name: ResourceName, actor: Actor): Resource {
  const project = { organizationId: O1, projectId: P1 };
  switch (name) {
    case "instAdmin":
      return { type: "instance", orgCreation: "instance_admin" };
    case "instAnyone":
      return { type: "instance", orgCreation: "anyone" };
    case "org1":
      return { type: "organization", organizationId: O1 };
    case "p1All":
      return { type: "project", ...project, reporterVisibility: "all" };
    case "p1Own":
      return { type: "project", ...project, reporterVisibility: "own" };
    case "commentOwn":
      return {
        type: "comment",
        ...project,
        reporterVisibility: "own",
        authorUserId: actor.type === "user" ? actor.userId : null,
        authorGuestId: actor.type === "guest" ? actor.guestId : null,
      };
    case "commentOther":
      return {
        type: "comment",
        ...project,
        reporterVisibility: "own",
        authorUserId: "someone-else",
        authorGuestId: "another-guest",
      };
  }
}

// Rows that repeat across actions, still literal strings.
//                     anon none r1 m1 a1 r2 m2 a2 oA oO xO iA iO kRW kRO kP2 kX g1 g2
const INSTANCE_ONLY = "U    F    F  F  F  F  F  F  F  F  F  i  i  F   F   F   F  F  F";
const ORG_ADMIN     = "U    N    N  N  N  N  N  N  o  o  N  i  o  F   F   F   F  F  F";
const ORG_OWNER     = "U    N    N  N  N  N  N  N  F  o  N  i  i  F   F   F   F  F  F";
const P_READ        = "U    N    p  p  p  N  N  N  o  o  N  i  o  k   k   N   N  g  N";
const P_WRITE       = "U    N    p  p  p  N  N  N  o  o  N  i  o  k   R   N   N  g  N";
const P_ADMIN       = "U    N    F  F  p  N  N  N  o  o  N  i  o  F   F   F   F  F  F";

const EXPECTED = {
  "instance.settings.read": { instAdmin: INSTANCE_ONLY },
  "instance.settings.update": { instAdmin: INSTANCE_ONLY, instAnyone: INSTANCE_ONLY },
  "instance.transfer": { instAdmin: INSTANCE_ONLY, instAnyone: INSTANCE_ONLY },
  "instance.org.list": { instAdmin: INSTANCE_ONLY },
  "instance.audit.read": { instAdmin: INSTANCE_ONLY },
  "org.create": {
    instAdmin: INSTANCE_ONLY,
    //           anon none r1 m1 a1 r2 m2 a2 oA oO xO iA iO kRW kRO kP2 kX g1 g2
    // Anyone may create one, so the instance admin passes as any user, not via "instance".
    instAnyone: "U    o    o  o  o  o  o  o  o  o  o  o  o  F   F   F   F  F  F",
  },
  "org.read": { org1: ORG_ADMIN },
  "org.update": { org1: ORG_ADMIN },
  "org.delete": { org1: ORG_OWNER },
  "org.transfer": { org1: ORG_OWNER },
  "org.billing": { org1: ORG_OWNER },
  "org.branding": { org1: ORG_ADMIN },
  "org.member.read": { org1: ORG_ADMIN },
  "org.member.manage": { org1: ORG_ADMIN },
  "org.apikey.manage": { org1: ORG_ADMIN },
  "org.audit.read": { org1: ORG_ADMIN },
  "project.create": { org1: ORG_ADMIN },
  "project.read": { p1All: P_READ, p1Own: P_READ },
  "project.people.read": { p1All: P_READ, p1Own: P_READ },
  "project.settings": { p1All: P_ADMIN },
  "project.share": { p1All: P_ADMIN },
  "project.delete": {
    //      anon none r1 m1 a1 r2 m2 a2 oA oO xO iA iO kRW kRO kP2 kX g1 g2
    p1All: "U    N    F  F  F  N  N  N  o  o  N  i  o  F   F   F   F  F  F",
  },
  "project.webhooks": { p1All: P_ADMIN },
  "project.integrations": { p1All: P_ADMIN },
  "comment.create": { p1All: P_WRITE, p1Own: P_WRITE },
  "comment.follow": {
    //      anon none r1 m1 a1 r2 m2 a2 oA oO xO iA iO kRW kRO kP2 kX g1 g2
    p1All: "U    N    p  p  p  N  N  N  o  o  N  i  o  F   F   F   F  g  N",
  },
  "comment.read": { p1All: P_READ, p1Own: P_READ },
  "comment.read.all": {
    p1All: P_READ,
    //      anon none r1 m1 a1 r2 m2 a2 oA oO xO iA iO kRW kRO kP2 kX g1 g2
    p1Own: "U    N    F  p  p  N  N  N  o  o  N  i  o  k   k   N   N  F  N",
  },
  "comment.manage.own": {
    //           anon none r1 m1 a1 r2 m2 a2 oA oO xO iA iO kRW kRO kP2 kX g1 g2
    commentOwn: "U    N    p  p  p  N  N  N  o  o  N  i  o  F   F   F   F  g  N",
    commentOther: "U  N    F  F  F  N  N  N  F  F  N  i  i  F   F   F   F  F  N",
  },
  "comment.moderate": {
    //      anon none r1 m1 a1 r2 m2 a2 oA oO xO iA iO kRW kRO kP2 kX g1 g2
    p1All: "U    N    F  p  p  N  N  N  o  o  N  i  o  k   R   N   N  F  F",
  },
  "attachment.create": { p1All: P_WRITE },
} satisfies Record<Action, Partial<Record<ResourceName, string>>>;

const VIA = { o: "organization", p: "project", i: "instance", k: "api_key", g: "guest" } as const;
const REASON = { U: "unauthenticated", F: "forbidden", R: "read_only", N: "not_found" } as const;

function expectedDecision(code: string): Partial<Decision> {
  if (code in VIA) return { allowed: true, via: VIA[code as keyof typeof VIA] };
  if (code in REASON) return { allowed: false, reason: REASON[code as keyof typeof REASON] };
  throw new Error(`unknown code ${code}`);
}

const cells = Object.entries(EXPECTED).flatMap(([action, rows]) =>
  Object.entries(rows as Record<string, string>).flatMap(([resource, row]) => {
    const codes = row.trim().split(/\s+/);
    if (codes.length !== ACTOR_ORDER.length) {
      throw new Error(`${action}/${resource}: ${codes.length} cells, expected ${ACTOR_ORDER.length}`);
    }
    return ACTOR_ORDER.map((actor, i) => ({
      action: action as Action,
      resource: resource as ResourceName,
      actor,
      code: codes[i] as string,
    }));
  }),
);

describe("can()", () => {
  it("has expectations for every action", () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...ACTIONS].sort());
  });

  it.each(cells)("$action on $resource as $actor → $code", ({ action, resource, actor, code }) => {
    const a = ACTORS[actor] as Actor;
    const decision = can(a, action, resourceFor(resource, a));
    expect(decision).toMatchObject(expectedDecision(code));
  });

  it("reports the role that passed", () => {
    const p1 = resourceFor("p1All", ACTORS.anon);
    expect(can(ACTORS.m1, "project.read", p1)).toEqual({
      allowed: true,
      via: "project",
      role: "moderator",
    });
    expect(can(ACTORS.oO, "project.read", p1)).toEqual({
      allowed: true,
      via: "organization",
      role: "org_owner",
    });
    expect(can(ACTORS.iA, "project.settings", p1)).toEqual({
      allowed: true,
      via: "instance",
      role: "instance_admin",
    });
    expect(can(ACTORS.kRW, "project.read", p1)).toEqual({
      allowed: true,
      via: "api_key",
      role: null,
    });
    expect(can(ACTORS.g1, "project.read", p1)).toEqual({
      allowed: true,
      via: "guest",
      role: "reporter",
    });
  });

  it("uses the higher of the organization and the project role", () => {
    const both = user("u-both", { [O1]: "admin" }, { [P1]: "reporter" });
    expect(can(both, "project.settings", resourceFor("p1All", both))).toEqual({
      allowed: true,
      via: "organization",
      role: "org_admin",
    });
  });

  it("refuses a guest whose organization does not match the resource", () => {
    const g: Actor = { ...ACTORS.g1, organizationId: O2 };
    expect(can(g, "project.read", resourceFor("p1All", g))).toMatchObject({
      reason: "not_found",
    });
  });

  it("throws when an action is asked about the wrong kind of resource", () => {
    expect(() => can(ACTORS.oO, "org.read", resourceFor("p1All", ACTORS.oO))).toThrow();
    expect(() => can(ACTORS.oO, "comment.manage.own", resourceFor("p1All", ACTORS.oO))).toThrow();
  });
});

describe("canGrant()", () => {
  const ROLES = Object.keys(ROLE_RANK) as EffectiveRole[];
  const allowedAs = (role: EffectiveRole, via: Extract<Decision, { allowed: true }>["via"] = "project") =>
    ({ allowed: true, via, role }) as const;

  // Literal: for each holder, the roles they may hand out.
  const GRANTABLE: Record<EffectiveRole, EffectiveRole[]> = {
    instance_admin: ["org_admin", "project_admin", "moderator", "reporter"],
    org_owner: ["org_admin", "project_admin", "moderator", "reporter"],
    org_admin: ["org_admin", "project_admin", "moderator", "reporter"],
    project_admin: ["project_admin", "moderator", "reporter"],
    moderator: ["moderator", "reporter"],
    reporter: ["reporter"],
  };

  for (const holder of ROLES) {
    for (const target of ROLES) {
      const expected = GRANTABLE[holder].includes(target);
      it(`${holder} ${expected ? "can" : "cannot"} grant ${target}`, () => {
        expect(canGrant(allowedAs(holder), target)).toBe(expected);
      });
    }
  }

  it("never lets API keys, guests or denied decisions grant anything", () => {
    for (const target of ROLES) {
      expect(canGrant({ allowed: true, via: "api_key", role: null }, target)).toBe(false);
      expect(canGrant({ allowed: true, via: "guest", role: "reporter" }, target)).toBe(false);
      expect(canGrant({ allowed: false, reason: "forbidden" }, target)).toBe(false);
    }
  });

  it("never grants the owner or instance admin role, whoever asks", () => {
    for (const holder of ROLES) {
      expect(canGrant(allowedAs(holder, "instance"), "org_owner")).toBe(false);
      expect(canGrant(allowedAs(holder, "instance"), "instance_admin")).toBe(false);
    }
  });

  it("ranks roles in the design's order", () => {
    expect(ROLES.map(rank)).toEqual([60, 50, 40, 30, 20, 10]);
  });
});

function user(
  userId: string,
  orgRoles: Record<string, "owner" | "admin"> = {},
  projectRoles: Record<string, "admin" | "moderator" | "reporter"> = {},
): Actor & { type: "user" } {
  return { type: "user", userId, isInstanceAdmin: false, orgRoles, projectRoles };
}

function key(
  keyId: string,
  organizationId: string,
  projectIds: string[] | null,
  readOnly: boolean,
): Actor {
  return { type: "api_key", keyId, organizationId, projectIds, readOnly };
}
