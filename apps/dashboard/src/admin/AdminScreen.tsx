import type {
  InstanceSettings,
  InstanceSettingsResponse,
  InstanceTransferResult,
  InstanceUserLookup,
  StorageStatus,
} from "@overmark/shared/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { Button } from "#components/button";
import { CountsDialog } from "#components/counts-dialog";
import { FormDialog } from "#components/form-dialog";
import { Note } from "#components/note";
import { PageBody, PageFrame, PageHeader, SettingsSection } from "#components/page-header";
import { Monogram } from "#components/person-avatar";
import { ResponsiveTable } from "#components/responsive-table";
import { ErrorBlock, NotFound, Skeleton } from "#components/states";
import { TableSkeleton } from "#components/table-skeleton";
import { TextField } from "#components/text-field";
import { useToast } from "#components/toast";
import { Badge } from "#components/ui/badge";
import { Button as UiButton } from "#components/ui/button";
import { Card, CardRows } from "#components/ui/card";
import { ChoiceCard, ChoiceCards } from "#components/ui/choice-card";
import { Input } from "#components/ui/input";
import { Label } from "#components/ui/label";
import { SettingsRow } from "#components/ui/settings-row";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "#components/ui/table";
import { count, fileSize } from "#lib/bytes";
import { relativeTime } from "#lib/time";
import { api, isFailure } from "../api/client";
import { keys } from "../api/keys";
import { messageFor } from "../api/messages";
import { useInstance, useSignedInMe } from "../api/queries/me";
import { instanceOrgsQuery, instanceSettingsQuery } from "../api/queries/settings";
import { type CountLine, countLines } from "../lib/counts";
import { lookupSchema } from "../lib/schemas";
import { shortDate } from "../lib/time";
import { setTitle } from "../lib/title";
import { AuditLog } from "../org/Audit";
import { signOut } from "../session";
import { useShell } from "../shell/shell-context";
import { Plans } from "./Plans";

// Instance admin: settings and status, organizations, audit, listed by the settings sidebar
// ("Instance") and titled in the panel. Radios save on change with a toast. Reached only with
// `me.isInstanceAdmin`; anyone else gets the not-found screen.

const SECTIONS = {
  settings: "Instance settings",
  organizations: "Organizations",
  audit: "Audit log",
} as const;

const LINES: Record<keyof typeof SECTIONS, string> = {
  settings: "Sign-up, organizations, email and storage for everyone on this server.",
  organizations: "Every organization on this server.",
  audit: "Instance-wide changes, and instance admins visiting organizations.",
};

type AdminSection = keyof typeof SECTIONS;

export function AdminScreen() {
  const me = useSignedInMe();
  const { section = "settings" } = useParams({ strict: false }) as { section?: string };
  const title = SECTIONS[section as AdminSection];
  useEffect(() => {
    if (title) setTitle(title);
  }, [title]);
  if (!me.isInstanceAdmin || !title) return <NotFound />;
  return (
    <PageFrame>
      <PageHeader title={title} description={LINES[section as AdminSection]} />
      <PageBody width={section === "settings" ? "form" : "table"}>
        {section === "settings" ? <InstanceSettingsSection /> : null}
        {section === "organizations" ? <OrganizationsSection /> : null}
        {section === "audit" ? <AuditLog scope="instance" id="instance" /> : null}
      </PageBody>
    </PageFrame>
  );
}

function InstanceSettingsSection() {
  const me = useSignedInMe();
  const instance = useInstance();
  const queryClient = useQueryClient();
  const toast = useToast();
  const query = useQuery(instanceSettingsQuery(me.user.id));
  const [saving, setSaving] = useState<keyof InstanceSettings | null>(null);
  const [error, setError] = useState<{ key: keyof InstanceSettings; text: string } | null>(null);
  const [transfer, setTransfer] = useState(false);

  if (query.isPending) {
    return (
      <>
        <SettingsSection title="Sign-up">
          <ChoicesSkeleton />
        </SettingsSection>
        <SettingsSection title="Organizations">
          <ChoicesSkeleton />
        </SettingsSection>
      </>
    );
  }
  if (query.isError)
    return (
      <ErrorBlock
        onRetry={() => void query.refetch()}
        error={query.error}
        retrying={query.isFetching}
      />
    );
  const { settings, status, admin } = query.data;

  const change = async <K extends keyof InstanceSettings>(key: K, value: InstanceSettings[K]) => {
    if (saving) return;
    setSaving(key);
    setError(null);
    const before = query.data;
    // Shown at once; put back when the server refuses.
    queryClient.setQueryData<InstanceSettingsResponse>(keys.instanceSettings(me.user.id), {
      ...before,
      settings: { ...before.settings, [key]: value },
    });
    try {
      const res = await api<{ settings: InstanceSettings }>("PATCH", "/instance/settings", {
        body: { [key]: value },
      });
      queryClient.setQueryData<InstanceSettingsResponse>(keys.instanceSettings(me.user.id), {
        ...before,
        settings: res.settings,
      });
      void queryClient.invalidateQueries({ queryKey: keys.instance });
      void queryClient.invalidateQueries({ queryKey: keys.me });
      toast(key === "signup" ? "Sign-up setting saved" : "Organization setting saved");
    } catch (e) {
      queryClient.setQueryData(keys.instanceSettings(me.user.id), before);
      if (isFailure(e) && (e.status === 403 || e.status === 404)) {
        void queryClient.invalidateQueries({ queryKey: keys.me });
      }
      setError({ key, text: messageFor(e) });
    } finally {
      setSaving(null);
    }
  };

  return (
    <>
      <SettingsSection title="Sign-up">
        <ChoiceCards
          aria-label="Who can create an account"
          value={settings.signup}
          onValueChange={(v) => void change("signup", v as InstanceSettings["signup"])}
        >
          <ChoiceCard
            value="invite"
            aria-label="By invitation only"
            title="By invitation only"
            description="People need an invite link to create an account."
          />
          <ChoiceCard
            value="open"
            aria-label="Anyone can create an account"
            title="Anyone can create an account"
            description="Anyone who reaches this server can sign up."
          />
        </ChoiceCards>
        {error?.key === "signup" ? (
          <Note tone="error" role="alert">
            {error.text}
          </Note>
        ) : null}
      </SettingsSection>
      <SettingsSection title="Organizations">
        <ChoiceCards
          aria-label="Who can create organizations"
          value={settings.orgCreation}
          onValueChange={(v) => void change("orgCreation", v as InstanceSettings["orgCreation"])}
        >
          <ChoiceCard
            value="instance_admin"
            aria-label="Only the instance admin creates organizations"
            title="Only the instance admin creates organizations"
          />
          <ChoiceCard
            value="anyone"
            aria-label="Any signed-in person can create organizations"
            title="Any signed-in person can create organizations"
          />
        </ChoiceCards>
        {error?.key === "orgCreation" ? (
          <Note tone="error" role="alert">
            {error.text}
          </Note>
        ) : null}
      </SettingsSection>
      <SettingsSection title="Email">
        <Card>
          <SettingsRow
            control="auto"
            label="Outgoing email"
            description={
              status.email.enabled ? (
                <>
                  Sending as{" "}
                  <span className="font-mono text-code text-foreground">
                    {status.email.from ?? ""}
                  </span>
                  {status.email.host ? (
                    <>
                      {" "}
                      through{" "}
                      <span className="font-mono text-code text-foreground">
                        {status.email.host}
                      </span>
                    </>
                  ) : (
                    " (captured to files, not sent)"
                  )}
                  .
                </>
              ) : (
                <>
                  Off. Invites show a link to copy; there’s no email confirmation, sign-in links or
                  password reset. Set <span className="font-mono text-code">SMTP_HOST</span> and{" "}
                  <span className="font-mono text-code">SMTP_FROM</span> to turn it on.
                </>
              )
            }
          >
            <Badge variant={status.email.enabled ? "success" : "neutral"}>
              {status.email.enabled ? "On" : "Off"}
            </Badge>
          </SettingsRow>
        </Card>
      </SettingsSection>
      <StorageSection storage={status.storage} />
      <SettingsSection title="Instance">
        <Card>
          <CardRows>
            <SettingsRow control="auto" label="Version">
              <span className="font-mono text-code">{instance.data?.version ?? ""}</span>
            </SettingsRow>
            <SettingsRow
              control="auto"
              label="Instance admin"
              description={
                <span className="flex min-w-0 flex-col">
                  <span className="name font-medium text-foreground" dir="auto" title={admin?.name}>
                    {admin?.name}
                  </span>
                  <span className="name" title={admin?.email}>
                    {admin?.email}
                  </span>
                </span>
              }
            >
              <Button variant="secondary" onClick={() => setTransfer(true)}>
                Transfer…
              </Button>
            </SettingsRow>
          </CardRows>
        </Card>
      </SettingsSection>
      <TransferDialog
        open={transfer}
        onClose={() => setTransfer(false)}
        emailEnabled={status.email.enabled}
      />
    </>
  );
}

/** Two choice cards while the settings load, as tall as the loaded ones. */
function ChoicesSkeleton() {
  return (
    <div aria-busy="true" className="grid gap-2 sm:grid-cols-2">
      <span className="sr-only">Loading</span>
      {[0, 1].map((i) => (
        <div key={i} className="flex min-h-[62px] flex-col gap-1.5 rounded-lg px-3.5 py-3 shadow-1">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-3 w-56 max-w-full" />
        </div>
      ))}
    </div>
  );
}

const STATE = {
  ok: { label: "Working", variant: "success" },
  error: { label: "Not working", variant: "destructive" },
  off: { label: "Off", variant: "neutral" },
} as const;

/**
 * Where screenshots are kept and whether that works (screenshots design §7.5, §1.6): driver and
 * location, a state chip, when it was last checked, and how much is stored. Never credentials
 * (the server sends none).
 */
function StorageSection({ storage: s }: { storage: StorageStatus }) {
  const state = STATE[s.state] ?? STATE.error;
  const where =
    s.driver === "local" ? "Local disk" : s.driver === "s3" ? "S3-compatible bucket" : null;
  return (
    <SettingsSection title="Storage">
      <Card className="flex flex-col gap-3 px-4 py-4" data-storage={s.state}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Badge variant={state.variant}>{state.label}</Badge>
          {where ? (
            <span className="min-w-0">
              {where}
              {s.location ? (
                <>
                  {" "}
                  <span className="font-mono text-code [overflow-wrap:anywhere]">{s.location}</span>
                </>
              ) : null}
            </span>
          ) : null}
        </div>
        {s.state === "off" ? (
          <p className="text-muted-foreground">
            Screenshots are off. Set <span className="font-mono text-code">STORAGE_DRIVER</span> to{" "}
            <span className="font-mono text-code">local</span> or{" "}
            <span className="font-mono text-code">s3</span> to turn them on.
          </p>
        ) : null}
        {s.state === "error" ? (
          <Note tone="error">
            <span className="flex flex-col gap-1">
              <span>
                No screenshots are taken until it works again. Overmark checks every 5 minutes.
              </span>
              {s.error ? (
                <span className="font-mono text-code [overflow-wrap:anywhere]">{s.error}</span>
              ) : null}
            </span>
          </Note>
        ) : null}
        {s.state !== "off" ? (
          <dl className="m-0 grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-1.5 border-t border-border pt-3">
            <dt className="text-muted-foreground">Stored</dt>
            <dd className="m-0 tabular-nums">
              {s.usage.files === 1 ? "1 screenshot" : `${count(s.usage.files)} screenshots`} ·{" "}
              {fileSize(s.usage.bytes)}
            </dd>
            {s.checkedAt ? (
              <>
                <dt className="text-muted-foreground">Last checked</dt>
                <dd className="m-0">
                  <time dateTime={s.checkedAt} title={s.checkedAt}>
                    {relativeTime(s.checkedAt)}
                  </time>
                </dd>
              </>
            ) : null}
          </dl>
        ) : null}
      </Card>
    </SettingsSection>
  );
}

function TransferDialog({
  open,
  onClose,
  emailEnabled,
}: {
  open: boolean;
  onClose: () => void;
  emailEnabled: boolean;
}) {
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [found, setFound] = useState<InstanceUserLookup["user"] | null>(null);
  const [typed, setTyped] = useState("");
  const [errors, setErrors] = useState<{ email?: string; form?: string; fresh?: boolean }>({});
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<CountLine[] | null>(null);
  const [resultName, setResultName] = useState("");
  const typedId = useId();

  useEffect(() => {
    if (open) {
      setEmail("");
      setFound(null);
      setTyped("");
      setErrors({});
    }
  }, [open]);

  const lookup = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const parsed = lookupSchema.safeParse({ email: email.trim() });
    if (!parsed.success) {
      setErrors({ email: parsed.error.issues[0]?.message });
      return;
    }
    setErrors({});
    setPending(true);
    try {
      const res = await api<InstanceUserLookup>("POST", "/instance/users/lookup", {
        body: parsed.data,
      });
      if (res.user.id === me.user.id) {
        setErrors({ email: "That’s you. Enter someone else’s address." });
        return;
      }
      setFound(res.user);
    } catch (e) {
      if (isFailure(e) && e.code === "not_found") {
        setErrors({ email: "No account with that email address." });
      } else {
        setErrors({ form: messageFor(e) });
      }
    } finally {
      setPending(false);
    }
  };

  const unconfirmed = Boolean(found && emailEnabled && !found.emailVerified);

  const transfer = async () => {
    if (!found || pending || typed !== "transfer" || unconfirmed) return;
    setPending(true);
    setErrors({});
    try {
      const res = await api<InstanceTransferResult>("POST", "/instance/transfer", {
        body: { userId: found.id },
      });
      setResultName(found.name);
      setResult(countLines(res));
      onClose();
    } catch (e) {
      if (isFailure(e) && e.code === "fresh_session_required") setErrors({ fresh: true });
      else setErrors({ form: messageFor(e) });
    } finally {
      setPending(false);
    }
  };

  const done = async () => {
    setResult(null);
    await queryClient.refetchQueries({ queryKey: keys.me });
    await navigate({ to: "/" });
  };

  return (
    <>
      <FormDialog
        open={open}
        onClose={onClose}
        title="Transfer the instance admin role"
        actions={
          found ? (
            <>
              <Button variant="secondary" onClick={() => setFound(null)}>
                Back
              </Button>
              <Button
                variant="destructive"
                onClick={transfer}
                pending={pending}
                pendingLabel="Working…"
                disabled={typed !== "transfer" || unconfirmed}
              >
                Transfer
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="submit"
                form="transfer-lookup"
                pending={pending}
                pendingLabel="Looking…"
              >
                Continue
              </Button>
            </>
          )
        }
      >
        {found ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="name font-medium" dir="auto" title={found.name}>
                {found.name}
              </span>
              <span className="name text-muted-foreground" title={found.email}>
                {found.email}
              </span>
              {unconfirmed ? <Badge variant="warning">Not confirmed</Badge> : null}
            </div>
            {unconfirmed ? (
              <Note tone="warn">
                This address isn’t confirmed yet, so the role can’t go to it. Ask them to open their
                confirmation email first.
              </Note>
            ) : (
              <>
                <p>
                  <strong dir="auto">{found.name}</strong> becomes the instance admin. You lose
                  instance access at once. Invites you made in organizations you’re not a member of
                  are revoked.
                </p>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={typedId}>
                    Type <span className="font-mono">transfer</span> to confirm
                  </Label>
                  <Input
                    id={typedId}
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
              </>
            )}
            {errors.fresh ? (
              <Note tone="warn" role="alert">
                <p>For safety, sign in again (within 15 minutes) before transferring.</p>
                <UiButton
                  variant="link"
                  className="mt-1"
                  onClick={() => void signOut({ next: "/admin/settings" })}
                >
                  Sign in again
                </UiButton>
              </Note>
            ) : null}
            {errors.form ? (
              <Note tone="error" role="alert">
                {errors.form}
              </Note>
            ) : null}
          </div>
        ) : (
          <form id="transfer-lookup" onSubmit={lookup} noValidate className="flex flex-col gap-4">
            <p className="text-muted-foreground">
              The instance admin manages sign-up, organizations and email for everyone on this
              server. There is one.
            </p>
            <TextField
              label="Email of the new instance admin"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              error={errors.email}
              autoComplete="off"
              spellCheck={false}
              maxLength={254}
            />
            {errors.form ? (
              <Note tone="error" role="alert">
                {errors.form}
              </Note>
            ) : null}
          </form>
        )}
      </FormDialog>
      <CountsDialog
        open={result !== null}
        onClose={() => void done()}
        title="Instance admin transferred"
        lead={
          <>
            <strong dir="auto">{resultName}</strong> is now the instance admin.
            {result && result.length === 0 ? " Nothing else changed." : ""}
          </>
        }
        lines={result ?? []}
      />
    </>
  );
}

function OrganizationsSection() {
  const me = useSignedInMe();
  const { openCreateOrg } = useShell();
  const billing = useInstance().data?.billing;
  const query = useQuery(instanceOrgsQuery(me.user.id));
  return (
    // No section title: the page's h1 is "Organizations" (review S3).
    <SettingsSection
      description="Opening an organization you’re not a member of is recorded in its audit log."
      aside={
        me.can.createOrganization ? <Button onClick={openCreateOrg}>New organization</Button> : null
      }
    >
      {query.isPending ? (
        <TableSkeleton rows={3} columns={4} twoLine phoneRow={113} />
      ) : query.isError ? (
        <ErrorBlock
          onRetry={() => void query.refetch()}
          error={query.error}
          retrying={query.isFetching}
          inline
        />
      ) : query.data.length === 0 ? (
        <p className="rounded-lg bg-muted px-4 py-3 text-muted-foreground">No organizations yet.</p>
      ) : billing ? (
        <Plans orgs={query.data} />
      ) : (
        <ResponsiveTable>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Name</TableHead>
              <TableHead scope="col" className="text-right">
                Members
              </TableHead>
              <TableHead scope="col" className="text-right">
                Projects
              </TableHead>
              <TableHead scope="col">Created</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {query.data.map((o) => (
              <TableRow key={o.id} className="fine:hover:bg-muted">
                <TableCell className="h-[52px] sm:w-1/2 sm:max-w-0">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Monogram name={o.name} seed={o.id} className="size-6 text-[12px]" />
                    <Link
                      to="/o/$orgId/projects"
                      params={{ orgId: o.id }}
                      className="name relative block min-w-0 rounded-sm text-control text-foreground outline-hidden before:absolute before:-inset-y-3 before:inset-x-0 before:content-[''] hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      dir="auto"
                      title={o.name}
                    >
                      {o.name}
                    </Link>
                  </span>
                </TableCell>
                <TableCell data-label="Members" className="tabular-nums sm:text-right">
                  {o.memberCount}
                </TableCell>
                <TableCell data-label="Projects" className="tabular-nums sm:text-right">
                  {o.projectCount}
                </TableCell>
                <TableCell
                  data-label="Created"
                  className="whitespace-nowrap text-muted-foreground tabular-nums"
                >
                  {shortDate(o.createdAt)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </ResponsiveTable>
      )}
    </SettingsSection>
  );
}
