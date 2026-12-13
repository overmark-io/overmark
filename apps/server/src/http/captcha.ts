// The captcha seam (comments design §8.5). Checked once, when a public guest is created on a
// project whose `access.captcha` is on. No provider exists yet: `noCaptcha` refuses every token,
// so such a project accepts no new public guests until one is configured (fails closed).
// `verify` runs before any transaction.

export interface Captcha {
  readonly provider: string | null;
  readonly siteKey: string | null;
  verify(input: {
    token: string | undefined;
    ip: string | null;
    projectId: string;
  }): Promise<boolean>;
}

export const noCaptcha: Captcha = {
  provider: null,
  siteKey: null,
  verify: async () => false,
};
