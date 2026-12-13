import { createAccessControl } from "better-auth/plugins/access";
import { adminAc, defaultStatements, ownerAc } from "better-auth/plugins/organization/access";

// Better Auth's organization roles. They only matter to the API-key plugin, which insists that
// the key's creator is a member allowed `apiKey: ["create"]`. Access decisions are made by our
// own `can()`, never by these roles (design §1).
const apiKeyActions = ["create", "read", "update", "delete"] as const;

export const ac = createAccessControl({ ...defaultStatements, apiKey: apiKeyActions });

export const roles = {
  owner: ac.newRole({ ...ownerAc.statements, apiKey: [...apiKeyActions] }),
  admin: ac.newRole({ ...adminAc.statements, apiKey: [...apiKeyActions] }),
};
