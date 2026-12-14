import { type Db, newId, schema } from "@overmark/db";
import { ApiError, parseProjectSettings } from "@overmark/shared";
import { eq } from "drizzle-orm";
import type { Config } from "../config";
import { assertWritable } from "../plans";
import { generateToken, hashToken } from "../tokens";
import type { CreatedGuest } from "./invites";

// Public guests (comments design §2.4, §8.2): a visitor on a project where anyone may comment
// gives a name and gets a guest token, without an invite. No audit row (one per anonymous
// visitor would bury the log). The route has already checked the Origin, the rate limits and the
// captcha; this re-reads the setting under the project row lock, so a switch to invited-only
// that commits first wins.

const { project, projectGuest } = schema;

export async function createPublicGuest(
  db: Db,
  projectId: string,
  name: string,
  billing: Config["billing"],
): Promise<CreatedGuest> {
  const token = generateToken("omg_");
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        id: project.id,
        organizationId: project.organizationId,
        settings: project.settings,
      })
      .from(project)
      .where(eq(project.id, projectId))
      .for("share");
    if (!row) throw new ApiError("not_found", "No such project.");
    if (parseProjectSettings(row.settings).access.whoCanComment !== "anyone") {
      throw new ApiError("forbidden", "This project accepts comments from invited people only.");
    }
    if (billing) await assertWritable(tx, row.organizationId, "project.share", billing);
    const id = newId();
    await tx.insert(projectGuest).values({
      id,
      projectId: row.id,
      inviteId: null,
      name,
      tokenHash: hashToken(token),
      selfRegistered: true,
    });
    return { guest: { id, name, projectId: row.id }, token };
  });
}
