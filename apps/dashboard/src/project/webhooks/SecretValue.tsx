import { CopyField } from "#components/copy-field";

// A webhook signing secret in the open (MCP and webhooks design §4.2): a read-only field with
// "Copy secret" and one line on how to check signatures. The secret lives in the caller's state
// only and leaves the DOM with it.

export const STANDARD_WEBHOOKS_URL = "https://www.standardwebhooks.com/";

export function SecretValue({
  secret,
  label = "Signing secret",
}: {
  secret: string;
  label?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <CopyField label={label} value={secret} copyLabel="Copy secret" />
      <p className="text-meta text-muted-foreground">
        Verify signatures with any{" "}
        <a
          href={STANDARD_WEBHOOKS_URL}
          target="_blank"
          rel="noreferrer noopener"
          className="text-primary underline decoration-[color-mix(in_oklch,currentColor_40%,transparent)] underline-offset-[3px] hover:decoration-current"
        >
          Standard Webhooks
        </a>{" "}
        library.
      </p>
    </div>
  );
}
