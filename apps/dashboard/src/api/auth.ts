import { request } from "./client";

// The Better Auth endpoints the dashboard uses (dashboard design §2.3), as plain `fetch`
// wrappers over the server's allowlist. JSON bodies only (the server answers 415 otherwise).
// 401s here are answers to the form (wrong password), never "signed out", so they stay quiet.

const auth = <T>(path: string, body?: unknown, headers?: Record<string, string>) =>
  request<T>("/api/auth", "POST", path, { body: body ?? {}, headers, quiet401: true });

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
}

export const signUp = (
  input: { name: string; email: string; password: string },
  inviteToken?: string | null,
) =>
  auth<{ user?: AuthUser; token?: string | null }>(
    "/sign-up/email",
    input,
    inviteToken ? { "x-overmark-invite": inviteToken } : undefined,
  );

export const signIn = (input: { email: string; password: string }) =>
  auth<{ user?: AuthUser; twoFactorRedirect?: boolean }>("/sign-in/email", input);

/** No `callbackURL`: the emailed link's page has a fixed "Continue" to `/` (§10.4). */
export const signInMagic = (email: string) =>
  auth<{ status: boolean }>("/sign-in/magic-link", { email });

export const signOut = () => auth<{ success: boolean }>("/sign-out");

export const requestReset = (email: string) =>
  auth<{ status: boolean }>("/request-password-reset", { email, redirectTo: "/reset-password" });

export const resetPassword = (input: { newPassword: string; token: string }) =>
  auth<{ status: boolean }>("/reset-password", input);

export const updateName = (name: string) => auth<{ status: boolean }>("/update-user", { name });

export const changePassword = (input: {
  currentPassword: string;
  newPassword: string;
  revokeOtherSessions: boolean;
}) => auth<{ token: string | null }>("/change-password", input);

export const revokeOtherSessions = () => auth<{ status: boolean }>("/revoke-other-sessions");

export const sendVerification = (email: string) =>
  auth<{ status: boolean }>("/send-verification-email", { email });

export const factor = <T = unknown>(
  action: "enable" | "disable" | "verify-totp" | "verify-backup-code" | "generate-backup-codes",
  body: { password: string } | { code: string },
) => auth<T>(`/two-factor/${action}`, body);
