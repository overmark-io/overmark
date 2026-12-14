import type { OrganizationMember, OrgMemberRemoval } from "@overmark/shared/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { LogOut, UserMinus } from "lucide-react";
import { useState } from "react";
import { Button } from "#components/button";
import { ConfirmDialog } from "#components/confirm-dialog";
import { CountsDialog } from "#components/counts-dialog";
import { SettingsSection } from "#components/page-header";
import { PersonBlock } from "#components/person-avatar";
import { ResponsiveTable } from "#components/responsive-table";
import { RowMenu } from "#components/row-menu";
import { ErrorBlock } from "#components/states";
import { TableSkeleton } from "#components/table-skeleton";
import { useToast } from "#components/toast";
import { DropdownMenuItem } from "#components/ui/dropdown-menu";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "#components/ui/table";
import { api, isFailure } from "../api/client";
import { keys } from "../api/keys";
import { messageFor } from "../api/messages";
import { useSignedInMe } from "../api/queries/me";
import { invitesQuery, orgMembersQuery } from "../api/queries/settings";
import { refreshAccessOn } from "../lib/access";
import { type CountLine, countLines } from "../lib/counts";
import { isOwnerRow, orgRoleWord } from "../lib/roles";
import { shortDate } from "../lib/time";
import { useWriteProps } from "../shell/billing-access";
import type { CurrentOrg } from "../shell/current";
import { firstLoad, InviteDialog, InvitesTable } from "./invites";

// Members and invites of an organization, `can.members`. Every member is the owner or an admin;
// the explanation is the section's description. Framed tables: avatar, name with "You" and the
// email under it, role, joined, row menu; no stat strip, seats or plan column. Removal shows what
// it took back.

export function MembersSection({ org }: { org: CurrentOrg }) {
  const writeProps = useWriteProps();
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const query = useQuery(orgMembersQuery(me.user.id, org.id));
  // Members and invites arrive together on screen, so nothing moves when one list lands (S7).
  // Only the first load waits: a retry after an error shows the table's own skeleton.
  const invites = useQuery(invitesQuery(me.user.id, "org", org.id));
  const invitesLoading = firstLoad(invites);
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<OrganizationMember | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ name: string; lines: CountLine[] } | null>(null);
  const orgName = org.name ?? "this organization";

  const self = (m: OrganizationMember) => m.userId === me.user.id;

  const remove = async () => {
    if (!removing || pending) return;
    setPending(true);
    setError(null);
    const leaving = self(removing);
    try {
      const { removed } = await api<{ removed: OrgMemberRemoval }>(
        "DELETE",
        `/organizations/${org.id}/members/${removing.userId}`,
      );
      setRemoving(null);
      if (leaving) {
        await navigate({ to: "/" });
        await queryClient.refetchQueries({ queryKey: keys.me });
        toast(`You left ${orgName}`);
        return;
      }
      queryClient.setQueryData<OrganizationMember[]>(keys.orgMembers(me.user.id, org.id), (prev) =>
        prev?.filter((m) => m.userId !== removing.userId),
      );
      void queryClient.invalidateQueries({ queryKey: keys.orgMembers(me.user.id, org.id) });
      void queryClient.invalidateQueries({ queryKey: keys.invites(me.user.id, "org", org.id) });
      const lines = countLines(removed);
      if (lines.length > 0) setResult({ name: removing.name, lines });
      else toast(`Removed ${removing.name}`);
    } catch (e) {
      refreshAccessOn(queryClient, e);
      if (isFailure(e) && e.code === "not_found") {
        void queryClient.invalidateQueries({ queryKey: keys.orgMembers(me.user.id, org.id) });
      }
      setError(messageFor(e));
    } finally {
      setPending(false);
    }
  };

  const rows = query.data ?? [];
  const loading = firstLoad(query) || invitesLoading;
  return (
    <div key={loading ? "loading" : "ready"} className="contents">
      <SettingsSection
        title="People"
        id="members-heading"
        description={`The owner and admins work on every project of ${orgName}.`}
        aside={
          <Button {...writeProps} onClick={() => setInviting(true)}>
            Invite admin
          </Button>
        }
      >
        {query.isPending ? (
          <TableSkeleton rows={2} columns={3} twoLine phoneRow={93} />
        ) : query.isError ? (
          <ErrorBlock
            onRetry={() => void query.refetch()}
            error={query.error}
            retrying={query.isFetching}
            inline
          />
        ) : rows.length === 0 ? (
          <p className="rounded-lg bg-muted px-4 py-3 text-muted-foreground">No members.</p>
        ) : (
          <ResponsiveTable>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Name</TableHead>
                <TableHead scope="col">Role</TableHead>
                <TableHead scope="col">Joined</TableHead>
                <TableHead scope="col">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((m) => (
                <TableRow key={m.userId}>
                  <TableCell className="h-[52px] sm:w-[60%] sm:max-w-0">
                    <PersonBlock name={m.name} seed={m.userId} email={m.email} you={self(m)} />
                  </TableCell>
                  <TableCell data-label="Role" className="whitespace-nowrap">
                    {orgRoleWord(m.role)?.word}
                  </TableCell>
                  <TableCell
                    data-label="Joined"
                    className="whitespace-nowrap text-muted-foreground tabular-nums"
                  >
                    {shortDate(m.createdAt)}
                  </TableCell>
                  <TableCell data-action="" className="w-px text-right">
                    {isOwnerRow(m.role) ? null : (
                      <RowMenu label={`Actions for ${m.name}`}>
                        {self(m) ? (
                          <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(m)}>
                            <LogOut strokeWidth={1.5} aria-hidden="true" />
                            Leave organization
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(m)}>
                            <UserMinus strokeWidth={1.5} aria-hidden="true" />
                            Remove
                          </DropdownMenuItem>
                        )}
                      </RowMenu>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </ResponsiveTable>
        )}
      </SettingsSection>
      {loading ? (
        <SettingsSection title="Invites">
          <TableSkeleton rows={1} columns={6} phoneRow={129} />
        </SettingsSection>
      ) : (
        <InvitesTable scope={{ kind: "org", orgId: org.id }} canRevoke query={invites} />
      )}
      <InviteDialog
        open={inviting}
        onClose={() => setInviting(false)}
        scope={{ kind: "org", orgId: org.id }}
        scopeName={org.name}
      />
      <ConfirmDialog
        open={removing !== null}
        onClose={() => {
          setRemoving(null);
          setError(null);
        }}
        title={removing && self(removing) ? `Leave ${orgName}?` : `Remove ${removing?.name ?? ""}?`}
        confirmLabel={removing && self(removing) ? "Leave organization" : "Remove member"}
        onConfirm={remove}
        pending={pending}
        error={error}
      >
        {removing && self(removing) ? (
          <p>
            You lose access to every project of <strong dir="auto">{orgName}</strong>. Invites you
            made here are revoked.
          </p>
        ) : (
          <p>
            Remove <strong dir="auto">{removing?.name}</strong> from{" "}
            <strong dir="auto">{orgName}</strong>? They lose access to every project here, and the
            invites they made are revoked.
          </p>
        )}
      </ConfirmDialog>
      <CountsDialog
        open={result !== null}
        onClose={() => setResult(null)}
        title="Member removed"
        lead={
          <>
            Removed <strong dir="auto">{result?.name}</strong>.
          </>
        }
        lines={result?.lines ?? []}
        links={{
          members: org.can?.members ? org.id : undefined,
          apiKeys: org.can?.apiKeys ? org.id : undefined,
        }}
      />
    </div>
  );
}
