import type {
  DashboardSession,
  MeSessionsResponse,
  WidgetSessionSummary,
} from "@overmark/shared/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Globe, Laptop, LogOut, Smartphone, Tablet, Terminal } from "lucide-react";
import { useState } from "react";
import { Button } from "#components/button";
import { ConfirmDialog } from "#components/confirm-dialog";
import { PageBody, PageFrame, PageHeader, SettingsSection } from "#components/page-header";
import { ErrorBlock, Skeleton } from "#components/states";
import { Time } from "#components/time";
import { useToast } from "#components/toast";
import { Badge } from "#components/ui/badge";
import { Card } from "#components/ui/card";
import * as authApi from "../api/auth";
import { api, isFailure } from "../api/client";
import { keys } from "../api/keys";
import { messageFor } from "../api/messages";
import { sessionsQuery, useSignedInMe } from "../api/queries/me";
import { describeUserAgent, displayAddress } from "../lib/ua";

// `/account/sessions`: dashboard sign-ins and widget sign-ins on sites, as rows in cards (device
// tile, name, "This device", one meta line, Sign out on the right). Addresses, user agents and
// origins are text.

type Pending =
  | { kind: "session"; row: DashboardSession }
  | { kind: "widget"; row: WidgetSessionSummary }
  | { kind: "others" };

/** A laptop or a phone for the device's tile. */
function DeviceIcon({ ua }: { ua: string | null }) {
  const phone = ua !== null && /\b(iPhone|iPod|Android.*Mobile|Mobile Safari)\b/.test(ua);
  const tablet = ua !== null && !phone && /\b(iPad|Android)\b/.test(ua);
  const script = ua !== null && /\bnode\b|\bundici\b|\bcurl\//i.test(ua);
  const Icon = script ? Terminal : phone ? Smartphone : tablet ? Tablet : Laptop;
  return <Icon size={16} strokeWidth={1.5} />;
}

function Tile({ children }: { children: React.ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-8 flex-none items-center justify-center rounded-md bg-background text-muted-foreground shadow-1"
    >
      {children}
    </span>
  );
}

/** One session row: a tile, a 13/500 title with badges, one meta line, an action on the right. */
function SessionRow({
  tile,
  title,
  badge,
  meta,
  action,
}: {
  tile: React.ReactNode;
  title: React.ReactNode;
  badge?: React.ReactNode;
  meta: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <li className="flex min-h-15 items-center gap-3 px-4 py-3">
      <Tile>{tile}</Tile>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="name min-w-0 text-control">{title}</span>
          {badge}
        </span>
        <span className="min-w-0 text-meta text-muted-foreground [overflow-wrap:anywhere]">
          {meta}
        </span>
      </div>
      {action ? <div className="flex-none">{action}</div> : null}
    </li>
  );
}

function Dot() {
  return (
    <span aria-hidden="true" className="text-faint">
      {" · "}
    </span>
  );
}

function DevicesList({
  rows,
  onSignOut,
}: {
  rows: DashboardSession[];
  onSignOut: (row: DashboardSession) => void;
}) {
  return (
    <Card>
      <ul aria-label="Devices" className="m-0 flex list-none flex-col divide-y divide-border p-0">
        {rows.map((s) => {
          const address = displayAddress(s.ipAddress);
          return (
            <SessionRow
              key={s.id}
              tile={<DeviceIcon ua={s.userAgent} />}
              title={<span title={s.userAgent ?? undefined}>{describeUserAgent(s.userAgent)}</span>}
              badge={s.current ? <Badge variant="success">This device</Badge> : null}
              meta={
                <>
                  {/* No "—" for a missing address: the part is left out (subtraction list). */}
                  {address ? (
                    <>
                      <span className="tabular-nums">{address}</span>
                      <Dot />
                    </>
                  ) : null}
                  Last active <Time iso={s.updatedAt} />
                </>
              }
              action={
                s.current ? null : (
                  <Button variant="ghost" size="sm" onClick={() => onSignOut(s)}>
                    Sign out
                  </Button>
                )
              }
            />
          );
        })}
      </ul>
    </Card>
  );
}

function SitesList({
  rows,
  onSignOut,
}: {
  rows: WidgetSessionSummary[];
  onSignOut: (row: WidgetSessionSummary) => void;
}) {
  return (
    <Card>
      <ul aria-label="Sites" className="m-0 flex list-none flex-col divide-y divide-border p-0">
        {rows.map((w) => (
          <SessionRow
            key={w.id}
            tile={<Globe size={16} strokeWidth={1.5} />}
            title={
              <span dir="auto" title={w.project.name}>
                {w.project.name}
              </span>
            }
            meta={
              <>
                <span className="font-mono">{w.origin}</span>
                <Dot />
                Last used <Time iso={w.lastSeenAt} />
                <Dot />
                Expires <Time iso={w.expiresAt} />
              </>
            }
            action={
              <Button variant="ghost" size="sm" onClick={() => onSignOut(w)}>
                Sign out
              </Button>
            }
          />
        ))}
      </ul>
    </Card>
  );
}

export function SessionsScreen() {
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const query = useQuery(sessionsQuery(me.user.id));
  const [pending, setPending] = useState<Pending | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setPending(null);
    setError(null);
  };

  const confirm = async () => {
    if (!pending || working) return;
    setWorking(true);
    setError(null);
    try {
      if (pending.kind === "others") {
        await authApi.revokeOtherSessions();
        toast("Signed out of other devices");
      } else if (pending.kind === "session") {
        await api("DELETE", `/me/sessions/${pending.row.id}`);
        // Its widget sessions went with it.
        queryClient.setQueryData<MeSessionsResponse>(keys.sessions(me.user.id), (prev) =>
          prev
            ? {
                sessions: prev.sessions.filter((s) => s.id !== pending.row.id),
                widgetSessions: prev.widgetSessions.filter(
                  (w) => w.dashboardSessionId !== pending.row.id,
                ),
              }
            : prev,
        );
        toast("Device signed out");
      } else {
        await api("DELETE", `/me/widget-sessions/${pending.row.id}`);
        queryClient.setQueryData<MeSessionsResponse>(keys.sessions(me.user.id), (prev) =>
          prev
            ? {
                ...prev,
                widgetSessions: prev.widgetSessions.filter((w) => w.id !== pending.row.id),
              }
            : prev,
        );
        toast("Signed out of the site");
      }
      await queryClient.invalidateQueries({ queryKey: keys.sessions(me.user.id) });
      close();
    } catch (e) {
      if (isFailure(e) && e.code === "not_found") {
        await queryClient.invalidateQueries({ queryKey: keys.sessions(me.user.id) });
        close();
        return;
      }
      setError(messageFor(e));
    } finally {
      setWorking(false);
    }
  };

  const others = query.data?.sessions.filter((s) => !s.current) ?? [];
  return (
    <PageFrame>
      <PageHeader
        title="Sessions"
        description="Where you’re signed in. Sign out anything you don’t recognise."
      />
      {query.isPending ? (
        <PageBody width="table">
          {/* Shaped like the devices section: heading, line, and 60 px rows (code review S7). */}
          <div className="flex flex-col gap-3" aria-busy="true">
            <span className="sr-only">Loading</span>
            <div className="flex flex-col gap-0.5">
              <h2 className="text-heading">Devices</h2>
              <p className="text-body text-muted-foreground">
                Browsers where you’re signed in to this dashboard.
              </p>
            </div>
            <Card>
              <div className="flex flex-col divide-y divide-border">
                {["a", "b"].map((k) => (
                  <div key={k} className="flex min-h-15 items-center gap-3 px-4 py-3">
                    <Skeleton className="size-8 flex-none rounded-md" />
                    <div className="flex flex-1 flex-col gap-1">
                      <Skeleton className="h-4 w-40" />
                      <Skeleton className="h-3 w-56 max-w-full" />
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        </PageBody>
      ) : query.isError ? (
        <ErrorBlock
          onRetry={() => void query.refetch()}
          error={query.error}
          retrying={query.isFetching}
        />
      ) : (
        <PageBody width="table">
          <SettingsSection
            title="Devices"
            id="devices"
            description="Browsers where you’re signed in to this dashboard."
            aside={
              others.length > 0 ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setPending({ kind: "others" })}
                >
                  <LogOut strokeWidth={1.5} aria-hidden="true" />
                  Sign out of all other devices
                </Button>
              ) : null
            }
          >
            <DevicesList
              rows={query.data.sessions}
              onSignOut={(row) => setPending({ kind: "session", row })}
            />
          </SettingsSection>
          <SettingsSection
            title="Sites"
            id="sites"
            description="Sites where you signed in to comment with the widget. They end when you sign out of the device that approved them."
          >
            {/* An empty list inside a populated screen is one line (S12). */}
            {query.data.widgetSessions.length === 0 ? (
              <p className="rounded-lg bg-muted px-4 py-3 text-muted-foreground">
                You haven’t signed in to the widget on any site.
              </p>
            ) : (
              <SitesList
                rows={query.data.widgetSessions}
                onSignOut={(row) => setPending({ kind: "widget", row })}
              />
            )}
          </SettingsSection>
        </PageBody>
      )}
      <ConfirmDialog
        open={pending !== null}
        onClose={close}
        title={
          pending?.kind === "others"
            ? "Sign out of all other devices?"
            : pending?.kind === "widget"
              ? "Sign out of this site?"
              : "Sign out this device?"
        }
        confirmLabel={pending?.kind === "others" ? "Sign out other devices" : "Sign out"}
        onConfirm={confirm}
        pending={working}
        error={error}
      >
        {pending?.kind === "others" ? (
          <p>
            Every other browser signed in to this dashboard is signed out, and so is the widget on
            sites they approved.
          </p>
        ) : pending?.kind === "widget" ? (
          <p>
            The widget on{" "}
            <span className="font-mono text-code [overflow-wrap:anywhere]">
              {pending.row.origin}
            </span>{" "}
            asks you to sign in again.
          </p>
        ) : pending?.kind === "session" ? (
          <p>
            {describeUserAgent(pending.row.userAgent)} is signed out, and so is the widget on the
            sites it approved.
          </p>
        ) : null}
      </ConfirmDialog>
    </PageFrame>
  );
}
