import { type DbOrTx, schema } from "@overmark/db";
import { COMMENT_LIMITS } from "@overmark/shared";
import { eq } from "drizzle-orm";
import type { Caller } from "../audit";
import type { Principal } from "./visibility";

// The principal a write is attributed to, with the name snapshot stored beside it (comments
// design §2): the user's name, the guest's name or the API key's name at the time of writing.

const { apikey, projectGuest, user } = schema;

export interface Attribution extends Principal {
  name: string;
}

/** A person: someone who can follow, be mentioned and have read state (never an API key). */
export type PersonRef = Principal & { type: "user" | "guest" };

/** The principal of a writing caller; the system caller never writes comments. */
export function principalOfCaller(by: Caller): Principal {
  if (by.type === "system" || by.id === null) {
    throw new Error("comments are written by a user, guest or API key");
  }
  return { type: by.type, id: by.id };
}

/** The person of a caller, or null for an API key or the system. */
export function personOfCaller(by: Caller): PersonRef | null {
  if ((by.type === "user" || by.type === "guest") && by.id !== null) {
    return { type: by.type, id: by.id };
  }
  return null;
}

function snapshot(name: string | null | undefined, fallback: string): string {
  const trimmed = (name ?? "").trim().slice(0, COMMENT_LIMITS.authorName);
  return trimmed.length > 0 ? trimmed : fallback;
}

/** Reads the caller's current name through `tx`. */
export async function attribution(tx: DbOrTx, by: Caller): Promise<Attribution> {
  if (by.type === "system" || by.id === null) {
    throw new Error("attribution: comments are written by a user, guest or API key");
  }
  switch (by.type) {
    case "user": {
      const [row] = await tx.select({ name: user.name }).from(user).where(eq(user.id, by.id));
      return { type: "user", id: by.id, name: snapshot(row?.name, "Unknown user") };
    }
    case "guest": {
      const [row] = await tx
        .select({ name: projectGuest.name })
        .from(projectGuest)
        .where(eq(projectGuest.id, by.id));
      return { type: "guest", id: by.id, name: snapshot(row?.name, "Guest") };
    }
    case "api_key": {
      const [row] = await tx
        .select({ name: apikey.name, start: apikey.start })
        .from(apikey)
        .where(eq(apikey.id, by.id));
      return { type: "api_key", id: by.id, name: snapshot(row?.name ?? row?.start, "API key") };
    }
  }
}
