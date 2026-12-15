import { join } from "node:path";
import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { parseEnv } from "./config";
import { billingEnv, cloudEnv } from "./test/cloud";

const valid = {
  DATABASE_URL: "postgres://overmark:overmark@localhost:5432/overmark",
  AUTH_SECRET: "x".repeat(32),
  PUBLIC_URL: "https://feedback.example.com/",
};

function errorsFor(env: Record<string, string | undefined>) {
  const result = parseEnv(env);
  if (result.ok) throw new Error("expected validation to fail");
  return result.errors;
}

describe("parseEnv", () => {
  it("accepts a minimal valid environment and applies defaults", () => {
    const result = parseEnv(valid);
    expect(result).toEqual({
      ok: true,
      config: {
        databaseUrl: valid.DATABASE_URL,
        authSecret: valid.AUTH_SECRET,
        publicUrl: "https://feedback.example.com",
        port: 3000,
        nodeEnv: "production",
        logLevel: "info",
        version: pkg.version,
        instanceAdminEmail: null,
        termsUpdated: null,
        trustedProxyHops: 1,
        cloud: false,
        billing: false,
        smtp: null,
        notifyDigestSeconds: 300,
        rateLimitScale: 1,
        mailCaptureDir: null,
        storage: { driver: "local", dir: join(process.cwd(), ".data", "storage") },
        webhooks: { production: true, allowedHosts: { names: [], cidrs: [] } },
      },
    });
  });

  it("reads WEBHOOK_ALLOWED_HOSTS as host names and CIDRs; a bad entry names the variable", () => {
    const at = (v: string) => parseEnv({ ...valid, WEBHOOK_ALLOWED_HOSTS: v });
    const r = at(" n8n, 10.0.5.0/24 ,Hooks.Internal.,127.0.0.1/32,");
    expect(r.ok && r.config.webhooks).toEqual({
      production: true,
      allowedHosts: { names: ["n8n", "hooks.internal"], cidrs: ["10.0.5.0/24", "127.0.0.1/32"] },
    });
    for (const bad of ["10.0.5.0/33", "n8n/24", "http://n8n", "a b"]) {
      const out = at(bad);
      expect(out.ok, bad).toBe(false);
      if (!out.ok) expect(out.errors.join()).toMatch(/^WEBHOOK_ALLOWED_HOSTS /);
    }
    const dev = parseEnv({ ...valid, NODE_ENV: "development" });
    expect(dev.ok && dev.config.webhooks.production).toBe(false);
  });

  it("reads NOTIFY_DIGEST_SECONDS between 0 and 3600", () => {
    const at = (v: string) => {
      const r = parseEnv({ ...valid, NOTIFY_DIGEST_SECONDS: v });
      return r.ok ? r.config.notifyDigestSeconds : null;
    };
    expect(at("0")).toBe(0);
    expect(at("3600")).toBe(3600);
    expect(errorsFor({ ...valid, NOTIFY_DIGEST_SECONDS: "3601" })[0]).toMatch(
      /^NOTIFY_DIGEST_SECONDS must be between 0 and 3600: notification emails/,
    );
    expect(errorsFor({ ...valid, NOTIFY_DIGEST_SECONDS: "1.5" })[0]).toMatch(
      /^NOTIFY_DIGEST_SECONDS /,
    );
  });

  it("reports the image version from OVERMARK_BUILD_VERSION", () => {
    const result = parseEnv({ ...valid, OVERMARK_BUILD_VERSION: "1.2.3" });
    expect(result.ok && result.config.version).toBe("1.2.3");
  });

  it("normalises PUBLIC_URL with a path and several trailing slashes", () => {
    const result = parseEnv({ ...valid, PUBLIC_URL: "https://example.com/overmark//" });
    expect(result.ok && result.config.publicUrl).toBe("https://example.com/overmark");
  });

  it("reads optional values", () => {
    const result = parseEnv({
      ...valid,
      PORT: "3100",
      NODE_ENV: "development",
      LOG_LEVEL: "debug",
    });
    expect(result.ok && result.config).toMatchObject({
      port: 3100,
      nodeEnv: "development",
      logLevel: "debug",
    });
  });

  it("names every missing required variable and what breaks without it", () => {
    expect(errorsFor({})).toEqual([
      expect.stringMatching(/^DATABASE_URL is not set .*cannot start without it\.$/),
      expect.stringMatching(/^AUTH_SECRET is not set .*nobody could sign in\.$/),
      expect.stringMatching(/^PUBLIC_URL is not set .*point nowhere\.$/),
    ]);
  });

  it("treats empty strings as missing", () => {
    const errors = errorsFor({ ...valid, AUTH_SECRET: "  " });
    expect(errors).toEqual([expect.stringMatching(/^AUTH_SECRET is not set/)]);
  });

  it("rejects a short AUTH_SECRET", () => {
    expect(errorsFor({ ...valid, AUTH_SECRET: "too-short" })).toEqual([
      expect.stringMatching(/^AUTH_SECRET must be at least 32 characters/),
    ]);
  });

  it("rejects a non-postgres DATABASE_URL", () => {
    expect(errorsFor({ ...valid, DATABASE_URL: "mysql://localhost/db" })).toEqual([
      expect.stringMatching(
        /^DATABASE_URL must be a postgres:\/\/ or postgresql:\/\/ connection URL/,
      ),
    ]);
  });

  it.each([
    ["feedback.example.com", /must be a full URL/],
    ["ftp://example.com", /must start with http:\/\/ or https:\/\//],
    ["https://example.com/?x=1", /must not contain a query string/],
  ])("rejects PUBLIC_URL %s", (value, message) => {
    const errors = errorsFor({ ...valid, PUBLIC_URL: value });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^PUBLIC_URL /);
    expect(errors[0]).toMatch(message);
  });

  it.each(["abc", "0", "70000", "3000.5"])("rejects PORT=%s", (value) => {
    expect(errorsFor({ ...valid, PORT: value })).toEqual([
      expect.stringMatching(/^PORT must be .*between 1 and 65535: .*which port to listen on\.$/),
    ]);
  });

  it("rejects unknown NODE_ENV and LOG_LEVEL values", () => {
    expect(errorsFor({ ...valid, NODE_ENV: "staging", LOG_LEVEL: "loud" })).toEqual([
      expect.stringMatching(/^NODE_ENV must be one of production, development, test/),
      expect.stringMatching(/^LOG_LEVEL must be one of fatal, error/),
    ]);
  });
});

describe("parseEnv: accounts and access variables", () => {
  it("defaults: no pinned admin, one proxy hop, self-hosted, no billing", () => {
    const result = parseEnv(valid);
    expect(result.ok && result.config).toMatchObject({
      instanceAdminEmail: null,
      trustedProxyHops: 1,
      cloud: false,
      billing: false,
    });
  });

  it("reads INSTANCE_ADMIN_EMAIL lower-cased and rejects a non-address", () => {
    const result = parseEnv({ ...valid, INSTANCE_ADMIN_EMAIL: "Admin@Example.COM" });
    expect(result.ok && result.config.instanceAdminEmail).toBe("admin@example.com");
    expect(errorsFor({ ...valid, INSTANCE_ADMIN_EMAIL: "nope" })).toEqual([
      expect.stringMatching(/^INSTANCE_ADMIN_EMAIL must be an email address/),
    ]);
  });

  it("reads TRUSTED_PROXY_HOPS and rejects negatives and fractions", () => {
    const result = parseEnv({ ...valid, TRUSTED_PROXY_HOPS: "0" });
    expect(result.ok && result.config.trustedProxyHops).toBe(0);
    expect(errorsFor({ ...valid, TRUSTED_PROXY_HOPS: "-1" })[0]).toMatch(/^TRUSTED_PROXY_HOPS /);
    expect(errorsFor({ ...valid, TRUSTED_PROXY_HOPS: "1.5" })[0]).toMatch(/^TRUSTED_PROXY_HOPS /);
  });

  it.each([
    ["true", true],
    ["1", true],
    ["false", false],
    ["0", false],
  ])("reads OVERMARK_CLOUD=%s", (value, expected) => {
    const result = parseEnv({
      ...valid,
      ...cloudEnv,
      OVERMARK_CLOUD: value,
      INSTANCE_ADMIN_EMAIL: "a@b.co",
    });
    expect(result.ok && result.config.cloud).toBe(expected);
  });

  it("rejects a flag that is not a boolean", () => {
    expect(errorsFor({ ...valid, OVERMARK_CLOUD: "maybe" })).toEqual([
      expect.stringMatching(/^OVERMARK_CLOUD must be true or false/),
    ]);
  });

  it("OVERMARK_CLOUD without INSTANCE_ADMIN_EMAIL fails naming it", () => {
    expect(errorsFor({ ...valid, ...cloudEnv, INSTANCE_ADMIN_EMAIL: undefined })).toEqual([
      expect.stringMatching(/^INSTANCE_ADMIN_EMAIL is required when OVERMARK_CLOUD=true/),
    ]);
  });

  it("OVERMARK_BILLING without cloud fails", () => {
    expect(errorsFor({ ...valid, OVERMARK_BILLING: "true" })).toEqual([
      expect.stringMatching(/^OVERMARK_BILLING can only be true when OVERMARK_CLOUD=true/),
    ]);
  });

  it("requires SMTP on cloud and all Polar fields only with billing", () => {
    expect(errorsFor({ ...valid, ...cloudEnv, SMTP_HOST: undefined })[0]).toMatch(/^SMTP_HOST /);
    for (const name of Object.keys(billingEnv).filter((k) => k.startsWith("POLAR_"))) {
      expect(errorsFor({ ...valid, ...billingEnv, [name]: undefined })[0]).toContain(name);
      expect(errorsFor({ ...valid, [name]: "sandbox" })[0]).toContain(name);
    }
  });
  it("requires the terms date only with billing, as an ISO date", () => {
    expect(errorsFor({ ...valid, ...billingEnv, OVERMARK_TERMS_UPDATED: undefined })).toEqual([
      'OVERMARK_TERMS_UPDATED is required when OVERMARK_BILLING=true: checkout consent records which terms were shown by their "Last updated" date, written as YYYY-MM-DD.',
    ]);
    expect(errorsFor({ ...valid, ...billingEnv, OVERMARK_TERMS_UPDATED: "15.12.2026" })[0]).toMatch(
      /^OVERMARK_TERMS_UPDATED /,
    );
    const billed = parseEnv({ ...valid, ...billingEnv });
    expect(billed.ok && billed.config.termsUpdated).toBe(billingEnv.OVERMARK_TERMS_UPDATED);
    const selfHosted = parseEnv(valid);
    expect(selfHosted.ok && selfHosted.config.termsUpdated).toBeNull();
    const cloudOnly = parseEnv({ ...valid, ...cloudEnv });
    expect(cloudOnly.ok).toBe(true);
  });
  it("requires a full hex or base64 ledger key even before enabling billing", () => {
    for (const key of [
      undefined,
      "",
      "ab".repeat(31),
      Buffer.alloc(31, 255).toString("base64"),
      "!".repeat(64),
    ])
      expect(errorsFor({ ...valid, ...cloudEnv, OVERMARK_TRIAL_LEDGER_KEY: key })).toEqual([
        expect.stringMatching(/^OVERMARK_TRIAL_LEDGER_KEY /),
      ]);
    const digests = [
      cloudEnv.OVERMARK_TRIAL_LEDGER_KEY,
      Buffer.from(cloudEnv.OVERMARK_TRIAL_LEDGER_KEY, "hex").toString("base64"),
      "cd".repeat(32),
    ].map((key) => {
      const result = parseEnv({ ...valid, ...billingEnv, OVERMARK_TRIAL_LEDGER_KEY: key });
      if (!result.ok || !result.config.billing) throw new Error("missing billing");
      return result.config.billing.trialDigest("email");
    });
    expect(digests[0]).toEqual(digests[1]);
    expect(digests[0]).not.toEqual(digests[2]);
  });

  it("accepts cloud with billing and a named admin", () => {
    const result = parseEnv({
      ...valid,
      ...billingEnv,

      INSTANCE_ADMIN_EMAIL: "staff@overmark.io",
    });
    expect(result.ok && result.config).toMatchObject({
      cloud: true,
      billing: { trialDigest: expect.any(Function) },
    });
  });
});

describe("parseEnv: SMTP", () => {
  const smtp = { SMTP_HOST: "smtp.example.com", SMTP_FROM: "overmark@example.com" };

  it("without SMTP_HOST, config.smtp is null even if other SMTP variables are set", () => {
    const result = parseEnv({ ...valid, SMTP_FROM: "overmark@example.com", SMTP_PORT: "2525" });
    expect(result.ok && result.config.smtp).toBeNull();
  });

  it("SMTP_HOST without SMTP_FROM fails naming SMTP_FROM", () => {
    expect(errorsFor({ ...valid, SMTP_HOST: "smtp.example.com" })).toEqual([
      expect.stringMatching(/^SMTP_FROM is required when SMTP_HOST is set: .*sender address/),
    ]);
  });

  it("defaults to port 587 with STARTTLS and no authentication", () => {
    const result = parseEnv({ ...valid, ...smtp });
    expect(result.ok && result.config.smtp).toEqual({
      host: "smtp.example.com",
      port: 587,
      secure: false,
      user: null,
      password: null,
      from: "overmark@example.com",
    });
  });

  it("port 465 means TLS unless SMTP_SECURE says otherwise", () => {
    const implicit = parseEnv({ ...valid, ...smtp, SMTP_PORT: "465" });
    expect(implicit.ok && implicit.config.smtp?.secure).toBe(true);
    const explicit = parseEnv({ ...valid, ...smtp, SMTP_PORT: "465", SMTP_SECURE: "false" });
    expect(explicit.ok && explicit.config.smtp?.secure).toBe(false);
    const forced = parseEnv({ ...valid, ...smtp, SMTP_PORT: "2525", SMTP_SECURE: "true" });
    expect(forced.ok && forced.config.smtp?.secure).toBe(true);
  });

  it("reads credentials", () => {
    const result = parseEnv({ ...valid, ...smtp, SMTP_USER: "u", SMTP_PASSWORD: "p" });
    expect(result.ok && result.config.smtp).toMatchObject({ user: "u", password: "p" });
  });

  it("rejects a bad port, a display name in SMTP_FROM and a password without a user", () => {
    expect(errorsFor({ ...valid, ...smtp, SMTP_PORT: "0" })).toEqual([
      expect.stringMatching(/^SMTP_PORT must be between 1 and 65535/),
    ]);
    expect(errorsFor({ ...valid, ...smtp, SMTP_FROM: "Overmark <o@example.com>" })).toEqual([
      expect.stringMatching(/^SMTP_FROM must be a bare address/),
    ]);
    expect(errorsFor({ ...valid, ...smtp, SMTP_PASSWORD: "p" })).toEqual([
      expect.stringMatching(/^SMTP_USER is required when SMTP_PASSWORD is set/),
    ]);
  });
});

describe("OVERMARK_RATE_LIMIT_SCALE (widget design §4.6)", () => {
  it("defaults to 1 and is read as a number outside production", () => {
    const dev = { ...valid, NODE_ENV: "development" };
    expect(
      parseEnv(dev).ok &&
        (parseEnv(dev) as { config: { rateLimitScale: number } }).config.rateLimitScale,
    ).toBe(1);
    const scaled = parseEnv({ ...dev, OVERMARK_RATE_LIMIT_SCALE: "1000" });
    expect(scaled.ok && scaled.config.rateLimitScale).toBe(1000);
  });

  it("refuses values below 1 and any value in production", () => {
    const dev = { ...valid, NODE_ENV: "development" };
    expect(errorsFor({ ...dev, OVERMARK_RATE_LIMIT_SCALE: "0.5" })).toEqual([
      expect.stringMatching(/^OVERMARK_RATE_LIMIT_SCALE must be a number of 1 or more/),
    ]);
    expect(errorsFor({ ...valid, OVERMARK_RATE_LIMIT_SCALE: "10" })).toEqual([
      expect.stringMatching(/^OVERMARK_RATE_LIMIT_SCALE must not be set when NODE_ENV=production/),
    ]);
    expect(parseEnv({ ...valid, OVERMARK_RATE_LIMIT_SCALE: "1" }).ok).toBe(true);
  });
});

describe("OVERMARK_MAIL_CAPTURE_DIR (dashboard design SA11)", () => {
  const dev = { ...valid, NODE_ENV: "development" };

  it("is read as an absolute path outside production", () => {
    const result = parseEnv({ ...dev, OVERMARK_MAIL_CAPTURE_DIR: "/tmp/mail" });
    expect(result.ok && result.config.mailCaptureDir).toBe("/tmp/mail");
    expect(result.ok && result.config.smtp).toBeNull();
  });

  it("refuses a relative path, production, and SMTP_HOST at the same time", () => {
    expect(errorsFor({ ...dev, OVERMARK_MAIL_CAPTURE_DIR: "mail" })).toEqual([
      expect.stringMatching(/^OVERMARK_MAIL_CAPTURE_DIR must be an absolute path/),
    ]);
    expect(errorsFor({ ...valid, OVERMARK_MAIL_CAPTURE_DIR: "/tmp/mail" })).toEqual([
      expect.stringMatching(
        /^OVERMARK_MAIL_CAPTURE_DIR must not be set when NODE_ENV=production .*local testing only/,
      ),
    ]);
    expect(
      errorsFor({
        ...dev,
        OVERMARK_MAIL_CAPTURE_DIR: "/tmp/mail",
        SMTP_HOST: "smtp.example.com",
        SMTP_FROM: "o@example.com",
      }),
    ).toEqual([
      expect.stringMatching(/^OVERMARK_MAIL_CAPTURE_DIR must not be set together with SMTP_HOST/),
    ]);
  });
});

describe("storage (screenshots design §1.5)", () => {
  const ok = (env: Record<string, string | undefined>) => {
    const result = parseEnv({ ...valid, ...env }, "/srv/app");
    if (!result.ok) throw new Error(result.errors.join("\n"));
    return result.config.storage;
  };
  const s3 = {
    S3_BUCKET: "overmark-shots",
    S3_ACCESS_KEY_ID: "AKIDEXAMPLE",
    S3_SECRET_ACCESS_KEY: "secret",
  };

  it("defaults to local disk under the working directory", () => {
    expect(ok({})).toEqual({ driver: "local", dir: "/srv/app/.data/storage" });
    expect(ok({ STORAGE_DIR: "/data" })).toEqual({ driver: "local", dir: "/data" });
    expect(ok({ STORAGE_DRIVER: "local", STORAGE_DIR: "/data" })).toEqual({
      driver: "local",
      dir: "/data",
    });
  });

  it("is off with STORAGE_DRIVER=off", () => {
    expect(ok({ STORAGE_DRIVER: "off" })).toEqual({ driver: "off" });
  });

  it("infers s3 from S3_BUCKET and fills defaults", () => {
    expect(ok(s3)).toEqual({
      driver: "s3",
      bucket: "overmark-shots",
      region: "us-east-1",
      endpoint: null,
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: "secret",
      sessionToken: null,
      forcePathStyle: false,
      prefix: "",
    });
  });

  it("reads every S3 variable (R2, path style, prefix, session token)", () => {
    expect(
      ok({
        ...s3,
        STORAGE_DRIVER: "s3",
        S3_REGION: "auto",
        S3_ENDPOINT: "https://abc123.r2.cloudflarestorage.com/",
        S3_FORCE_PATH_STYLE: "true",
        S3_PREFIX: "overmark/shots/",
        S3_SESSION_TOKEN: "tok",
      }),
    ).toEqual({
      driver: "s3",
      bucket: "overmark-shots",
      region: "auto",
      endpoint: "https://abc123.r2.cloudflarestorage.com",
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: "secret",
      sessionToken: "tok",
      forcePathStyle: true,
      prefix: "overmark/shots/",
    });
  });

  it("names each missing or invalid variable", () => {
    expect(errorsFor({ ...valid, STORAGE_DRIVER: "disk" })).toEqual([
      expect.stringMatching(/^STORAGE_DRIVER must be one of local, s3, off:/),
    ]);
    expect(errorsFor({ ...valid, STORAGE_DIR: "data" })).toEqual([
      expect.stringMatching(/^STORAGE_DIR must be an absolute path:/),
    ]);
    expect(errorsFor({ ...valid, STORAGE_DRIVER: "s3" })).toEqual([
      expect.stringMatching(/^S3_BUCKET is required when STORAGE_DRIVER=s3:/),
      expect.stringMatching(/^S3_ACCESS_KEY_ID is required when STORAGE_DRIVER=s3:/),
      expect.stringMatching(/^S3_SECRET_ACCESS_KEY is required when STORAGE_DRIVER=s3:/),
    ]);
    for (const bucket of ["ab", "Upper", "-bad", "bad-", "a".repeat(64), "has_underscore"]) {
      expect(errorsFor({ ...valid, ...s3, S3_BUCKET: bucket })[0], bucket).toMatch(
        /^S3_BUCKET must be a bucket name/,
      );
    }
    expect(errorsFor({ ...valid, ...s3, S3_REGION: "EU" })).toEqual([
      expect.stringMatching(/^S3_REGION must be a region like eu-central-1, or auto for R2:/),
    ]);
    for (const endpoint of [
      "r2.example.com",
      "ftp://x.example.com",
      "https://x.example.com/bucket",
      "https://key:secret@x.example.com",
      "https://x.example.com/?a=1",
      "https://x.example.com/#f",
    ]) {
      expect(errorsFor({ ...valid, ...s3, S3_ENDPOINT: endpoint }), endpoint).toEqual([
        expect.stringMatching(/^S3_ENDPOINT must be a URL like https:\/\/<account>/),
      ]);
    }
    expect(errorsFor({ ...valid, ...s3, S3_FORCE_PATH_STYLE: "maybe" })).toEqual([
      expect.stringMatching(/^S3_FORCE_PATH_STYLE must be true or false:/),
    ]);
    for (const prefix of ["overmark", "/overmark/", "a/b/c/d/e/", "a b/"]) {
      expect(errorsFor({ ...valid, ...s3, S3_PREFIX: prefix }), prefix).toEqual([
        expect.stringMatching(/^S3_PREFIX must be one to four folder names, each followed by \//),
      ]);
    }
  });

  it("refuses S3 variables with the local or off driver", () => {
    expect(errorsFor({ ...valid, STORAGE_DRIVER: "local", S3_BUCKET: "overmark" })).toEqual([
      expect.stringMatching(/^S3_BUCKET is set but STORAGE_DRIVER=local; remove one/),
    ]);
    expect(errorsFor({ ...valid, STORAGE_DRIVER: "off", S3_PREFIX: "x/" })).toEqual([
      expect.stringMatching(/^S3_PREFIX is set but STORAGE_DRIVER=off; remove one/),
    ]);
  });

  it("allows http endpoints in production only for loopback and private addresses", () => {
    expect(errorsFor({ ...valid, ...s3, S3_ENDPOINT: "http://s3.example.com" })).toEqual([
      expect.stringMatching(/^S3_ENDPOINT must use https in production/),
    ]);
    for (const endpoint of [
      "http://localhost:9000",
      "http://127.0.0.1:9000",
      "http://10.0.0.5:9000",
      "http://172.20.0.3:9000",
      "http://192.168.1.10",
      "http://minio:9000",
      "http://[::1]:9000",
    ]) {
      expect(ok({ ...s3, S3_ENDPOINT: endpoint }), endpoint).toMatchObject({ driver: "s3" });
    }
    expect(
      ok({ ...s3, NODE_ENV: "development", S3_ENDPOINT: "http://s3.example.com" }),
    ).toMatchObject({ endpoint: "http://s3.example.com" });
  });

  it("never puts a secret in an error message", () => {
    const errors = errorsFor({
      ...valid,
      ...s3,
      S3_SECRET_ACCESS_KEY: "super-secret-value",
      S3_ENDPOINT: "https://super-secret-value@x",
    });
    expect(errors.join("\n")).not.toContain("super-secret-value");
  });
});
