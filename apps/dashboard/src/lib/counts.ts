import type {
  InstanceTransferResult,
  OrgMemberRemoval,
  ProjectMemberRemoval,
} from "@overmark/shared/types";

// What a removal or transfer took back, as the lines of its result dialog (dashboard design
// §5.3, §5.5): one per non-zero count, in this order. `link` names where to follow up.

export interface CountLine {
  text: string;
  link?: "members" | "api-keys";
}

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

type Counts = Partial<OrgMemberRemoval & ProjectMemberRemoval & InstanceTransferResult>;

export function countLines(c: Counts): CountLine[] {
  const out: CountLine[] = [];
  if (c.projectRolesRemoved) {
    out.push({ text: n(c.projectRolesRemoved, "project role removed", "project roles removed") });
  }
  if (c.invitesRevoked) {
    out.push({ text: `${n(c.invitesRevoked, "of their invites", "of their invites")} revoked` });
  }
  if (c.threadsUnassigned) {
    out.push({ text: n(c.threadsUnassigned, "thread unassigned", "threads unassigned") });
  }
  if (c.joinedThroughInvites) {
    out.push({
      text: `${n(c.joinedThroughInvites, "person", "people")} joined through their invites and keep${c.joinedThroughInvites === 1 ? "s" : ""} their access`,
      link: "members",
    });
  }
  if (c.guestsCreated) {
    out.push({ text: `${n(c.guestsCreated, "guest", "guests")} joined through their invites` });
  }
  if (c.apiKeysCreated) {
    out.push({
      text: `${n(c.apiKeysCreated, "API key", "API keys")} they created still work${c.apiKeysCreated === 1 ? "s" : ""}`,
      link: "api-keys",
    });
  }
  return out;
}
