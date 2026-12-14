import { originAllowed } from "@overmark/shared/domains";
import { useQuery } from "@tanstack/react-query";
import { CircleCheck, CircleX, ExternalLink, Globe, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "#components/button";
import { CodeBlock } from "#components/copy-field";
import { Disclosure } from "#components/disclosure";
import { FieldMessage } from "#components/field-message";
import { IconButton } from "#components/icon-button";
import { Note } from "#components/note";
import { PageBody, PageFrame, PageHeader, SettingsSection } from "#components/page-header";
import { ResponsiveTable } from "#components/responsive-table";
import { ErrorBlock, NoAccess } from "#components/states";
import { TableSkeleton } from "#components/table-skeleton";
import { Time } from "#components/time";
import { useToast } from "#components/toast";
import { Badge } from "#components/ui/badge";
import { Button as UiButton } from "#components/ui/button";
import { Card, CardContent } from "#components/ui/card";
import { FieldDescription } from "#components/ui/field";
import { Input } from "#components/ui/input";
import { Label } from "#components/ui/label";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "#components/ui/table";
import { messageFor } from "../api/messages";
import { useSignedInMe } from "../api/queries/me";
import { installsQuery } from "../api/queries/settings";
import { checkDomain, MAX_ALLOWED_DOMAINS } from "../lib/domains";
import { buildSnippet, DEFAULT_HOTKEY, defaultSiteAddress, entryForOrigin } from "../lib/snippet";
import { useWriteProps } from "../shell/billing-access";
import { useProject } from "./project-context";
import { useSaveProject } from "./save";

// Install, `can.settings`: four numbered sections, each a card: allowed domains (rows plus the
// add field), the snippet in a code surface, the domain check, and where the widget was seen
// (SA7). The tab is the heading (h1 for screen readers only). Origins are text; the only link
// built from one is "Open" / "Open site with the widget", and only for an exact http(s) origin.

export function InstallScreen() {
  const { data } = useProject();
  if (!data.can.settings) return <NoAccess who={data.organizationName} />;
  return (
    <PageFrame>
      <PageHeader title="Install" titleHidden />
      <PageBody>
        <DomainsSection />
        <SnippetSection />
        <CheckSection />
        <SeenSection />
      </PageBody>
    </PageFrame>
  );
}

function DomainsSection() {
  const writeProps = useWriteProps();
  const { data } = useProject();
  const { project } = data;
  const save = useSaveProject(project.id, project.organizationId);
  const toast = useToast();
  const inputId = useId();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const write = async (next: string[], key: string, done: string) => {
    if (pending) return false;
    setPending(key);
    setFormError(null);
    try {
      await save({ allowedDomains: next });
      toast(done);
      return true;
    } catch (e) {
      setFormError(messageFor(e));
      return false;
    } finally {
      setPending(null);
    }
  };

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    const check = checkDomain(value, project.allowedDomains);
    if (!check.ok) {
      setError(check.message);
      return;
    }
    setError(null);
    if (await write([...project.allowedDomains, check.entry], "add", `Added ${check.entry}`)) {
      setValue("");
    }
  };

  return (
    <SettingsSection step={1} title="Allowed domains" description="Sites where the widget may run.">
      <Card>
        {project.allowedDomains.length === 0 ? (
          <div className="px-4 pt-4">
            <Note tone="warn">
              No domains yet: the widget runs nowhere until you add your site.
            </Note>
          </div>
        ) : (
          <ul
            ref={listRef}
            className="m-0 flex list-none flex-col divide-y divide-border border-b border-border p-0"
            aria-label="Allowed domains"
          >
            {project.allowedDomains.map((d) => (
              <li key={d} className="flex min-h-11 items-center gap-2 py-0.5 pr-2 pl-4">
                <Globe
                  size={16}
                  strokeWidth={1.5}
                  aria-hidden="true"
                  className="flex-none text-faint"
                />
                <span className="min-w-0 flex-1 font-mono text-code [overflow-wrap:anywhere]">
                  {d}
                </span>
                <IconButton
                  label={`Remove ${d}`}
                  icon={X}
                  disabled={pending !== null}
                  {...writeProps}
                  onClick={async () => {
                    if (pending) return;
                    const at = project.allowedDomains.indexOf(d);
                    const ok = await write(
                      project.allowedDomains.filter((x) => x !== d),
                      d,
                      `Removed ${d}`,
                    );
                    if (!ok) return;
                    // The focused button went with its row (review L7): focus the next row's
                    // Remove (or the previous one at the end), else the Add field.
                    requestAnimationFrame(() => {
                      const buttons =
                        listRef.current?.querySelectorAll<HTMLElement>("button") ?? [];
                      const next = buttons[Math.min(at, buttons.length - 1)];
                      (next ?? inputRef.current)?.focus();
                    });
                  }}
                />
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={add} noValidate className="flex flex-col gap-1.5 px-4 py-4">
          <Label htmlFor={inputId}>Add a domain</Label>
          <div className="flex gap-2">
            <Input
              ref={inputRef}
              id={inputId}
              className="not-placeholder-shown:font-mono"
              placeholder="shop.example.com"
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                if (error) setError(null);
              }}
              aria-invalid={error ? true : undefined}
              aria-describedby={`${inputId}-hint${error ? ` ${inputId}-error` : ""}`}
              autoComplete="off"
              spellCheck={false}
              inputMode="url"
              maxLength={300}
              disabled={project.allowedDomains.length >= MAX_ALLOWED_DOMAINS}
              {...writeProps}
            />
            <Button
              type="submit"
              variant="secondary"
              {...writeProps}
              pending={pending === "add"}
              pendingLabel="Adding…"
            >
              Add
            </Button>
          </div>
          {error ? <FieldMessage id={`${inputId}-error`}>{error}</FieldMessage> : null}
          <FieldDescription id={`${inputId}-hint`}>
            For example <span className="font-mono">shop.example.com</span>,{" "}
            <span className="font-mono">*.example.com</span> or{" "}
            <span className="font-mono">http://staging:8080</span>. Up to {MAX_ALLOWED_DOMAINS}.
          </FieldDescription>
        </form>
      </Card>
      {formError ? (
        <Note tone="error" role="alert">
          {formError}
        </Note>
      ) : null}
    </SettingsSection>
  );
}

function SnippetSection() {
  const { data } = useProject();
  const { project } = data;
  const snippet = buildSnippet(location.origin, project.publicKey, project.settings.triggers);
  return (
    <SettingsSection
      step={2}
      title="Snippet"
      description={
        <>
          Paste it before <span className="font-mono text-code">&lt;/body&gt;</span> on every page,
          or once in your site’s layout.
        </>
      }
    >
      <Card>
        <CardContent className="flex flex-col gap-3 py-4">
          <CodeBlock label="Script tag" value={snippet} copyLabel="Copy snippet" />
          {project.settings.triggers.hotkey.enabled ? (
            <p className="text-muted-foreground">
              Open it on your site with{" "}
              <span className="font-mono text-code">{project.settings.triggers.hotkey.combo}</span>.
            </p>
          ) : null}
          <Disclosure label="If your site sends a Content-Security-Policy">
            <p className="text-muted-foreground">
              Allow <span className="font-mono text-code">script-src {location.origin}</span> and{" "}
              <span className="font-mono text-code">connect-src {location.origin}</span>.
            </p>
          </Disclosure>
        </CardContent>
      </Card>
    </SettingsSection>
  );
}

type Verdict = { origin: string; allowed: boolean; entry: string | null } | { invalid: true };

function CheckSection() {
  const writeProps = useWriteProps();
  const { data } = useProject();
  const { project } = data;
  const save = useSaveProject(project.id, project.organizationId);
  const toast = useToast();
  const id = useId();
  const [address, setAddress] = useState(() => defaultSiteAddress(project.allowedDomains));
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A verdict follows the list: re-checked when the domains change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run only when the list changes.
  useEffect(() => {
    if (verdict && "origin" in verdict) {
      const allowed = originAllowed(project.allowedDomains, verdict.origin);
      setVerdict({ ...verdict, allowed });
    }
  }, [project.allowedDomains]);

  const check = (event: React.FormEvent) => {
    event.preventDefault();
    let url: URL;
    try {
      url = new URL(
        /^[a-z][a-z0-9+.-]*:/i.test(address.trim()) ? address.trim() : `https://${address.trim()}`,
      );
    } catch {
      setVerdict({ invalid: true });
      return;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      setVerdict({ invalid: true });
      return;
    }
    setVerdict({
      origin: url.origin,
      allowed: originAllowed(project.allowedDomains, url.origin),
      entry: entryForOrigin(url.origin),
    });
  };

  const addIt = async () => {
    if (!verdict || !("origin" in verdict) || !verdict.entry || adding) return;
    setAdding(true);
    setError(null);
    try {
      const next = project.allowedDomains.includes(verdict.entry)
        ? project.allowedDomains
        : [...project.allowedDomains, verdict.entry];
      await save({ allowedDomains: next });
      toast(`Added ${verdict.entry}`);
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setAdding(false);
    }
  };

  return (
    <SettingsSection
      step={3}
      title="Check"
      description="Whether a site’s address passes the allowed domains. Then open it to try the widget."
    >
      <Card>
        <CardContent className="flex flex-col gap-3 py-4">
          <form onSubmit={check} noValidate className="flex flex-col gap-1.5">
            <Label htmlFor={id}>Your site’s address</Label>
            <div className="flex gap-2">
              <Input
                id={id}
                className="not-placeholder-shown:font-mono"
                value={address}
                placeholder="https://shop.example.com"
                onChange={(e) => setAddress(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                inputMode="url"
                maxLength={2048}
              />
              <Button type="submit" variant="secondary">
                Check
              </Button>
            </div>
          </form>
          <div aria-live="polite" className="empty:hidden">
            {verdict && "invalid" in verdict ? (
              <FieldMessage>Enter an address like https://shop.example.com.</FieldMessage>
            ) : verdict ? (
              <div className="flex flex-col gap-3">
                {verdict.allowed ? (
                  <p className="flex items-start gap-2 text-ok">
                    <CircleCheck
                      size={16}
                      strokeWidth={1.5}
                      aria-hidden="true"
                      className="mt-0.5 flex-none"
                    />
                    <span>
                      <strong className="font-mono text-code font-medium">{verdict.origin}</strong>{" "}
                      is allowed.
                    </span>
                  </p>
                ) : (
                  <div className="flex flex-wrap items-center gap-3">
                    <p className="flex items-start gap-2 text-destructive">
                      <CircleX
                        size={16}
                        strokeWidth={1.5}
                        aria-hidden="true"
                        className="mt-0.5 flex-none"
                      />
                      <span>
                        <strong className="font-mono text-code font-medium">
                          {verdict.origin}
                        </strong>{" "}
                        isn’t in the allowed domains.
                      </span>
                    </p>
                    {verdict.entry ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        {...writeProps}
                        onClick={addIt}
                        pending={adding}
                        pendingLabel="Adding…"
                      >
                        Add it
                      </Button>
                    ) : null}
                  </div>
                )}
                <UiButton variant="link" asChild className="w-fit">
                  <a href={`${verdict.origin}/#overmark`} target="_blank" rel="noopener noreferrer">
                    Open site with the widget
                    <ExternalLink strokeWidth={1.5} aria-hidden="true" />
                    <span className="sr-only">(opens in a new tab)</span>
                  </a>
                </UiButton>
              </div>
            ) : null}
            {error ? (
              <Note tone="error" role="alert" className="mt-3">
                {error}
              </Note>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </SettingsSection>
  );
}

/** An origin that may become a link: exactly an http(s) origin (§8). */
function linkable(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (url.protocol === "https:" || url.protocol === "http:") && url.origin === origin;
  } catch {
    return false;
  }
}

function SeenSection() {
  const { data } = useProject();
  const me = useSignedInMe();
  const query = useQuery(installsQuery(me.user.id, data.project.id));
  const hotkey = data.project.settings.triggers.hotkey;
  // A wildcard or a bare loopback entry lets any matching origin through, as browsers report it
  // (review M2): say so, since such rows were not checked by anyone.
  const open = data.project.allowedDomains.some(
    (d) => d.startsWith("*.") || /^(?:localhost|127\.0\.0\.1|\[::1\])$/i.test(d),
  );
  return (
    <SettingsSection
      step={4}
      title="Seen on"
      description={
        open
          ? "The widget last loaded on these sites. Subdomains of a wildcard (and ports of a local address) are listed as browsers report them."
          : undefined
      }
    >
      {query.isPending ? (
        <TableSkeleton rows={1} columns={3} phoneRow={89} />
      ) : query.isError ? (
        <ErrorBlock
          onRetry={() => void query.refetch()}
          error={query.error}
          retrying={query.isFetching}
          inline
        />
      ) : query.data.length === 0 ? (
        <p className="rounded-lg bg-muted px-4 py-3 text-muted-foreground">
          Not seen yet. Open your site and press {hotkey.enabled ? hotkey.combo : DEFAULT_HOTKEY} or
          visit it with <span className="font-mono text-code">#overmark</span> at the end of the
          address.
        </p>
      ) : (
        <ResponsiveTable>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Site</TableHead>
              <TableHead scope="col">First seen</TableHead>
              <TableHead scope="col">Last seen</TableHead>
              <TableHead scope="col">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {query.data.map((i) => (
              <TableRow key={i.origin}>
                <TableCell className="sm:w-1/2 sm:max-w-0">
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="font-mono text-code [overflow-wrap:anywhere]">{i.origin}</span>
                    {i.allowed ? null : <Badge variant="warning">No longer allowed</Badge>}
                  </span>
                </TableCell>
                <TableCell
                  data-label="First seen"
                  className="whitespace-nowrap text-muted-foreground"
                >
                  <Time iso={i.firstSeenAt} />
                </TableCell>
                <TableCell
                  data-label="Last seen"
                  className="whitespace-nowrap text-muted-foreground"
                >
                  <Time iso={i.lastSeenAt} />
                </TableCell>
                <TableCell data-action="" className="w-px text-right">
                  {linkable(i.origin) ? (
                    <UiButton variant="ghost" size="sm" asChild>
                      <a href={i.origin} target="_blank" rel="noopener noreferrer">
                        Open
                        <span className="sr-only"> {i.origin} (opens in a new tab)</span>
                      </a>
                    </UiButton>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </ResponsiveTable>
      )}
    </SettingsSection>
  );
}
