import type { Auth } from "./auth";
import { grantScope } from "./signup-gate";

export interface MintedSession {
  userId: string;
  /** `Set-Cookie` header value for the session cookie. */
  setCookie: string;
  /** Signed session token for `Authorization: Bearer`. */
  bearer: string;
}

/**
 * Signs in (and creates, verified, if missing) the account for `email` without sending anything.
 * Only for invite acceptance by a brand-new person whose invite reached them solely by our email:
 * the token proves the mailbox (design §2.3, §6.4). Never call it for an existing account.
 */
export async function mintSession(auth: Auth, email: string, name: string): Promise<MintedSession> {
  return grantScope.run({ grant: true }, async () => {
    await auth.api.signInMagicLink({ body: { email, name }, headers: new Headers() });
    const token = grantScope.getStore()?.token;
    if (!token) throw new Error("mintSession: the magic-link callback did not run");
    const response = await auth.api.magicLinkVerify({
      query: { token },
      headers: new Headers(),
      asResponse: true,
    });
    const setCookie = response.headers.get("set-cookie");
    const bearer = response.headers.get("set-auth-token");
    if (!response.ok || !setCookie || !bearer) {
      throw new Error(`mintSession: magic-link verification failed (${response.status})`);
    }
    const body = (await response.json()) as { user: { id: string } };
    return { userId: body.user.id, setCookie, bearer };
  });
}
