import type { Organization, OrganizationMember } from "@overmark/shared/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "#components/button";
import { ConfirmDialog } from "#components/confirm-dialog";
import { Note } from "#components/note";
import { SettingsSection } from "#components/page-header";
import {
  DangerRow,
  DangerZone,
  DirtyFooter,
  FieldRow,
  RowsSkeleton,
} from "#components/settings-rows";
import { Skeleton } from "#components/states";
import { useToast } from "#components/toast";
import { Card, CardRows } from "#components/ui/card";
import { Input } from "#components/ui/input";
import { NativeSelect } from "#components/ui/native-select";
import { SettingsRow } from "#components/ui/settings-row";
import { api } from "../api/client";
import { keys } from "../api/keys";
import { messageFor } from "../api/messages";
import { orgQuery, useInstance, useSignedInMe } from "../api/queries/me";
import { orgMembersQuery } from "../api/queries/settings";
import { refreshAccessOn } from "../lib/access";
import { useForm } from "../lib/form";
import { isAdminRow } from "../lib/roles";
import { orgNameSchema } from "../lib/schemas";
import { useWriteProps } from "../shell/billing-access";
import type { CurrentOrg } from "../shell/current";

// General: a card of rows for the name and short name (`can.update`; Save and Cancel in the
// card's foot only once changed), a card for transfer ownership (`can.transfer`), and the danger
// zone with delete (`can.delete`, typed-name confirm).

const NAME_ROWS = [
  { label: "Name", description: "How the organization appears to its people and in emails." },
  {
    label: "Short name",
    description: "Lower-case letters, digits and dashes. Used in API responses and exports.",
  },
];

export function GeneralSection({ org }: { org: CurrentOrg }) {
  const me = useSignedInMe();
  const billing = useInstance().data?.billing;
  const details = useQuery(orgQuery(me.user.id, org.id));
  const can = org.can;
  return (
    <>
      {can?.update ? (
        details.data ? (
          <NameForm org={org} organization={details.data.organization} />
        ) : (
          // The card with the real labels and descriptions and 32 px field blocks, so nothing
          // below moves when it arrives (review N9).
          <RowsSkeleton rows={NAME_ROWS} />
        )
      ) : null}
      {billing && org.member && can?.transfer && (
        <SettingsSection title="Export data">
          <Card>
            <SettingsRow
              control="auto"
              label="Organization data"
              description="Download a JSON file with comments, members and links to screenshots. Two exports per hour."
            >
              <Button variant="secondary" asChild>
                <a download href={`/api/v1/organizations/${org.id}/export`}>
                  Export JSON
                </a>
              </Button>
            </SettingsRow>
          </Card>
        </SettingsSection>
      )}
      {can?.transfer ? <TransferSection org={org} /> : null}
      {can?.delete ? (
        <DangerZone>
          <DeleteRow org={org} />
        </DangerZone>
      ) : null}
    </>
  );
}

function NameForm({ org, organization }: { org: CurrentOrg; organization: Organization }) {
  const writeProps = useWriteProps();
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const saved = { name: organization.name, slug: organization.slug };
  const form = useForm({
    schema: orgNameSchema,
    initial: saved,
    submit: async (body) => {
      try {
        const res = await api<{ organization: Organization }>("PATCH", `/organizations/${org.id}`, {
          body,
        });
        queryClient.setQueryData(keys.org(me.user.id, org.id), (prev: object | undefined) =>
          prev ? { ...prev, organization: res.organization } : prev,
        );
        await queryClient.invalidateQueries({ queryKey: keys.me });
        void queryClient.invalidateQueries({ queryKey: keys.org(me.user.id, org.id) });
        form.reset({ name: res.organization.name, slug: res.organization.slug });
        toast("Changes saved");
      } catch (error) {
        refreshAccessOn(queryClient, error);
        throw error;
      }
    },
  });
  const dirty = form.values.name !== saved.name || form.values.slug !== saved.slug;
  return (
    <form onSubmit={form.onSubmit} noValidate>
      <Card>
        <CardRows>
          <FieldRow
            label={NAME_ROWS[0]?.label}
            description={NAME_ROWS[0]?.description}
            error={form.errors.name}
          >
            {({ id, describedBy }) => (
              <Input
                {...writeProps}
                id={id}
                aria-describedby={describedBy}
                aria-invalid={form.errors.name ? true : undefined}
                value={form.values.name}
                onChange={(e) => form.set("name", e.target.value)}
                onBlur={() => form.touch("name")}
                autoComplete="organization"
                maxLength={200}
              />
            )}
          </FieldRow>
          <FieldRow
            label={NAME_ROWS[1]?.label}
            description={NAME_ROWS[1]?.description}
            error={form.errors.slug}
          >
            {({ id, describedBy }) => (
              <Input
                {...writeProps}
                id={id}
                aria-describedby={describedBy}
                aria-invalid={form.errors.slug ? true : undefined}
                value={form.values.slug}
                onChange={(e) => form.set("slug", e.target.value.toLowerCase())}
                onBlur={() => form.touch("slug")}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
              />
            )}
          </FieldRow>
        </CardRows>
        {form.formError ? (
          <div className="border-t border-border px-4 py-3">
            <Note tone="error" role="alert">
              {form.formError}
            </Note>
          </div>
        ) : null}
        <DirtyFooter dirty={dirty} pending={form.submitting} onCancel={() => form.reset(saved)} />
      </Card>
    </form>
  );
}

function TransferSection({ org }: { org: CurrentOrg }) {
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const members = useQuery(orgMembersQuery(me.user.id, org.id));
  const admins = (members.data ?? []).filter(
    (m: OrganizationMember) => isAdminRow(m.role) && m.userId !== me.user.id,
  );
  const [target, setTarget] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = admins.find((a) => a.userId === target) ?? null;

  const transfer = async () => {
    if (!chosen || pending) return;
    setPending(true);
    setError(null);
    try {
      await api("POST", `/organizations/${org.id}/transfer`, { body: { userId: chosen.userId } });
      setConfirming(false);
      setTarget("");
      await queryClient.refetchQueries({ queryKey: keys.me });
      void queryClient.invalidateQueries({ queryKey: keys.org(me.user.id, org.id) });
      void queryClient.invalidateQueries({ queryKey: keys.orgMembers(me.user.id, org.id) });
      toast(`${chosen.name} now owns ${org.name ?? "the organization"}`);
    } catch (e) {
      refreshAccessOn(queryClient, e);
      setError(messageFor(e));
    } finally {
      setPending(false);
    }
  };

  return (
    <SettingsSection
      title="Transfer ownership"
      description="The owner can delete the organization and transfer it. Only an admin can become the owner."
    >
      <Card>
        {members.isPending ? (
          // The row with its select and button blocks (review N9).
          <SettingsRow
            label="New owner"
            description="One of the organization’s admins."
            aria-busy="true"
          >
            <div className="flex w-full items-center gap-2">
              <Skeleton className="h-8 min-w-0 flex-1 coarse:h-11" />
              <Skeleton className="h-8 w-[86px] flex-none" />
            </div>
          </SettingsRow>
        ) : admins.length === 0 ? (
          <SettingsRow label="New owner" description="Make someone an admin first." />
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (chosen) setConfirming(true);
            }}
          >
            <FieldRow label="New owner" description="One of the organization’s admins.">
              {({ id, describedBy }) => (
                <div className="flex w-full items-center gap-2">
                  <NativeSelect
                    id={id}
                    aria-describedby={describedBy}
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                    className="min-w-0 flex-1"
                  >
                    <option value="">Choose an admin</option>
                    {admins.map((a) => (
                      <option key={a.userId} value={a.userId}>
                        {a.name} ({a.email})
                      </option>
                    ))}
                  </NativeSelect>
                  <Button type="submit" variant="secondary" disabled={!chosen}>
                    Transfer…
                  </Button>
                </div>
              )}
            </FieldRow>
          </form>
        )}
      </Card>
      <ConfirmDialog
        open={confirming}
        onClose={() => {
          setConfirming(false);
          setError(null);
        }}
        title="Transfer ownership?"
        confirmLabel="Transfer ownership"
        onConfirm={transfer}
        pending={pending}
        error={error}
      >
        <p>
          Transfer <strong dir="auto">{org.name}</strong> to{" "}
          <strong dir="auto">{chosen?.name}</strong>? You’ll become an admin.
        </p>
      </ConfirmDialog>
    </SettingsSection>
  );
}

function DeleteRow({ org }: { org: CurrentOrg }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = org.name ?? "";

  const remove = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await api("DELETE", `/organizations/${org.id}`);
      setOpen(false);
      await navigate({ to: "/" });
      await queryClient.refetchQueries({ queryKey: keys.me });
      toast(`Deleted ${name}`);
    } catch (e) {
      refreshAccessOn(queryClient, e);
      setError(messageFor(e));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <DangerRow
        title="Delete organization"
        description="Deletes all projects, comments, invites and API keys. This can’t be undone."
        action={
          <Button variant="destructive" onClick={() => setOpen(true)}>
            Delete organization…
          </Button>
        }
      />
      <ConfirmDialog
        open={open}
        onClose={() => {
          setOpen(false);
          setError(null);
        }}
        title={`Delete ${name}?`}
        confirmLabel="Delete organization"
        onConfirm={remove}
        pending={pending}
        error={error}
        typeToConfirm={name}
      >
        <p>
          Every project of <strong dir="auto">{name}</strong>, with its comments, invites and API
          keys, is deleted for everyone. This can’t be undone.
        </p>
      </ConfirmDialog>
    </>
  );
}
