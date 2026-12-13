import { ApiError } from "@overmark/shared";

// Review N5: Better Auth's own request bodies are checked here before it sees them. A NUL byte
// in any string makes Postgres fail (500, and the failed statement in the log); names land in
// our emails and member lists, so they get the same rule as every other name (D9).

export const NAME_MAX = 80;
export const EMAIL_MAX = 254;
const CONTROL = /\p{Cc}/u;

/** Paths whose body may carry the account's display name (sign-up, profile, magic link). */
const NAME_PATHS = new Set(["/sign-up/email", "/update-user", "/sign-in/magic-link"]);
/** Paths where a name is required. */
const NAME_REQUIRED = new Set(["/sign-up/email"]);
/** Paths that could set the profile image; there is no image upload, so it is refused. */
const IMAGE_PATHS = new Set(["/sign-up/email", "/update-user"]);

function containsNul(value: unknown, depth = 0): boolean {
  if (depth > 8) return true;
  if (typeof value === "string") return value.includes("\u0000");
  if (Array.isArray(value)) return value.some((v) => containsNul(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.entries(value).some(
      ([k, v]) => k.includes("\u0000") || containsNul(v, depth + 1),
    );
  }
  return false;
}

const invalid = (message: string, field?: string) =>
  new ApiError("validation", message, field ? { field } : undefined);

/**
 * Validates a JSON body for the Better Auth endpoint at `subPath` (after /api/auth). Throws a
 * 400 `validation` ApiError when it is refused; returns nothing when it may pass unchanged.
 */
export function checkAuthBody(subPath: string, body: unknown): void {
  if (containsNul(body)) throw invalid("Text in the request must not contain NUL bytes.");
  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  const fields = body as Record<string, unknown>;
  // RFC 5321 limits a path to 256 octets including the angle brackets: 254 for the address.
  if (typeof fields.email === "string" && fields.email.length > EMAIL_MAX) {
    throw invalid(`The email address must be at most ${EMAIL_MAX} characters.`, "email");
  }
  if (IMAGE_PATHS.has(subPath) && "image" in fields) {
    throw invalid("A profile image cannot be set here.", "image");
  }
  if (NAME_PATHS.has(subPath) && (fields.name !== undefined || NAME_REQUIRED.has(subPath))) {
    const name = fields.name;
    if (typeof name !== "string") throw invalid("The name must be text.", "name");
    const trimmed = name.trim();
    if (trimmed.length < 1 || trimmed.length > NAME_MAX) {
      throw invalid(`The name must be 1 to ${NAME_MAX} characters.`, "name");
    }
    if (CONTROL.test(name)) throw invalid("The name must not contain control characters.", "name");
  }
}

/**
 * Reads a request's JSON body once, validates it and returns the text to hand on (or null for
 * a request without a body). Review V2: every body under /api/auth must be JSON (the dashboard
 * sends nothing else). Better Auth also takes form-encoded sign-up and sign-in bodies, which
 * would skip the rules above, so a non-empty body of any other content type (or none) is
 * refused with 415. An empty body passes whatever its type (a body-less `fetch` POST may still
 * carry one). The emailed-link confirmations post a form, but to our own handler
 * (`http/email-links.ts`), which is registered before this one and never gets here.
 */
export async function readAuthBody(subPath: string, request: Request): Promise<string | null> {
  if (!request.body || request.method === "GET" || request.method === "HEAD") return null;
  const text = await request.text();
  if (text.length === 0) return null;
  if (!JSON_TYPE.test(request.headers.get("content-type") ?? "")) throw notJson();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalid("The body is not valid JSON.");
  }
  checkAuthBody(subPath, parsed);
  return text;
}

const JSON_TYPE = /^application\/json\s*(;|$)/i;

const notJson = () =>
  new ApiError("unsupported_media_type", "Request bodies must be JSON (application/json).");
