import type {
  NotificationEvent,
  NotificationSettings,
  NotificationSettingsBody,
} from "@overmark/shared/notifications";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useRef } from "react";
import { Disclosure } from "#components/disclosure";
import { Note } from "#components/note";
import { PageBody, PageFrame, PageHeader, SettingsSection } from "#components/page-header";
import { RowsSkeleton, SwitchRow } from "#components/settings-rows";
import { ErrorBlock } from "#components/states";
import { useToast } from "#components/toast";
import { Badge } from "#components/ui/badge";
import { Button } from "#components/ui/button";
import { Card, CardRows } from "#components/ui/card";
import { api } from "../api/client";
import { keys } from "../api/keys";
import { messageFor } from "../api/messages";
import { useSignedInMe } from "../api/queries/me";
import { notificationsQuery } from "../api/queries/settings";

// `/account/notifications`: the master switch row in a card, a card of switch rows per event, new
// comments per project inside that card behind "Choose projects". Each switch saves at once
// (optimistic); a failed save puts the server's values back and says so in a toast. Saves run one
// after another, so the last answer is the state the server holds.

const LINK =
  "rounded-sm font-medium text-brand underline decoration-[color-mix(in_oklch,currentColor_40%,transparent)] underline-offset-[3px] outline-hidden hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring";

const EVENTS: { event: Exclude<NotificationEvent, "new_comment">; label: string }[] = [
  { event: "reply", label: "Replies in threads you follow" },
  { event: "mention", label: "Mentions" },
  { event: "assigned", label: "Assigned to you" },
  { event: "resolved", label: "Your comments resolved" },
];

/** The settings with `body` applied, as the server will answer (for the optimistic state). */
export function applyBody(
  s: NotificationSettings,
  body: NotificationSettingsBody,
): NotificationSettings {
  const events = { ...s.events, ...(body.events ?? {}) } as NotificationSettings["events"];
  const changed = new Map((body.projects ?? []).map((p) => [p.projectId, p.newComments]));
  return {
    ...s,
    all: body.all ?? s.all,
    events,
    projects: s.projects.map((p) => {
      const own = changed.has(p.id) ? changed.get(p.id) : p.inherited ? null : p.newComments;
      return own === null || own === undefined
        ? { ...p, newComments: events.new_comment, inherited: true }
        : { ...p, newComments: own, inherited: false };
    }),
  };
}

function useSave() {
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const key = keys.notifications(me.user.id);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const queued = useRef(0);
  return (body: NotificationSettingsBody) => {
    queryClient.setQueryData<NotificationSettings>(key, (prev) =>
      prev ? applyBody(prev, body) : prev,
    );
    queued.current++;
    chain.current = chain.current.then(async () => {
      try {
        const res = await api<NotificationSettings>("PUT", "/me/notifications", { body });
        if (queued.current === 1) queryClient.setQueryData(key, res);
      } catch (e) {
        toast(`Couldn’t save. ${messageFor(e)}`);
        await queryClient.invalidateQueries({ queryKey: key });
      } finally {
        queued.current--;
      }
    });
  };
}

export function NotificationsScreen() {
  const me = useSignedInMe();
  const query = useQuery(notificationsQuery(me.user.id));
  return (
    <PageFrame>
      <PageHeader
        title="Notifications"
        description="Choose which emails you get about comments. Everything still shows in your inbox."
      />
      <PageBody>
        {query.isPending ? (
          <>
            <SettingsSection>
              <RowsSkeleton rows={[{ label: "Email notifications" }]} control="switch" />
            </SettingsSection>
            <SettingsSection title="Email me about">
              <RowsSkeleton rows={EVENTS.map((e) => ({ label: e.label }))} control="switch" />
            </SettingsSection>
          </>
        ) : query.isError ? (
          <ErrorBlock
            onRetry={() => void query.refetch()}
            error={query.error}
            retrying={query.isFetching}
          />
        ) : (
          <Settings data={query.data} />
        )}
      </PageBody>
    </PageFrame>
  );
}

function Settings({ data }: { data: NotificationSettings }) {
  const save = useSave();
  const off = !data.emailEnabled;
  const rest = off || !data.all;
  const staff = data.projects.length > 0;
  const orgs = new Set(data.projects.map((p) => p.organizationName)).size;
  return (
    <>
      {/* No section title: the switch row below is "Email notifications" (review S3). */}
      <SettingsSection
        description={
          off ? undefined : (
            <>
              Notifications go to{" "}
              <span className="font-medium break-all text-foreground">{data.email}</span>.{" "}
              <Link to="/account" className={LINK}>
                Change in Profile
              </Link>
            </>
          )
        }
      >
        {off ? (
          <Note tone="info">
            This Overmark instance doesn’t send email, so there are no notifications to set.
          </Note>
        ) : null}
        <Card>
          <SwitchRow
            label="Email notifications"
            description="Updates on comments are collected for a few minutes and sent as one email."
            checked={data.all}
            disabled={off}
            onCheckedChange={(all) => save({ all })}
          />
        </Card>
      </SettingsSection>
      <SettingsSection
        title="Email me about"
        description="Invitations, sign-in links and password emails always arrive."
      >
        <Card>
          <CardRows>
            {EVENTS.map(({ event, label }) => (
              <SwitchRow
                key={event}
                label={label}
                checked={data.events[event]}
                disabled={rest}
                onCheckedChange={(on) => save({ events: { [event]: on } })}
              />
            ))}
            {staff ? (
              <div className="flex flex-col">
                <SwitchRow
                  label="New comments on your projects"
                  description="Projects where you’re an owner, admin or moderator."
                  checked={data.events.new_comment}
                  disabled={rest}
                  onCheckedChange={(on) => save({ events: { new_comment: on } })}
                />
                <Disclosure
                  label={`Choose projects (${data.projects.length})`}
                  className="px-4 pb-2"
                  contentClassName="pt-1"
                >
                  <ul className="m-0 flex list-none flex-col divide-y divide-border rounded-md bg-muted/60 p-0">
                    {data.projects.map((p) => (
                      <li key={p.id} className="flex flex-col">
                        <SwitchRow
                          className="min-h-12 py-2"
                          label={
                            <span className="flex min-w-0 items-center gap-2">
                              <span className="name min-w-0" dir="auto" title={p.name}>
                                {p.name}
                              </span>
                              {p.inherited ? null : <Badge variant="neutral">Custom</Badge>}
                            </span>
                          }
                          description={
                            orgs > 1 || !p.inherited ? (
                              <span className="flex flex-wrap items-center gap-x-2">
                                {orgs > 1 ? <span>{p.organizationName}</span> : null}
                                {p.inherited ? null : (
                                  <Button
                                    variant="link"
                                    className="text-meta"
                                    disabled={rest}
                                    aria-label={`Use default for ${p.name}`}
                                    onClick={() =>
                                      save({ projects: [{ projectId: p.id, newComments: null }] })
                                    }
                                  >
                                    Use default
                                  </Button>
                                )}
                              </span>
                            ) : undefined
                          }
                          checked={p.newComments}
                          disabled={rest}
                          onCheckedChange={(on) =>
                            save({ projects: [{ projectId: p.id, newComments: on }] })
                          }
                        />
                      </li>
                    ))}
                  </ul>
                </Disclosure>
              </div>
            ) : null}
          </CardRows>
        </Card>
      </SettingsSection>
    </>
  );
}
