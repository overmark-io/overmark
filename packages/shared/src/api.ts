import { z } from "zod";
import { isValidDomainPattern, MAX_ALLOWED_DOMAINS } from "./domains";
import { projectSettingsPatchSchema } from "./project-settings";
import { singleLine } from "./text";

// Request bodies of /api/v1 (design §8.2). Every route parses its body with one of these.

const noControl = singleLine;

/** Ids of our rows and Better Auth's: letters, digits, `_` and `-`. */
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const name80 = noControl(80);
const slug = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/);
export const idSchema = z.string().regex(ID_PATTERN, { message: "not a valid id" });
const id = idSchema;

export const allowedDomainsSchema = z
  .array(
    z.string().trim().toLowerCase().refine(isValidDomainPattern, {
      message:
        "must be a host like example.com, *.example.com or localhost:8080, optionally with http:// or https://",
    }),
  )
  .max(MAX_ALLOWED_DOMAINS)
  .transform((list) => [...new Set(list)]);

export const updateInstanceSettingsBody = z
  .object({
    signup: z.enum(["open", "invite"]).optional(),
    orgCreation: z.enum(["anyone", "instance_admin"]).optional(),
  })
  .strict();

export const transferBody = z.object({ userId: id }).strict();

/** `POST /instance/users/lookup` (dashboard design SA6): one account by its exact address. */
export const instanceUserLookupBody = z
  .object({
    email: z
      .email()
      .max(254)
      .transform((e) => e.toLowerCase()),
  })
  .strict();

export const createOrganizationBody = z.object({ name: name80, slug: slug.nullish() }).strict();

export const updateOrganizationBody = z
  .object({ name: name80.optional(), slug: slug.optional() })
  .strict();

export const createApiKeyBody = z
  .object({
    name: noControl(32),
    projectIds: z.array(id).min(1).max(100).nullish(),
    readOnly: z.boolean().optional(),
    expiresInDays: z.number().int().min(1).max(365).nullish(),
  })
  .strict();

export const brandingBody = z
  .object({
    brandName: noControl(60).nullish(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .nullish(),
  })
  .strict();

export const createProjectBody = z
  .object({
    name: name80,
    allowedDomains: allowedDomainsSchema.optional(),
    settings: projectSettingsPatchSchema.optional(),
  })
  .strict();

export const updateProjectBody = createProjectBody.partial().strict();

export const projectRoleSchema = z.enum(["admin", "moderator", "reporter"]);

export const updateProjectMemberBody = z.object({ role: projectRoleSchema }).strict();

const expiresInDays = z.number().int().min(1).max(365).optional();

/** Organization invites only ever carry `admin`; the route narrows `role` by scope. */
export const createInviteBody = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("email"),
      email: z
        .email()
        .max(254)
        .transform((e) => e.toLowerCase()),
      role: projectRoleSchema,
      expiresInDays,
    })
    .strict(),
  z
    .object({
      type: z.literal("link"),
      role: projectRoleSchema,
      expiresInDays,
      maxUses: z.number().int().min(1).max(100_000).nullish(),
    })
    .strict(),
]);

export type CreateInviteBody = z.infer<typeof createInviteBody>;

const inviteToken = z.string().min(10).max(200);

export const inviteLookupBody = z.object({ token: inviteToken }).strict();
export const inviteAcceptBody = z.object({ token: inviteToken, name: name80.optional() }).strict();
export const inviteGuestBody = z.object({ token: inviteToken, name: name80 }).strict();

/** `GET /projects/:id/members`: the guests part is paged, newest `lastSeenAt` first (review M4). */
export const projectMembersQuery = z
  .object({
    guestCursor: z.string().max(200).optional(),
    guestLimit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();

export const auditQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
