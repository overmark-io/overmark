import { describe, expect, it } from "vitest";
import { countLines } from "./counts";

// Dashboard design §5.3 "Remove" and §5.5 transfer: one line per non-zero count, in order,
// with links where the remover follows up.

describe("countLines", () => {
  it("nothing to say for an all-zero result", () => {
    expect(
      countLines({
        projectRolesRemoved: 0,
        invitesRevoked: 0,
        apiKeysCreated: 0,
        threadsUnassigned: 0,
        joinedThroughInvites: 0,
        guestsCreated: 0,
      }),
    ).toEqual([]);
  });

  it("every count, singular and plural", () => {
    expect(
      countLines({
        projectRolesRemoved: 2,
        invitesRevoked: 1,
        threadsUnassigned: 3,
        joinedThroughInvites: 1,
        guestsCreated: 4,
        apiKeysCreated: 1,
      }),
    ).toEqual([
      { text: "2 project roles removed" },
      { text: "1 of their invites revoked" },
      { text: "3 threads unassigned" },
      { text: "1 person joined through their invites and keeps their access", link: "members" },
      { text: "4 guests joined through their invites" },
      { text: "1 API key they created still works", link: "api-keys" },
    ]);
    expect(
      countLines({ projectRolesRemoved: 1, joinedThroughInvites: 2, apiKeysCreated: 3 }),
    ).toEqual([
      { text: "1 project role removed" },
      { text: "2 people joined through their invites and keep their access", link: "members" },
      { text: "3 API keys they created still work", link: "api-keys" },
    ]);
  });
});
