import type { CreatedInviteResponse, Invite, ProjectRole } from "@overmark/shared/types";
import { type UseQueryResult, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "#components/button";
import { CheckboxField } from "#components/checkbox-field";
import { ConfirmDialog } from "#components/confirm-dialog";
import { CopyField } from "#components/copy-field";
import { RadioField, SelectField } from "#components/fields";
import { FormDialog } from "#components/form-dialog";
import { Note } from "#components/note";
import { SettingsSection } from "#components/page-header";
import { ResponsiveTable } from "#components/responsive-table";
import { ErrorBlock } from "#components/states";
import { SwitchField } from "#components/switch-field";
import { TableSkeleton } from "#components/table-skeleton";
import { TextField } from "#components/text-field";
import { Time } from "#components/time";
import { useToast } from "#components/toast";
import { Badge } from "#components/ui/badge";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "#components/ui/table";
import { api, isFailure } from "../api/client";
import { keys } from "../api/keys";
import { messageFor } from "../api/messages";
import { useSignedInMe } from "../api/queries/me";
import { refreshAccessOn } from "../lib/access";
import {
  ORG_INVITE_ROLE,
  projectRoleWord,
  DEFAULT_PROJECT_INVITE_ROLE as ROLE_DEFAULT,
  ROLE_WORDS,
} from "../lib/roles";
import { createInviteBody } from "../lib/schemas";

// Invites of an organization or a project (dashboard design §5.3 "Pending invites", "Invite
// dialog", "After create"; §5.4 "Invites"; restyle design S16, code S7). A created link is shown
// once, in the open dialog's state only: the cache keeps `{ invite }` without the link, and
// nothing is logged or stored. Status badges: pending warn soft, revoked danger soft, used and
// expired neutral.

export type InviteScope = { kind: "org"; orgId: string } | { kind: "project"; projectId: string };

const base = (s: InviteScope) =>
  s.kind === "org" ? `/organizations/${s.orgId}` : `/projects/${s.projectId}`;
const scopeKey = (s: InviteScope) =>
  s.kind === "org" ? (["org", s.orgId] as const) : (["project", s.projectId] as const);

const STATUS_WORD: Record<Invite["status"], string> = {
  pending: "Pending",
  used: "Used",
  expired: "Expired",
  revoked: "Revoked",
};

/** Pending waits (warn soft), revoked was stopped (danger soft), used and expired are past. */
const STATUS_TONE = {
  pending: "warning",
  used: "neutral",
  expired: "neutral",
  revoked: "destructive",
} as const satisfies Record<Invite["status"], string>;

function uses(invite: Invite): string {
  if (invite.type === "email") return "";
  if (invite.maxUses === null) return invite.uses > 0 ? `${invite.uses}, unlimited` : "Unlimited";
  return `${invite.uses} of ${invite.maxUses}`;
}

function roleWordOf(scope: InviteScope, role: ProjectRole): string {
  return scope.kind === "org" ? ROLE_WORDS.orgAdmin.word : projectRoleWord(role).word;
}

/**
 * Pending and never answered yet. A refetch after an error is `pending` again in TanStack v5, so
 * gating a screen on `isPending` alone unmounts it on every retry (review S7).
 */
export const firstLoad = (q: UseQueryResult<unknown>) => q.isPending && !q.isFetched;

/**
 * The invites list. The screen owns the one `invitesQuery` observer and passes it in: a second
 * observer mounted when the first settles refetched a failed query on mount, which put it back
 * to pending and unmounted this table, without end (review S7).
 */
export function InvitesTable({
  scope,
  canRevoke,
  query,
}: {
  scope: InviteScope;
  canRevoke: boolean;
  query: UseQueryResult<Invite[]>;
}) {
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [kind, id] = scopeKey(scope);
  const [showAll, setShowAll] = useState(false);
  const [revoking, setRevoking] = useState<Invite | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const revoke = async () => {
    if (!revoking || pending) return;
    setPending(true);
    setError(null);
    try {
      await api("DELETE", `${base(scope)}/invites/${revoking.id}`);
      queryClient.setQueryData<Invite[]>(keys.invites(me.user.id, kind, id), (prev) =>
        prev?.map((i) =>
          i.id === revoking.id
            ? { ...i, status: "revoked", revokedAt: new Date().toISOString() }
            : i,
        ),
      );
      void queryClient.invalidateQueries({ queryKey: keys.invites(me.user.id, kind, id) });
      setRevoking(null);
      toast("Invite revoked");
    } catch (e) {
      if (isFailure(e) && e.code === "not_found") {
        void queryClient.invalidateQueries({ queryKey: keys.invites(me.user.id, kind, id) });
      }
      refreshAccessOn(queryClient, e);
      setError(messageFor(e));
    } finally {
      setPending(false);
    }
  };

  const all = query.data ?? [];
  const rows = showAll ? all : all.filter((i) => i.status === "pending");
  const hidden = all.length - all.filter((i) => i.status === "pending").length;

  return (
    <SettingsSection
      title="Invites"
      aside={
        // The row keeps its height whether the switch shows or not (code S7).
        <div className="flex min-h-10 items-center coarse:min-h-11">
          {hidden > 0 || showAll ? (
            <SwitchField
              label="Show expired and used"
              checked={showAll}
              onCheckedChange={setShowAll}
              className="w-auto"
            />
          ) : null}
        </div>
      }
    >
      {query.isPending ? (
        <TableSkeleton rows={1} columns={6} phoneRow={129} />
      ) : query.isError ? (
        <ErrorBlock
          onRetry={() => void query.refetch()}
          error={query.error}
          retrying={query.isFetching}
          inline
        />
      ) : rows.length === 0 ? (
        <p className="rounded-lg bg-muted px-4 py-3 text-muted-foreground">No pending invites.</p>
      ) : (
        <ResponsiveTable>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Invited</TableHead>
              <TableHead scope="col">Role</TableHead>
              <TableHead scope="col" className="text-right">
                Uses
              </TableHead>
              <TableHead scope="col">Expires</TableHead>
              <TableHead scope="col">Invited by</TableHead>
              <TableHead scope="col">Status</TableHead>
              <TableHead scope="col">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((i) => (
              <TableRow key={i.id}>
                <TableCell className="sm:w-[30%] sm:max-w-0">
                  <span className="name block" title={i.email ?? undefined}>
                    {i.email ?? "Link"}
                  </span>
                </TableCell>
                <TableCell data-label="Role" className="whitespace-nowrap">
                  {roleWordOf(scope, i.role)}
                </TableCell>
                <TableCell
                  data-label={uses(i) ? "Uses" : undefined}
                  className="whitespace-nowrap tabular-nums sm:text-right"
                >
                  {uses(i)}
                </TableCell>
                <TableCell data-label="Expires" className="whitespace-nowrap text-muted-foreground">
                  <Time iso={i.expiresAt} />
                </TableCell>
                <TableCell data-label="Invited by" className="sm:max-w-0">
                  <span className="name block" dir="auto" title={i.invitedBy?.name}>
                    {i.invitedBy?.name || "API key"}
                  </span>
                </TableCell>
                <TableCell data-label="Status">
                  <Badge variant={STATUS_TONE[i.status]}>{STATUS_WORD[i.status]}</Badge>
                </TableCell>
                <TableCell data-action="" className="w-px text-right">
                  {canRevoke && i.status === "pending" ? (
                    <Button variant="ghost" size="sm" onClick={() => setRevoking(i)}>
                      Revoke
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </ResponsiveTable>
      )}
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => {
          setRevoking(null);
          setError(null);
        }}
        title="Revoke this invite?"
        confirmLabel="Revoke invite"
        onConfirm={revoke}
        pending={pending}
        error={error}
      >
        <p>
          {revoking?.email ? (
            <>
              The link sent to <strong>{revoking.email}</strong> stops working.
            </>
          ) : (
            "The link stops working for anyone who hasn’t used it yet."
          )}{" "}
          People who already joined keep their access.
        </p>
      </ConfirmDialog>
    </SettingsSection>
  );
}

const EXPIRY_CHOICES = [1, 7, 30, 90];

interface InviteForm {
  type: "email" | "link";
  email: string;
  role: ProjectRole;
  expiresInDays: number;
  limit: boolean;
  maxUses: string;
}

const DEFAULT_DAYS = { email: 7, link: 30 } as const;

/**
 * Invite dialog. Organization invites carry only admin (`roles` = undefined: the title says
 * "admin", subtraction list); project invites offer the roles the caller may grant
 * (`can.grantRoles`).
 */
export function InviteDialog({
  open,
  onClose,
  scope,
  roles,
  scopeName,
}: {
  open: boolean;
  onClose: () => void;
  scope: InviteScope;
  /** Project roles offered; omitted for an organization invite (admin only). */
  roles?: ProjectRole[];
  scopeName: string | null;
}) {
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [kind, id] = scopeKey(scope);
  const defaultRole: ProjectRole =
    scope.kind === "org"
      ? ORG_INVITE_ROLE
      : roles?.includes(ROLE_DEFAULT)
        ? ROLE_DEFAULT
        : (roles?.[roles.length - 1] ?? ROLE_DEFAULT);
  const initial: InviteForm = {
    type: "email",
    email: "",
    role: defaultRole,
    expiresInDays: DEFAULT_DAYS.email,
    limit: false,
    maxUses: "10",
  };
  const [values, setValues] = useState<InviteForm>(initial);
  const [errors, setErrors] = useState<{ email?: string; maxUses?: string; form?: string }>({});
  const [pending, setPending] = useState(false);
  // The created link, shown once; gone when the dialog closes.
  const [created, setCreated] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the dialog opens.
  useEffect(() => {
    if (open) {
      setValues(initial);
      setErrors({});
      setCreated(null);
    }
  }, [open]);

  const set = <K extends keyof InviteForm>(key: K, value: InviteForm[K]) =>
    setValues((v) => {
      const next = { ...v, [key]: value };
      // The default expiry follows the kind until the person picks one.
      if (key === "type" && v.expiresInDays === DEFAULT_DAYS[v.type]) {
        next.expiresInDays = DEFAULT_DAYS[value as InviteForm["type"]];
      }
      return next;
    });

  const close = () => {
    setCreated(null);
    onClose();
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const body =
      values.type === "email"
        ? {
            type: "email" as const,
            email: values.email.trim(),
            role: values.role,
            expiresInDays: values.expiresInDays,
          }
        : {
            type: "link" as const,
            role: values.role,
            expiresInDays: values.expiresInDays,
            maxUses: values.limit ? Number(values.maxUses) : null,
          };
    const parsed = createInviteBody.safeParse(body);
    if (!parsed.success) {
      const next: typeof errors = {};
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === "email") next.email = "Enter an email address like name@example.com";
        else if (issue.path[0] === "maxUses")
          next.maxUses = "Use a whole number from 1 to 100 000.";
        else next.form = "That couldn’t be saved. Check the fields and try again.";
      }
      setErrors(next);
      return;
    }
    setErrors({});
    setPending(true);
    try {
      const res = await api<CreatedInviteResponse>("POST", `${base(scope)}/invites`, {
        body: parsed.data,
      });
      // The cache gets the invite only, never the link.
      queryClient.setQueryData<Invite[]>(keys.invites(me.user.id, kind, id), (prev) =>
        prev ? [res.invite, ...prev] : prev,
      );
      void queryClient.invalidateQueries({ queryKey: keys.invites(me.user.id, kind, id) });
      if (res.link) {
        setCreated(res.link);
      } else {
        toast(res.emailed ? `Invite sent to ${res.invite.email ?? ""}` : "Invite created");
        close();
      }
    } catch (e) {
      refreshAccessOn(queryClient, e);
      if (isFailure(e) && e.code === "already_member") {
        setErrors({ email: `${values.email.trim()} already has this access or more.` });
      } else {
        setErrors({ form: messageFor(e) });
      }
    } finally {
      setPending(false);
    }
  };

  if (created) {
    return (
      <FormDialog
        open={open}
        onClose={close}
        title={values.type === "email" ? "Invite created" : "Invite link created"}
        shownOnce
        actions={
          <Button data-autofocus onClick={close}>
            Done
          </Button>
        }
      >
        <CreatedLink email={values.type === "email" ? values.email.trim() : null} link={created} />
      </FormDialog>
    );
  }

  const offered = scope.kind === "org" ? [ORG_INVITE_ROLE] : (roles ?? []);
  return (
    <FormDialog
      open={open}
      onClose={close}
      title={
        scope.kind === "org"
          ? `Invite an admin${scopeName ? ` to ${scopeName}` : ""}`
          : "Invite people"
      }
      description={scope.kind === "org" ? ROLE_WORDS.orgAdmin.explanation : undefined}
      actions={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="invite-form"
            pending={pending}
            pendingLabel={values.type === "email" ? "Sending…" : "Creating…"}
          >
            {values.type === "email" ? "Send invite" : "Create link"}
          </Button>
        </>
      }
    >
      <form id="invite-form" onSubmit={submit} noValidate className="flex flex-col gap-5">
        <RadioField
          legend="Invite"
          value={values.type}
          onValueChange={(v) => set("type", v)}
          options={[
            { value: "email", label: "By email", description: "One person, by their address." },
            {
              value: "link",
              label: "By link",
              description: "A link to share; anyone who has it can join until it expires.",
            },
          ]}
        />
        {values.type === "email" ? (
          <TextField
            label="Email"
            type="email"
            value={values.email}
            onChange={(e) => set("email", e.target.value)}
            error={errors.email}
            autoComplete="off"
            spellCheck={false}
            maxLength={254}
          />
        ) : null}
        {scope.kind === "project" ? (
          <RadioField
            legend="Role"
            value={values.role}
            onValueChange={(v) => set("role", v)}
            options={offered.map((r) => ({
              value: r,
              label: projectRoleWord(r).word,
              description: projectRoleWord(r).explanation,
            }))}
          />
        ) : null}
        <SelectField
          label="Expires in"
          value={String(values.expiresInDays)}
          onChange={(e) => set("expiresInDays", Number(e.target.value))}
        >
          {EXPIRY_CHOICES.map((d) => (
            <option key={d} value={d}>
              {d === 1 ? "1 day" : `${d} days`}
            </option>
          ))}
        </SelectField>
        {values.type === "link" ? (
          <div className="flex flex-col gap-1">
            <CheckboxField
              label="Limit uses"
              checked={values.limit}
              onCheckedChange={(c) => set("limit", c === true)}
            />
            {values.limit ? (
              <TextField
                label="Maximum uses"
                type="number"
                inputMode="numeric"
                min={1}
                max={100000}
                value={values.maxUses}
                onChange={(e) => set("maxUses", e.target.value)}
                error={errors.maxUses}
                className="max-w-[160px] pl-6"
              />
            ) : null}
          </div>
        ) : null}
        {errors.form ? (
          <Note tone="error" role="alert">
            {errors.form}
          </Note>
        ) : null}
      </form>
    </FormDialog>
  );
}

/** The created link, shown once (its own component: it unmounts with the dialog's content). */
function CreatedLink({ email, link }: { email: string | null; link: string }) {
  return (
    <div className="flex flex-col gap-4">
      {email ? (
        <p className="text-muted-foreground">
          Email isn’t set up on this instance, so nothing was sent. Send this link to{" "}
          <strong className="font-medium text-foreground">{email}</strong> yourself.
        </p>
      ) : null}
      <CopyField label="Invite link" value={link} copyLabel="Copy invite link" />
      <Note tone="warn">Copy this link now. It won’t be shown again.</Note>
    </div>
  );
}
