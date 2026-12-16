import type { InstanceOrganization } from "@overmark/shared/types";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { Button } from "#components/button";
import { FormDialog } from "#components/form-dialog";
import { Note } from "#components/note";
import { ResponsiveTable } from "#components/responsive-table";
import { TextField } from "#components/text-field";
import { useToast } from "#components/toast";
import { Badge } from "#components/ui/badge";
import { NativeSelect } from "#components/ui/native-select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "#components/ui/table";
import { fileSize } from "#lib/bytes";
import { shortDate } from "#lib/time";
import { api, isFailure } from "../api/client";
import { messageFor } from "../api/messages";
import { signOut } from "../session";

const status = { trialing: "Trial", active: "Active", past_due: "Payment due", ended: "Ended" };
const plans = { trial: "Trial", agency: "Agency", studio: "Studio", free: "None" };
function deletable(org: InstanceOrganization) {
  return !!org.billing?.deleteAfter && Date.parse(org.billing.deleteAfter) <= Date.now();
}
export function Plans({ orgs }: { orgs: InstanceOrganization[] }) {
  const [filter, setFilter] = useState("");
  const [target, setTarget] = useState<InstanceOrganization | null>(null);
  const rows = orgs.filter(
    (o) =>
      !filter ||
      o.billing?.status === filter ||
      o.billing?.reason === filter ||
      (filter === "delete" && deletable(o)),
  );
  return (
    <>
      <NativeSelect
        aria-label="Filter by status"
        className="sm:w-[200px]"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      >
        <option value="">All statuses</option>
        {Object.entries(status).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
        <option value="suspended">Suspended</option>
        <option value="delete">May be deleted</option>
      </NativeSelect>
      {!rows.length ? (
        <p role="status">No organizations have this status.</p>
      ) : (
        <ResponsiveTable className="tabular-nums">
          <TableHeader>
            <TableRow>
              {[
                "Organization",
                "Plan",
                "Status",
                "Trial or period end",
                "Payer",
                "Usage",
                "Actions",
              ].map((h) => (
                <TableHead scope="col" key={h}>
                  {h}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((o) => {
              const b = o.billing;
              const end = b?.currentPeriodEnd ?? b?.trialEndsAt;
              return (
                <TableRow key={o.id} className="fine:hover:bg-muted">
                  <TableCell className="sm:w-1/5 sm:max-w-0">
                    <Link
                      className="name block text-control hover:underline"
                      to="/o/$orgId/projects"
                      params={{ orgId: o.id }}
                    >
                      {o.name}
                    </Link>
                    <span className="text-meta text-muted-foreground">
                      {o.memberCount} {o.memberCount === 1 ? "member" : "members"}
                    </span>
                  </TableCell>
                  <TableCell data-label="Plan">
                    {b ? plans[b.plan] : "Pending"}
                    {b?.overrideUntil && (
                      <span className="block text-meta text-muted-foreground">
                        Free until {shortDate(b.overrideUntil)}
                      </span>
                    )}
                  </TableCell>
                  <TableCell data-label="Status">
                    <div className="flex flex-wrap gap-1">
                      {b && (
                        <Badge variant={b.access === "read_only" ? "warning" : "neutral"}>
                          {b.reason === "suspended"
                            ? "Suspended"
                            : b.overrideUntil
                              ? "Complimentary"
                              : status[b.status]}
                        </Badge>
                      )}
                      {deletable(o) && <Badge variant="destructive">May be deleted</Badge>}
                    </div>
                  </TableCell>
                  <TableCell data-label="Period end">{end ? shortDate(end) : "—"}</TableCell>
                  <TableCell data-label="Payer" className="sm:max-w-28">
                    <span className="name block">{b?.payer ?? "—"}</span>
                  </TableCell>
                  <TableCell data-label="Usage">
                    {o.projectCount} {o.projectCount === 1 ? "project" : "projects"}{" "}
                    <span className="block text-meta text-muted-foreground">
                      {b ? fileSize(b.storageBytes) : "—"}
                    </span>
                  </TableCell>
                  <TableCell data-label="Actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={`Manage ${o.name}`}
                      onClick={() => setTarget(o)}
                    >
                      Manage
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </ResponsiveTable>
      )}
      {target && <Adjust org={target} close={() => setTarget(null)} />}
    </>
  );
}
function Adjust({ org, close }: { org: InstanceOrganization; close: () => void }) {
  const client = useQueryClient();
  const toast = useToast();
  const [action, setAction] = useState("complimentary");
  const [plan, setPlan] = useState("studio");
  const [date, setDate] = useState("");
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [fresh, setFresh] = useState(false);
  const dated = action === "complimentary" || action === "extend";
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending || !note.trim()) return;
    const end = new Date(`${date}T23:59:59Z`);
    if (
      dated &&
      (!(end.getTime() > Date.now()) ||
        (action === "extend" &&
          org.billing?.trialEndsAt &&
          end <= new Date(org.billing.trialEndsAt)))
    ) {
      setError("Choose a future date after the current end date.");
      return;
    }
    setPending(true);
    setError("");
    try {
      await api("PATCH", `/instance/organizations/${org.id}/billing`, {
        body: {
          action,
          note: note.trim(),
          ...(dated ? { until: end.toISOString() } : {}),
          ...(action === "complimentary" ? { plan } : {}),
        },
      });
      await client.invalidateQueries({
        predicate: (q) =>
          ["instanceOrgs", "access", "billing", "audit"].includes(String(q.queryKey[1])),
      });
      toast("Billing updated");
      close();
    } catch (err) {
      setFresh(isFailure(err) && err.code === "fresh_session_required");
      setError(messageFor(err));
    } finally {
      setPending(false);
    }
  }
  return (
    <FormDialog
      open
      title={`Manage ${org.name}`}
      description="Changes apply immediately. They don’t cancel a paid subscription or stop charges."
      onClose={close}
      actions={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          {fresh ? (
            <Button onClick={() => void signOut({ next: "/admin/organizations" })}>
              Sign in again
            </Button>
          ) : (
            <Button type="submit" form="adjust" disabled={!note.trim()} pending={pending}>
              Confirm change
            </Button>
          )}
        </>
      }
    >
      <form id="adjust" className="flex flex-col gap-4" onSubmit={submit}>
        <label htmlFor="adjust-action" className="flex flex-col gap-1.5 text-control">
          Action
          <NativeSelect
            id="adjust-action"
            value={action}
            onChange={(e) => {
              setAction(e.target.value);
              setError("");
            }}
          >
            <option value="complimentary">Grant complimentary plan</option>
            {org.billing?.canExtend && <option value="extend">Extend trial</option>}
            {org.billing?.reason === "suspended" ? (
              <option value="resume">Lift suspension</option>
            ) : (
              <option value="suspend">Suspend organization</option>
            )}
          </NativeSelect>
        </label>
        {action === "complimentary" && (
          <label htmlFor="adjust-plan" className="flex flex-col gap-1.5 text-control">
            Plan
            <NativeSelect id="adjust-plan" value={plan} onChange={(e) => setPlan(e.target.value)}>
              <option value="studio">Studio</option>
              <option value="agency">Agency</option>
            </NativeSelect>
          </label>
        )}
        {dated && (
          <TextField
            type="date"
            label="Through (UTC)"
            required
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        )}
        <TextField
          label="Reason"
          description="Required. Organization admins can read this in their audit log."
          autoComplete="off"
          required
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        {error && (
          <Note role="alert" tone="error">
            {error}
          </Note>
        )}
      </form>
    </FormDialog>
  );
}
