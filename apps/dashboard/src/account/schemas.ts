import "../lib/zod-jitless";
import { z } from "zod";

// Account form schemas (dashboard design §2.5): small and local, with the limits Better Auth and
// the server apply (email ≤ 254, password 10–128, name a single line of 1–80). Messages say how
// to fix it (§9.10). Only lazily loaded account and profile chunks import this module.

const CONTROL = /\p{Cc}/u;

export const email = z
  .string()
  .trim()
  .min(1, "Enter your email address.")
  .max(254, "Use at most 254 characters.")
  .pipe(z.email("Enter an email address like name@example.com"))
  .transform((v) => v.toLowerCase());

export const password = z
  .string()
  .min(10, "Use 10 to 128 characters.")
  .max(128, "Use 10 to 128 characters.");

export const name = z
  .string()
  .trim()
  .min(1, "Enter your name.")
  .max(80, "Use at most 80 characters.")
  .refine((v) => !CONTROL.test(v), "Use one line of text.");

export const signInSchema = z.object({
  email,
  password: z.string().min(1, "Enter your password."),
});

export const emailOnlySchema = z.object({ email });

export const signUpSchema = z.object({ name, email, password });

export const resetSchema = z
  .object({ password, repeat: z.string() })
  .refine((v) => v.password === v.repeat, {
    path: ["repeat"],
    message: "The passwords don’t match.",
  });

export const nameSchema = z.object({ name });

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Enter your current password."),
  newPassword: password,
  revokeOtherSessions: z.boolean(),
});

export const inviteNameSchema = z.object({ name });
