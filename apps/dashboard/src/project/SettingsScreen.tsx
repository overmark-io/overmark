import type { ProjectSettings } from "@overmark/shared/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "#components/button";
import { ConfirmDialog } from "#components/confirm-dialog";
import { FieldMessage } from "#components/field-message";
import { Note } from "#components/note";
import { PageBody, PageFrame, PageHeader, SettingsSection } from "#components/page-header";
import { DangerRow, DangerZone, DirtyFooter, FieldRow, SwitchRow } from "#components/settings-rows";
import { NoAccess } from "#components/states";
import { useToast } from "#components/toast";
import { Card, CardRows } from "#components/ui/card";
import { ChoiceCard, ChoiceCards } from "#components/ui/choice-card";
import { FieldDescription } from "#components/ui/field";
import { Input } from "#components/ui/input";
import { Kbd } from "#components/ui/kbd";
import { api } from "../api/client";
import { keys } from "../api/keys";
import { messageFor } from "../api/messages";
import { useSignedInMe } from "../api/queries/me";
import { storageStateQuery } from "../api/queries/settings";
import { refreshAccessOn } from "../lib/access";
import { useForm } from "../lib/form";
import { comboFromEvent, displayCombo } from "../lib/hotkey";
import { projectNameSchema } from "../lib/schemas";
import { DEFAULT_HOTKEY } from "../lib/snippet";
import { BrandingEditor } from "../org/Branding";
import { useWriteProps } from "../shell/billing-access";
import { useProject } from "./project-context";
import { useSaveProject } from "./save";

// Project settings, `can.settings`: the name in a card row, "Who can comment" and "What reporters
// see" as choice cards, switch rows in cards, branding, and the danger zone. The tab is the
// heading (h1 for screen readers only). The name saves with Save and Cancel shown once it
// changed; radios, checkboxes, switches and the shortcut save on change, each part on its own
// (`PATCH { settings: <changed part> }`), say "Saved" and roll back with an error under the
// section on failure. Branding with `can.branding`, delete with `can.delete`.

export function SettingsScreen() {
  const { data } = useProject();
  if (!data.can.settings) return <NoAccess who={data.organizationName} />;
  return (
    <PageFrame>
      <PageHeader title="Settings" titleHidden />
      <PageBody>
        <NameSection />
        <AccessSection />
        <VisibilitySection />
        <TriggersSection />
        <CaptureSection />
        {data.can.branding ? (
          <BrandingEditor scope={{ kind: "project", id: data.project.id }} title="Branding" />
        ) : null}
        {data.can.delete ? (
          <DangerZone>
            <DeleteRow />
          </DangerZone>
        ) : null}
      </PageBody>
    </PageFrame>
  );
}

function NameSection() {
  const writeProps = useWriteProps();
  const { data } = useProject();
  const save = useSaveProject(data.project.id, data.project.organizationId);
  const toast = useToast();
  const form = useForm({
    schema: projectNameSchema,
    initial: { name: data.project.name },
    submit: async ({ name }) => {
      const res = await save({ name });
      form.reset({ name: res.project.name });
      toast("Changes saved");
    },
  });
  return (
    <SettingsSection title="Project">
      <form onSubmit={form.onSubmit} noValidate>
        <Card>
          <FieldRow
            label="Name"
            description="How the project appears in the dashboard and in emails."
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
                autoComplete="off"
                maxLength={200}
              />
            )}
          </FieldRow>
          {form.formError ? (
            <div className="border-t border-border px-4 py-3">
              <Note tone="error" role="alert">
                {form.formError}
              </Note>
            </div>
          ) : null}
          <DirtyFooter
            dirty={form.values.name.trim() !== data.project.name}
            pending={form.submitting}
            onCancel={() => form.reset({ name: data.project.name })}
          />
        </Card>
      </form>
    </SettingsSection>
  );
}

/**
 * One section's part of the settings, saved as soon as it changes (S13). Changes made while a
 * save is on its way are not dropped: the latest value is sent once that save returns. The shown
 * value follows the saved one; a refused save puts the saved value back and says why.
 */
function useAutoSave<T>(read: (s: ProjectSettings) => T, toBody: (v: T) => object) {
  const { data } = useProject();
  const save = useSaveProject(data.project.id, data.project.organizationId);
  const toast = useToast();
  const stored = read(data.project.settings);
  const storedJson = JSON.stringify(stored);
  const [value, setValue] = useState<T>(stored);
  const [error, setError] = useState<string | null>(null);
  const wanted = useRef<T | null>(null);
  const running = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the saved value only.
  useEffect(() => {
    if (!running.current) setValue(stored);
  }, [storedJson]);
  const change = async (next: T) => {
    setValue(next);
    setError(null);
    wanted.current = next;
    if (running.current) return;
    running.current = true;
    try {
      while (wanted.current !== null) {
        const sending = wanted.current;
        wanted.current = null;
        const res = await save({ settings: toBody(sending) as Record<string, unknown> });
        if (wanted.current === null) setValue(read(res.project.settings));
      }
      toast("Saved");
    } catch (e) {
      wanted.current = null;
      setValue(read(data.project.settings));
      setError(messageFor(e));
    } finally {
      running.current = false;
    }
  };
  return { value, change, error };
}

function SaveError({ error }: { error: string | null }) {
  return error ? (
    <Note tone="error" role="alert">
      {error}
    </Note>
  ) : null;
}

function AccessSection() {
  const writeProps = useWriteProps();
  const id = useId();
  const part = useAutoSave(
    (s) => s.access,
    (access) => ({ access }),
  );
  return (
    <SettingsSection title="Who can comment">
      <ChoiceCards
        {...writeProps}
        aria-label="Who can comment"
        value={part.value.whoCanComment}
        onValueChange={(v) =>
          void part.change({ ...part.value, whoCanComment: v as typeof part.value.whoCanComment })
        }
      >
        <ChoiceCard
          value="invited"
          aria-label="Invited people only"
          aria-describedby={`${id}-invited`}
          title="Invited people only"
          description={<span id={`${id}-invited`}>People need an invite to comment.</span>}
        />
        <ChoiceCard
          value="anyone"
          aria-label="Anyone who visits the site (asks for a name)"
          aria-describedby={`${id}-anyone`}
          title="Anyone who visits the site (asks for a name)"
          description={
            <span id={`${id}-anyone`}>Visitors comment as guests after giving a name.</span>
          }
        />
      </ChoiceCards>
      {/* No captcha provider exists yet: the switch only shows to turn an existing one off. */}
      {part.value.whoCanComment === "anyone" && part.value.captcha ? (
        <Card>
          <SwitchRow
            {...writeProps}
            label="Require a captcha"
            description="No captcha provider is available yet, so new visitors can’t comment. Turn this off to let them."
            checked={part.value.captcha}
            onCheckedChange={(c) => void part.change({ ...part.value, captcha: c })}
          />
        </Card>
      ) : null}
      <SaveError error={part.error} />
    </SettingsSection>
  );
}

type Visibility = "all" | "own" | "default";

function VisibilitySection() {
  const writeProps = useWriteProps();
  const id = useId();
  const { data } = useProject();
  const part = useAutoSave<Visibility>(
    (s) => s.reporterVisibility ?? "default",
    (v) => ({ reporterVisibility: v === "default" ? null : v }),
  );
  const s = data.project.settings;
  const resolved = s.reporterVisibility ?? (s.access.whoCanComment === "invited" ? "all" : "own");
  const defaultLabel = `Default (now: ${resolved === "all" ? "all comments" : "their own and mentions"})`;
  return (
    <SettingsSection title="What reporters see">
      <ChoiceCards
        {...writeProps}
        aria-label="What reporters see"
        value={part.value}
        onValueChange={(v) => void part.change(v as Visibility)}
        className="sm:grid-flow-row sm:grid-cols-3"
      >
        <ChoiceCard
          value="all"
          aria-label="All comments on the project"
          title="All comments on the project"
        />
        <ChoiceCard
          value="own"
          aria-label="Only their own and threads they’re mentioned in"
          title="Only their own and threads they’re mentioned in"
        />
        <ChoiceCard
          value="default"
          // What "default" means right now, in its own label (subtraction list).
          aria-label={defaultLabel}
          aria-describedby={`${id}-default`}
          title={defaultLabel}
          description={
            <span id={`${id}-default`}>
              All comments when only invited people comment; their own when anyone can.
            </span>
          }
        />
      </ChoiceCards>
      <SaveError error={part.error} />
    </SettingsSection>
  );
}

function TriggersSection() {
  const writeProps = useWriteProps();
  const part = useAutoSave(
    (s) => s.triggers,
    (triggers) => ({ triggers }),
  );
  const t = part.value;
  const set = (patch: Partial<typeof t>) => void part.change({ ...t, ...patch });
  return (
    <SettingsSection title="How the widget opens">
      <Card>
        <CardRows>
          <SwitchRow
            {...writeProps}
            label="Keyboard shortcut"
            description="Visitors open the widget with a key combination."
            checked={t.hotkey.enabled}
            onCheckedChange={(enabled) => set({ hotkey: { ...t.hotkey, enabled } })}
          />
          {t.hotkey.enabled ? (
            <HotkeyRecorder
              value={t.hotkey.combo}
              onChange={(combo) => set({ hotkey: { ...t.hotkey, combo } })}
            />
          ) : null}
          <SwitchRow
            {...writeProps}
            label="Invite links open it"
            checked={t.inviteLink}
            onCheckedChange={(inviteLink) => set({ inviteLink })}
          />
          <SwitchRow
            {...writeProps}
            label="Returning people see it automatically"
            checked={t.storedSession}
            onCheckedChange={(storedSession) => set({ storedSession })}
          />
          <SwitchRow
            {...writeProps}
            label={
              <>
                Elements with <span className="font-mono text-code">data-overmark-open</span> and
                links to <span className="font-mono text-code">#overmark</span> open it
              </>
            }
            checked={t.element}
            onCheckedChange={(element) => set({ element })}
          />
          <SwitchRow
            {...writeProps}
            label="Floating button on every page"
            description="Every visitor’s browser then downloads the widget, about 51 kB, in the background."
            checked={t.floatingButton}
            onCheckedChange={(floatingButton) => set({ floatingButton })}
          />
          <SwitchRow
            {...writeProps}
            label={
              <>
                JavaScript API (<span className="font-mono text-code">Overmark.open()</span>)
              </>
            }
            checked={t.jsApi}
            onCheckedChange={(jsApi) => set({ jsApi })}
          />
        </CardRows>
      </Card>
      <SaveError error={part.error} />
    </SettingsSection>
  );
}

/**
 * What the widget captures with a comment (screenshots design §7.5): screenshots, whether form
 * fields are hidden in them, and console errors. A note says so when the instance cannot store
 * screenshots at all; the instance admin gets a link to where that is set.
 */
function CaptureSection() {
  const writeProps = useWriteProps();
  const me = useSignedInMe();
  const storage = useQuery(storageStateQuery);
  const part = useAutoSave(
    (s) => s.capture,
    (capture) => ({ capture }),
  );
  const c = part.value;
  const set = (patch: Partial<typeof c>) => void part.change({ ...c, ...patch });
  const storageDown = storage.data !== undefined && storage.data !== "ok";
  return (
    <SettingsSection title="What the widget captures">
      <Card>
        <CardRows>
          <SwitchRow
            {...writeProps}
            label="Screenshots"
            description="A picture of what the reporter saw, taken when they pick an element. Reporters can remove it before sending."
            checked={c.screenshots}
            onCheckedChange={(screenshots) => set({ screenshots })}
          />
          {storageDown ? (
            <div className="px-4 py-3">
              <Note tone="warn">
                {storage.data === "off"
                  ? "Storage is off on this instance, so no screenshots are taken."
                  : "Storage isn’t working on this instance, so no screenshots are taken until it is."}
                {me.isInstanceAdmin ? (
                  <>
                    {" "}
                    <Link
                      to="/admin/$section"
                      params={{ section: "settings" }}
                      className="rounded-sm font-medium text-brand underline decoration-[color-mix(in_oklch,currentColor_40%,transparent)] underline-offset-[3px] outline-hidden hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Instance settings
                    </Link>
                  </>
                ) : null}
              </Note>
            </div>
          ) : null}
          <SwitchRow
            {...writeProps}
            label="Hide form fields in screenshots"
            description="Passwords are always hidden. Turn this off to show what people typed in other fields."
            checked={c.maskInputs}
            disabled={writeProps.disabled || !c.screenshots}
            onCheckedChange={(maskInputs) => set({ maskInputs })}
            className="sm:pl-8"
          />
          <SwitchRow
            {...writeProps}
            label="Console errors"
            description="Recent errors and warnings from the page’s console. Everyone who can see the comment sees them."
            checked={c.console}
            onCheckedChange={(console) => set({ console })}
          />
        </CardRows>
      </Card>
      <SaveError error={part.error} />
    </SettingsSection>
  );
}

const apple = () =>
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

function HotkeyRecorder({ value, onChange }: { value: string; onChange: (combo: string) => void }) {
  const writeProps = useWriteProps();
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!listening) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
        setListening(false);
        setError(null);
        return;
      }
      if (event.key === "Tab") {
        setListening(false);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const r = comboFromEvent(event);
      if (r.ok) {
        onChange(r.combo);
        setError(null);
        setListening(false);
      } else if (r.reason === "modifier") {
        setError("Add at least one of Ctrl, Alt, Shift or ⌘.");
      } else if (r.reason === "key") {
        setError("Use a letter or a digit with Ctrl, Alt, Shift or ⌘.");
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [listening, onChange]);

  return (
    <div className="flex flex-col gap-1.5 px-4 py-3 sm:pl-8">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-control">Shortcut</span>
        <Kbd aria-live="polite" className="h-6 px-1.5">
          {listening ? "Press keys…" : displayCombo(value, apple())}
        </Kbd>
        <Button
          {...writeProps}
          ref={button}
          variant="secondary"
          size="sm"
          onClick={() => {
            setError(null);
            setListening((l) => !l);
          }}
          aria-pressed={listening}
        >
          {listening ? "Cancel" : "Change"}
        </Button>
        {value !== DEFAULT_HOTKEY && !listening ? (
          <Button
            {...writeProps}
            variant="ghost"
            size="sm"
            onClick={() => onChange(DEFAULT_HOTKEY)}
          >
            Use {DEFAULT_HOTKEY}
          </Button>
        ) : null}
      </div>
      {listening ? (
        <FieldDescription>
          Press the new combination, or Escape to keep the current one.
        </FieldDescription>
      ) : null}
      {error ? (
        <div role="alert">
          <FieldMessage>{error}</FieldMessage>
        </div>
      ) : null}
    </div>
  );
}

function DeleteRow() {
  const { data } = useProject();
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { project } = data;

  const remove = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await api("DELETE", `/projects/${project.id}`);
      setOpen(false);
      await navigate({ to: "/o/$orgId/projects", params: { orgId: project.organizationId } });
      queryClient.removeQueries({ queryKey: keys.project(me.user.id, project.id) });
      void queryClient.invalidateQueries({
        queryKey: keys.projects(me.user.id, project.organizationId),
      });
      void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[1] === "access" });
      void queryClient.invalidateQueries({ queryKey: keys.me });
      toast(`Deleted ${project.name}`);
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
        title="Delete project"
        description="Deletes its comments, invites and guests. The widget stops working on its sites. This can’t be undone."
        action={
          <Button variant="destructive" onClick={() => setOpen(true)}>
            Delete project…
          </Button>
        }
      />
      <ConfirmDialog
        open={open}
        onClose={() => {
          setOpen(false);
          setError(null);
        }}
        title={`Delete ${project.name}?`}
        confirmLabel="Delete project"
        onConfirm={remove}
        pending={pending}
        error={error}
        typeToConfirm={project.name}
      >
        <p>
          <strong dir="auto">{project.name}</strong> and all its comments, invites and guests are
          deleted for everyone. This can’t be undone.
        </p>
      </ConfirmDialog>
    </>
  );
}
