import type {
  CreatedInviteResponse,
  Invite,
  ProjectMemberRemoval,
  ProjectMemberRow,
  ProjectMembersResponse,
  ProjectRole,
} from "@overmark/shared/types";
import {
  type InfiniteData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { LogOut, UserMinus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "#components/button";
import { ConfirmDialog } from "#components/confirm-dialog";
import { CopyField } from "#components/copy-field";
import { CountsDialog } from "#components/counts-dialog";
import { FieldMessage } from "#components/field-message";
import { SelectField } from "#components/fields";
import { FormDialog } from "#components/form-dialog";
import { Note } from "#components/note";
import { PageBody, PageFrame, PageHeader, SettingsSection } from "#components/page-header";
import { PersonBlock } from "#components/person-avatar";
import { ResponsiveTable } from "#components/responsive-table";
import { RowMenu } from "#components/row-menu";
import { ErrorBlock, NoAccess } from "#components/states";
import { TableSkeleton } from "#components/table-skeleton";
import { TextField } from "#components/text-field";
import { Time } from "#components/time";
import { useToast } from "#components/toast";
import { Badge } from "#components/ui/badge";
import { Button as UiButton } from "#components/ui/button";
import { DropdownMenuItem } from "#components/ui/dropdown-menu";
import { NativeSelect } from "#components/ui/native-select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "#components/ui/table";
import { api, isFailure } from "../api/client";
import { keys } from "../api/keys";
import { messageFor } from "../api/messages";
import { useSignedInMe } from "../api/queries/me";
import { invitesQuery, projectMembersQuery } from "../api/queries/settings";
import { refreshAccessOn } from "../lib/access";
import { type CountLine, countLines } from "../lib/counts";
import { DEFAULT_PROJECT_INVITE_ROLE, projectRoleWord, ROLE_WORDS } from "../lib/roles";
import { composeSiteLink, defaultPage, tokenOfInviteLink } from "../lib/site-link";
import { shortDate } from "../lib/time";
import { firstLoad, InviteDialog, InvitesTable } from "../org/invites";
import { useWriteProps } from "../shell/billing-access";
import { useCurrentOrg } from "../shell/current";
import { useProject } from "./project-context";

// People (dashboard design §5.4; restyle design S7, S12 and the subtraction list), `can.share`:
// project roles, invites, guests and the site link for guests. The tab is the heading (h1 for
// screen readers only). Which roles may be handed out comes from `can.grantRoles`, which rows may
// change from `manageable` (SA5): never from comparing role names. Skeletons have the loaded
// tables' shape, so nothing moves when the data arrives (code S7).

export function PeopleScreen() {
  const writeProps = useWriteProps();
  const { data } = useProject();
  const current = useCurrentOrg();
  const [inviting, setInviting] = useState(false);
  const [siteLink, setSiteLink] = useState(false);
  if (!data.can.share) return <NoAccess who={data.organizationName} />;
  const orgMembers = current?.id === data.project.organizationId && current.can?.members;
  return (
    <PageFrame>
      <PageHeader
        title="People"
        titleHidden
        actions={
          <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
            <Button {...writeProps} variant="secondary" onClick={() => setSiteLink(true)}>
              Site link for guests
            </Button>
            {data.can.grantRoles.length > 0 ? (
              <Button {...writeProps} onClick={() => setInviting(true)}>
                Invite
              </Button>
            ) : null}
          </div>
        }
      />
      <PageBody width="table">
        {/* Members, then invites, then guests: on a project anyone may comment on the guests run
            long, so they come last and page (review M4). */}
        <MembersAndGuests orgMembersLink={orgMembers ? data.project.organizationId : null} />
      </PageBody>
      <InviteDialog
        open={inviting}
        onClose={() => setInviting(false)}
        scope={{ kind: "project", projectId: data.project.id }}
        roles={data.can.grantRoles}
        scopeName={data.project.name}
      />
      <SiteLinkDialog open={siteLink} onClose={() => setSiteLink(false)} />
    </PageFrame>
  );
}

type MembersPages = InfiniteData<ProjectMembersResponse, string | undefined>;

/** Applies `fn` to every loaded page (members repeat on each page; guests are split across them). */
const eachPage =
  (fn: (p: ProjectMembersResponse) => ProjectMembersResponse) =>
  (prev: MembersPages | undefined): MembersPages | undefined =>
    prev ? { ...prev, pages: prev.pages.map(fn) } : prev;

function MembersAndGuests({
  orgMembersLink,
}: {
  /** The organization whose Members screen the reader may open (the "owner and admins" line). */
  orgMembersLink: string | null;
}) {
  const writeProps = useWriteProps();
  const { data } = useProject();
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const current = useCurrentOrg();
  const query = useInfiniteQuery(projectMembersQuery(me.user.id, data.project.id));
  // The invites' request runs beside the members' one; the page waits for both, then shows
  // everything in one step, so nothing on it moves when a list arrives (code S7). This is the
  // one invites observer; the table gets its result (review S7: a second one looped on errors).
  const invitesResult = useQuery(invitesQuery(me.user.id, "project", data.project.id));
  const invitesLoading = firstLoad(invitesResult);
  const invites = (
    <InvitesTable
      scope={{ kind: "project", projectId: data.project.id }}
      canRevoke
      query={invitesResult}
    />
  );
  const [removing, setRemoving] = useState<ProjectMemberRow | null>(null);
  const [revoking, setRevoking] = useState<{ id: string; name: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [changing, setChanging] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ userId: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ name: string; lines: CountLine[] } | null>(null);
  const key = keys.projectMembers(me.user.id, data.project.id);
  const self = (m: ProjectMemberRow) => m.userId === me.user.id;

  const changeRole = async (m: ProjectMemberRow, role: ProjectRole) => {
    if (changing || role === m.role) return;
    setChanging(m.userId);
    setRowError(null);
    try {
      const res = await api<{ member: ProjectMemberRow; invitesRevoked: number }>(
        "PATCH",
        `/projects/${data.project.id}/members/${m.userId}`,
        { body: { role } },
      );
      queryClient.setQueryData<MembersPages>(
        key,
        eachPage((p) => ({
          ...p,
          members: p.members.map((x) =>
            x.userId === m.userId ? { ...x, role: res.member.role } : x,
          ),
        })),
      );
      void queryClient.invalidateQueries({ queryKey: key });
      const revoked =
        res.invitesRevoked > 0 ? `, ${res.invitesRevoked} of their invites revoked` : "";
      toast(`${m.name} is now ${projectRoleWord(role).word.toLowerCase()}${revoked}`);
      if (res.invitesRevoked > 0) {
        void queryClient.invalidateQueries({
          queryKey: keys.invites(me.user.id, "project", data.project.id),
        });
      }
    } catch (e) {
      refreshAccessOn(queryClient, e);
      void queryClient.invalidateQueries({ queryKey: key });
      setRowError({ userId: m.userId, text: messageFor(e) });
    } finally {
      setChanging(null);
    }
  };

  const remove = async () => {
    if (!removing || pending) return;
    setPending(true);
    setError(null);
    const leaving = self(removing);
    try {
      const { removed } = await api<{ removed: ProjectMemberRemoval }>(
        "DELETE",
        `/projects/${data.project.id}/members/${removing.userId}`,
      );
      setRemoving(null);
      if (leaving) {
        await queryClient.refetchQueries({ queryKey: keys.me });
        void queryClient.invalidateQueries({ queryKey: keys.project(me.user.id, data.project.id) });
        await navigate({ to: "/inbox" });
        toast(`You left ${data.project.name}`);
        return;
      }
      queryClient.setQueryData<MembersPages>(
        key,
        eachPage((p) => ({
          ...p,
          members: p.members.filter((x) => x.userId !== removing.userId),
        })),
      );
      void queryClient.invalidateQueries({ queryKey: key });
      void queryClient.invalidateQueries({
        queryKey: keys.invites(me.user.id, "project", data.project.id),
      });
      const lines = countLines(removed);
      if (lines.length > 0) setResult({ name: removing.name, lines });
      else toast(`Removed ${removing.name}`);
    } catch (e) {
      refreshAccessOn(queryClient, e);
      if (isFailure(e) && e.code === "not_found")
        void queryClient.invalidateQueries({ queryKey: key });
      setError(messageFor(e));
    } finally {
      setPending(false);
    }
  };

  const revokeGuest = async () => {
    if (!revoking || pending) return;
    setPending(true);
    setError(null);
    try {
      await api("DELETE", `/projects/${data.project.id}/guests/${revoking.id}`);
      queryClient.setQueryData<MembersPages>(
        key,
        eachPage((p) => ({ ...p, guests: p.guests.filter((g) => g.id !== revoking.id) })),
      );
      setRevoking(null);
      toast("Guest revoked");
    } catch (e) {
      refreshAccessOn(queryClient, e);
      setError(messageFor(e));
    } finally {
      setPending(false);
    }
  };

  // Members from the first page (complete there); guests merged by id across pages, since a
  // guest seen again between two pages can come back on a later one.
  const pages = query.data?.pages;
  const members = pages?.[0]?.members ?? [];
  const guests = useMemo(() => {
    const seen = new Set<string>();
    return (pages ?? [])
      .flatMap((p) => p.guests)
      .filter((g) => {
        if (seen.has(g.id)) return false;
        seen.add(g.id);
        return true;
      });
  }, [pages]);

  const membersDescription = (
    <>
      The owner and admins work on every project and aren’t listed here.
      {orgMembersLink ? (
        <>
          {" "}
          <UiButton variant="link" asChild>
            <Link
              to="/o/$orgId/settings/$section"
              params={{ orgId: orgMembersLink, section: "members" }}
            >
              Organization members
            </Link>
          </UiButton>
        </>
      ) : null}
    </>
  );

  // The invites table is mounted in every state, so its request runs beside this one. While
  // loading, the real section headings show over table-shaped skeletons (code S7).
  if (query.isPending || invitesLoading) {
    return (
      <div key="loading" className="contents">
        <SettingsSection title="Members" description={membersDescription}>
          <TableSkeleton rows={3} columns={3} twoLine phoneRow={113} />
        </SettingsSection>
        <SettingsSection title="Invites">
          <TableSkeleton rows={1} columns={6} phoneRow={129} />
        </SettingsSection>
        <SettingsSection title="Guests">
          <TableSkeleton rows={2} columns={3} phoneRow={89} />
        </SettingsSection>
      </div>
    );
  }
  if (query.isError && !pages) {
    return (
      <>
        <ErrorBlock
          onRetry={() => void query.refetch()}
          error={query.error}
          retrying={query.isFetching}
        />
        {invites}
      </>
    );
  }

  return (
    <div key="ready" className="contents">
      <SettingsSection title="Members" id="project-members" description={membersDescription}>
        {members.length === 0 ? (
          <p className="rounded-lg bg-muted px-4 py-3 text-muted-foreground">
            No one has a project role yet. Invite people to give them access to just this project.
          </p>
        ) : (
          <ResponsiveTable>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Name</TableHead>
                <TableHead scope="col">Role</TableHead>
                <TableHead scope="col">Added</TableHead>
                <TableHead scope="col">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.map((m) => (
                <TableRow key={m.userId}>
                  <TableCell className="h-[52px] sm:w-[50%] sm:max-w-0">
                    <PersonBlock name={m.name} seed={m.userId} email={m.email} you={self(m)} />
                  </TableCell>
                  <TableCell data-label="Role" className="whitespace-nowrap">
                    {m.manageable && data.can.grantRoles.length > 0 ? (
                      <div className="flex flex-col gap-1">
                        <NativeSelect
                          size="sm"
                          className="w-[160px]"
                          aria-label={`Role of ${m.name}`}
                          value={m.role}
                          disabled={changing === m.userId}
                          {...writeProps}
                          onChange={(e) => void changeRole(m, e.target.value as ProjectRole)}
                        >
                          {/* The current role always shows, even if it could not be granted. */}
                          {[...new Set<ProjectRole>([...data.can.grantRoles, m.role])].map((r) => (
                            <option key={r} value={r}>
                              {projectRoleWord(r).word}
                            </option>
                          ))}
                        </NativeSelect>
                        {rowError?.userId === m.userId ? (
                          <div role="alert">
                            <FieldMessage>{rowError.text}</FieldMessage>
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      projectRoleWord(m.role).word
                    )}
                  </TableCell>
                  <TableCell
                    data-label="Added"
                    className="whitespace-nowrap text-muted-foreground tabular-nums"
                  >
                    {shortDate(m.createdAt)}
                  </TableCell>
                  <TableCell data-action="" className="w-px text-right">
                    {m.manageable || self(m) ? (
                      <RowMenu label={`Actions for ${m.name}`}>
                        {self(m) ? (
                          <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(m)}>
                            <LogOut strokeWidth={1.5} aria-hidden="true" />
                            Leave project
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(m)}>
                            <UserMinus strokeWidth={1.5} aria-hidden="true" />
                            Remove
                          </DropdownMenuItem>
                        )}
                      </RowMenu>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </ResponsiveTable>
        )}
      </SettingsSection>
      {invites}
      <SettingsSection title="Guests" id="project-guests">
        {guests.length === 0 ? (
          <p className="rounded-lg bg-muted px-4 py-3 text-muted-foreground">
            No guests. Guests join through a site link and comment by name.
          </p>
        ) : (
          <ResponsiveTable>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Name</TableHead>
                <TableHead scope="col">Joined</TableHead>
                <TableHead scope="col">Last seen</TableHead>
                <TableHead scope="col">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {guests.map((g) => (
                <TableRow key={g.id}>
                  <TableCell className="sm:w-[40%] sm:max-w-0">
                    {/* The Guest badge stays on every guest's name, even here (§8: a guest called
                        "Admin ✔" is never mistaken for staff; deviation B). */}
                    <PersonBlock
                      name={g.name}
                      seed={g.id}
                      badge={<Badge variant="outline">{ROLE_WORDS.guest.word}</Badge>}
                    />
                  </TableCell>
                  <TableCell
                    data-label="Joined"
                    className="whitespace-nowrap text-muted-foreground tabular-nums"
                  >
                    {shortDate(g.createdAt)}
                  </TableCell>
                  <TableCell
                    data-label="Last seen"
                    className="whitespace-nowrap text-muted-foreground"
                  >
                    <Time iso={g.lastSeenAt} />
                  </TableCell>
                  <TableCell data-action="" className="w-px text-right">
                    <Button variant="ghost" size="sm" onClick={() => setRevoking(g)}>
                      Revoke
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </ResponsiveTable>
        )}
        {guests.length > 0 ? (
          <div className="flex flex-col items-center gap-2">
            <p className="text-meta text-muted-foreground tabular-nums" aria-live="polite">
              Showing {guests.length.toLocaleString()} {guests.length === 1 ? "guest" : "guests"},
              most recently seen first
            </p>
            {query.hasNextPage ? (
              <Button
                variant="secondary"
                pending={query.isFetchingNextPage}
                pendingLabel="Loading…"
                onClick={() => void query.fetchNextPage()}
              >
                Load more
              </Button>
            ) : null}
            {query.isFetchNextPageError ? (
              <p className="text-meta text-destructive" role="alert">
                Couldn’t load more. Try again.
              </p>
            ) : null}
          </div>
        ) : null}
      </SettingsSection>
      <ConfirmDialog
        open={removing !== null}
        onClose={() => {
          setRemoving(null);
          setError(null);
        }}
        title={
          removing && self(removing)
            ? `Leave ${data.project.name}?`
            : `Remove ${removing?.name ?? ""}?`
        }
        confirmLabel={removing && self(removing) ? "Leave project" : "Remove from project"}
        onConfirm={remove}
        pending={pending}
        error={error}
      >
        {removing && self(removing) ? (
          <p>
            You lose your role on <strong dir="auto">{data.project.name}</strong>. Invites you made
            here are revoked.
          </p>
        ) : (
          <p>
            Remove <strong dir="auto">{removing?.name}</strong> from{" "}
            <strong dir="auto">{data.project.name}</strong>? They lose access to this project, and
            the invites they made here are revoked.
          </p>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => {
          setRevoking(null);
          setError(null);
        }}
        title="Revoke this guest?"
        confirmLabel="Revoke guest"
        onConfirm={revokeGuest}
        pending={pending}
        error={error}
      >
        <p>
          <strong dir="auto">{revoking?.name}</strong> can’t comment any more from any browser.
          Their comments stay.
        </p>
      </ConfirmDialog>
      <CountsDialog
        open={result !== null}
        onClose={() => setResult(null)}
        title="Removed from project"
        lead={
          <>
            Removed <strong dir="auto">{result?.name}</strong>.
          </>
        }
        lines={result?.lines ?? []}
        links={
          current?.id === data.project.organizationId && current.can
            ? {
                members: current.can.members ? current.id : undefined,
                apiKeys: current.can.apiKeys ? current.id : undefined,
              }
            : undefined
        }
      />
    </div>
  );
}

const SITE_EXPIRY = [7, 30, 90];

/**
 * The site link for guests (§5.4): a reporter link invite, composed onto a page of the site as
 * `#overmark-invite=<token>`. Shown once, kept only in this dialog's state.
 */
function SiteLinkDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data } = useProject();
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const { project } = data;
  const [page, setPage] = useState("");
  const [expires, setExpires] = useState(30);
  const [limit, setLimit] = useState("");
  const [errors, setErrors] = useState<{ page?: string; limit?: string; form?: string }>({});
  const [pending, setPending] = useState(false);
  const [created, setCreated] = useState<{ site: string; instance: string } | null>(null);
  const triggersOff = !project.settings.triggers.inviteLink;
  const canGrantReporter = data.can.grantRoles.includes(DEFAULT_PROJECT_INVITE_ROLE);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the dialog opens.
  useEffect(() => {
    if (open) {
      setPage(defaultPage(project.allowedDomains));
      setExpires(30);
      setLimit("");
      setErrors({});
      setCreated(null);
    }
  }, [open]);

  const close = () => {
    setCreated(null);
    onClose();
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const next: typeof errors = {};
    // Checked before anything is created: a link onto a page the widget refuses is useless.
    const probe = composeSiteLink(page, `omi_${"x".repeat(20)}`, project.allowedDomains);
    if (!probe.ok) {
      next.page =
        probe.reason === "not-allowed"
          ? "That page isn’t on an allowed domain."
          : "Enter a page address like https://shop.example.com/.";
    }
    const maxUses = limit.trim() === "" ? null : Number(limit);
    if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100000)) {
      next.limit = "Use a whole number from 1 to 100 000, or leave it empty.";
    }
    setErrors(next);
    if (next.page || next.limit) return;
    setPending(true);
    try {
      const res = await api<CreatedInviteResponse>("POST", `/projects/${project.id}/invites`, {
        body: {
          type: "link",
          role: DEFAULT_PROJECT_INVITE_ROLE,
          expiresInDays: expires,
          maxUses,
        },
      });
      queryClient.setQueryData<Invite[]>(keys.invites(me.user.id, "project", project.id), (prev) =>
        prev ? [res.invite, ...prev] : prev,
      );
      void queryClient.invalidateQueries({
        queryKey: keys.invites(me.user.id, "project", project.id),
      });
      const token = res.link ? tokenOfInviteLink(res.link) : null;
      const site = token ? composeSiteLink(page, token, project.allowedDomains) : null;
      if (!res.link || !site?.ok) {
        setErrors({ form: "That couldn’t be saved. Check the fields and try again." });
        return;
      }
      setCreated({ site: site.link, instance: res.link });
    } catch (e) {
      refreshAccessOn(queryClient, e);
      setErrors({ form: messageFor(e) });
    } finally {
      setPending(false);
    }
  };

  if (triggersOff || !canGrantReporter || project.allowedDomains.length === 0) {
    return (
      <FormDialog
        open={open}
        onClose={close}
        title="Site link for guests"
        size="confirm"
        actions={
          <Button variant="secondary" data-autofocus onClick={close}>
            Close
          </Button>
        }
      >
        {triggersOff ? (
          <p>
            Invite links are switched off in the project’s widget settings.{" "}
            <UiButton variant="link" asChild>
              <Link to="/p/$projectId/settings" params={{ projectId: project.id }} onClick={close}>
                Widget settings
              </Link>
            </UiButton>
          </p>
        ) : project.allowedDomains.length === 0 ? (
          <p>
            Add your site’s domain first.{" "}
            <UiButton variant="link" asChild>
              <Link to="/p/$projectId/install" params={{ projectId: project.id }} onClick={close}>
                Allowed domains
              </Link>
            </UiButton>
          </p>
        ) : (
          <p>You can’t invite reporters to this project.</p>
        )}
      </FormDialog>
    );
  }

  if (created) {
    return (
      <FormDialog
        open={open}
        onClose={close}
        title="Site link created"
        shownOnce
        actions={
          <Button data-autofocus onClick={close}>
            Done
          </Button>
        }
      >
        <CreatedSiteLink site={created.site} instance={created.instance} />
      </FormDialog>
    );
  }

  return (
    <FormDialog
      open={open}
      onClose={close}
      title="Site link for guests"
      description="A link to a page of your site that lets people comment as reporters, by name."
      actions={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form="site-link-form" pending={pending} pendingLabel="Creating…">
            Create link
          </Button>
        </>
      }
    >
      <form id="site-link-form" onSubmit={submit} noValidate className="flex flex-col gap-5">
        <TextField
          label="Page to open"
          value={page}
          onChange={(e) => setPage(e.target.value)}
          error={errors.page}
          autoComplete="off"
          spellCheck={false}
          inputMode="url"
          inputClassName="font-mono"
          maxLength={2048}
        />
        <SelectField
          label="Expires in"
          value={String(expires)}
          onChange={(e) => setExpires(Number(e.target.value))}
        >
          {SITE_EXPIRY.map((d) => (
            <option key={d} value={d}>
              {d} days
            </option>
          ))}
        </SelectField>
        <TextField
          label="Limit uses"
          description="Empty: anyone with the link, until it expires."
          type="number"
          inputMode="numeric"
          min={1}
          max={100000}
          value={limit}
          onChange={(e) => setLimit(e.target.value)}
          error={errors.limit}
          className="max-w-[200px]"
        />
        {errors.form ? (
          <Note tone="error" role="alert">
            {errors.form}
          </Note>
        ) : null}
      </form>
    </FormDialog>
  );
}

/** The created links, shown once (inside the dialog's content, so they unmount with it). */
function CreatedSiteLink({ site, instance }: { site: string; instance: string }) {
  return (
    <div className="flex flex-col gap-4">
      <CopyField label="Site link" value={site} copyLabel="Copy site link" />
      <p className="text-muted-foreground">
        Whoever opens it on your site can comment as a guest after giving a name.
      </p>
      <CopyField
        label="For people who want an account"
        value={instance}
        copyLabel="Copy invite link"
      />
      <Note tone="warn">Copy it now. It won’t be shown again.</Note>
    </div>
  );
}
