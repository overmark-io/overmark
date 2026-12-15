import { CHECKOUT_CONSENT, CHECKOUT_CONSENT_HELP, CLOUD_TERMS_URL } from "@overmark/shared";
import type { BillingInfo, Plan } from "@overmark/shared/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "#components/button";
import { CheckboxField } from "#components/checkbox-field";
import { FormDialog } from "#components/form-dialog";
import { Note } from "#components/note";
import { SettingsSection } from "#components/page-header";
import { RowsSkeleton } from "#components/settings-rows";
import { ErrorBlock } from "#components/states";
import { Badge } from "#components/ui/badge";
import { Card, CardRows } from "#components/ui/card";
import { ChoiceCard, ChoiceCards } from "#components/ui/choice-card";
import { SettingsRow } from "#components/ui/settings-row";
import { ToggleGroup, ToggleGroupItem } from "#components/ui/toggle-group";
import { planHint } from "#lib/plan-hint";
import { api, isFailure } from "../api/client";
import { messageFor } from "../api/messages";
import { useInstance, useSignedInMe } from "../api/queries/me";
import { fileSize } from "../lib/bytes";
import { cooldownText, useCooldown } from "../lib/cooldown";
import { shortDate } from "../lib/time";
import { daysLeft } from "../shell/billing-access";

const names: Record<Plan, string> = {
  trial: "Free trial",
  free: "No plan",
  studio: "Studio",
  agency: "Agency",
};
const products = {
  studio: { month: 19, year: 190, limits: "5 projects · 10 GB of screenshots" },
  agency: { month: 59, year: 590, limits: "50 projects · 50 GB of screenshots" },
};
type Paid = keyof typeof products;
function paid(b: BillingInfo) {
  return b.status === "active" || b.status === "past_due";
}
// Polar keeps cancel_at_period_end after revocation: only a live subscription can be undone.
export function payerNote(b: BillingInfo) {
  if (!b.canOpenPortal) return "Only the paying owner can open the payment portal.";
  return paid(b) && b.cancelAtPeriodEnd ? "You can undo cancellation in the payment portal." : null;
}
export const CONSENT_CHANGED =
  "The checkout wording has been updated. Reload the page, read it again and try once more.";
/** The server's wording differs from the sentence this (cached) bundle showed. */
const consentChanged = (e: unknown) =>
  isFailure(e) && e.code === "conflict" && e.details.reason === "consent_changed";
const TERMS_WORD = "Terms";
function ConsentLabel() {
  const terms = useInstance().data?.legal?.terms ?? CLOUD_TERMS_URL;
  const at = CHECKOUT_CONSENT.lastIndexOf(TERMS_WORD);
  return (
    <>
      {CHECKOUT_CONSENT.slice(0, at)}
      <a className="underline" href={terms} target="_blank" rel="noreferrer">
        {TERMS_WORD}
      </a>
      {CHECKOUT_CONSENT.slice(at + TERMS_WORD.length)}
    </>
  );
}
export function planLine(b: BillingInfo) {
  if (b.overrideUntil && Date.parse(b.overrideUntil) > Date.now())
    return `Complimentary until ${shortDate(b.overrideUntil)}`;
  if (b.status === "trialing" && b.trialEndsAt) {
    const days = daysLeft(b.trialEndsAt);
    return `${days} ${days === 1 ? "day" : "days"} left · Ends ${shortDate(b.trialEndsAt)}`;
  }
  if (b.status === "ended")
    return b.endedAt && b.plan !== "free"
      ? `Ended ${shortDate(b.endedAt)}`
      : "Choose a plan to get started.";
  if (b.status === "past_due") return "Payment overdue";
  return `${b.interval === "year" ? "Yearly" : "Monthly"}${b.currentPeriodEnd ? ` · ${b.cancelAtPeriodEnd ? "Ends" : "Renews"} ${shortDate(b.currentPeriodEnd)}` : ""}`;
}
function Usage({
  label,
  value,
  bytes = false,
}: {
  label: string;
  value: BillingInfo["usage"]["projects"];
  bytes?: boolean;
}) {
  const { used, max } = value;
  const fmt = bytes ? fileSize : String;
  const text = max === null ? fmt(used) : `${fmt(used)} of ${fmt(max)}`;
  return (
    <SettingsRow label={label} description={<span className="tabular-nums">{text}</span>}>
      {max !== null && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <meter
            className="sr-only"
            aria-label={label}
            min={0}
            max={max}
            value={Math.min(used, max)}
            aria-valuetext={text}
          />
          <div
            className={used >= max ? "h-full bg-warn-strong" : "h-full bg-primary"}
            style={{ width: `${Math.min(100, (used / max) * 100)}%` }}
          />
        </div>
      )}
    </SettingsRow>
  );
}
export default function Billing({ orgId }: { orgId: string }) {
  const uid = useSignedInMe().user.id;
  const client = useQueryClient();
  const navigate = useNavigate();
  const path = `/organizations/${orgId}/billing`;
  const [checkout] = useState(() => new URLSearchParams(location.search).get("checkout_id"));
  const [checking, setChecking] = useState(!!checkout);
  const [timeout, setTimeoutReached] = useState(false);
  const query = useQuery({
    queryKey: [uid, "billing", orgId],
    queryFn: ({ signal }) =>
      api<BillingInfo>("GET", path, { signal, query: { checkout_id: checking ? checkout : null } }),
    refetchOnWindowFocus: true,
    refetchInterval: (q) => (checking && !timeout && !q.state.error ? 4000 : false),
    retry: false,
  });
  const b = query.data;
  useEffect(() => {
    if (!checking) return;
    const timer = setTimeout(() => setTimeoutReached(true), 30000);
    return () => clearTimeout(timer);
  }, [checking]);
  useEffect(() => {
    if (!query.isFetchedAfterMount || query.isFetching) return;
    if (checkout && new URLSearchParams(location.search).has("checkout_id")) {
      void navigate({
        to: "/o/$orgId/settings/$section",
        params: { orgId, section: "billing" },
        search: {},
        replace: true,
      });
    }
    if (b && paid(b)) {
      setChecking(false);
      void client.invalidateQueries({ queryKey: [uid, "access", orgId] });
    }
  }, [checkout, query.isFetchedAfterMount, query.isFetching, b, client, uid, orgId, navigate]);
  if (query.isError)
    return (
      <ErrorBlock
        error={query.error}
        retrying={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  if (checking)
    return (
      <Note role="status">
        {timeout ? (
          <>
            Payment can take a minute to confirm.{" "}
            <Button
              variant="link"
              onClick={() => void query.refetch()}
              pending={query.isFetching}
              pendingLabel="Checking…"
            >
              Refresh
            </Button>
          </>
        ) : (
          "Confirming your payment…"
        )}
      </Note>
    );
  if (!b) return <RowsSkeleton rows={3} />;
  return (
    <PlanForm
      key={`${b.status}-${b.plan}-${b.interval}`}
      b={b}
      path={path}
      refresh={async () => {
        await query.refetch();
        await client.invalidateQueries({ queryKey: [uid, "access", orgId] });
      }}
    />
  );
}
function PlanForm({
  b,
  path,
  refresh,
}: {
  b: BillingInfo;
  path: string;
  refresh: () => Promise<void>;
}) {
  const live = paid(b);
  const [plan, setPlan] = useState<Paid>(() =>
    live && b.subscribedPlan ? b.subscribedPlan : planHint(),
  );
  const [interval, setInterval] = useState<"month" | "year">(b.interval ?? "month");
  const [consent, setConsent] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState("");
  const cooldown = useCooldown();
  const same = live && plan === b.subscribedPlan && interval === b.interval;
  const busy = !!pending || cooldown.seconds > 0;
  const change = () => {
    setConsent(false);
    setError("");
  };
  async function act(action: "portal" | "plan" | "checkout") {
    if (busy || (action === "checkout" && !consent)) return;
    setPending(action);
    setError("");
    try {
      const response = await api<{ url: string } | undefined>("POST", `${path}/${action}`, {
        body:
          action === "portal"
            ? undefined
            : {
                plan,
                interval,
                // The exact sentence shown; the server refuses it if its wording has changed.
                ...(action === "checkout" ? { consent: CHECKOUT_CONSENT } : {}),
              },
      });
      if (response) {
        setConsent(false);
        location.assign(response.url);
        return;
      }
      await refresh();
      setConfirm(false);
    } catch (e) {
      if (!cooldown.start(e)) setError(consentChanged(e) ? CONSENT_CHANGED : messageFor(e));
      setConfirm(false);
      setConsent(false);
    } finally {
      setPending("");
    }
  }
  const status =
    b.access === "read_only"
      ? "Read-only"
      : b.status === "trialing"
        ? "Trial"
        : b.status === "past_due"
          ? "Payment due"
          : "Active";
  return (
    <>
      <SettingsSection title="Current plan">
        <Card>
          <CardRows>
            <SettingsRow
              control="auto"
              label={
                <span className="flex items-center gap-2">
                  {names[b.plan]}{" "}
                  <Badge variant={status === "Read-only" ? "warning" : "neutral"}>{status}</Badge>
                </span>
              }
              description={planLine(b)}
            >
              {b.canOpenPortal && (
                <Button
                  variant="secondary"
                  disabled={busy}
                  pending={pending === "portal"}
                  pendingLabel="Opening…"
                  onClick={() => void act("portal")}
                >
                  Manage payment and invoices <ArrowUpRight strokeWidth={1.5} aria-hidden="true" />
                </Button>
              )}
            </SettingsRow>
            {b.payer && (
              <SettingsRow label="Paid by" description={payerNote(b)} control="auto">
                <span dir="auto" className="name">
                  {b.payer.name}
                </span>
              </SettingsRow>
            )}
            <Usage label="Projects" value={b.usage.projects} />
            <Usage label="Screenshots" value={b.usage.storageBytes} bytes />
          </CardRows>
        </Card>
      </SettingsSection>
      {b.canManage && live && !b.canOpenPortal ? (
        <Note>
          Only the paying owner can change plans. Ask the payer for help or subscribe again after
          this subscription ends.
        </Note>
      ) : b.canManage && b.reason !== "suspended" ? (
        <SettingsSection
          title={live ? "Change plan" : "Choose a plan"}
          description="Prices in USD before tax. Yearly billing saves two months."
          aside={
            <ToggleGroup
              aria-label="Billing interval"
              type="single"
              value={interval}
              disabled={busy}
              onValueChange={(v) => {
                if (v === "month" || v === "year") {
                  setInterval(v);
                  change();
                }
              }}
              className="w-40"
            >
              <ToggleGroupItem value="month">Monthly</ToggleGroupItem>
              <ToggleGroupItem value="year">Yearly</ToggleGroupItem>
            </ToggleGroup>
          }
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy && !same) {
                if (live) setConfirm(true);
                else void act("checkout");
              }
            }}
            className="flex flex-col gap-3"
          >
            <ChoiceCards
              aria-label="Plan"
              value={plan}
              disabled={busy}
              onValueChange={(v) => {
                setPlan(v as Paid);
                change();
              }}
            >
              {(["studio", "agency"] as const).map((id) => (
                <ChoiceCard
                  key={id}
                  value={id}
                  title={
                    <>
                      {names[id]} · ${products[id][interval]}/{interval}
                    </>
                  }
                  description={products[id].limits}
                />
              ))}
            </ChoiceCards>
            {!live && (
              <CheckboxField
                required
                label={CHECKOUT_CONSENT}
                description={CHECKOUT_CONSENT_HELP}
                disabled={busy}
                checked={consent}
                onCheckedChange={(v) => setConsent(v === true)}
              >
                <ConsentLabel />
              </CheckboxField>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-meta text-muted-foreground">
                {live
                  ? "Polar invoices upgrades now and prorates downgrades on the next invoice."
                  : "Polar handles payment. Your subscription renews until you cancel."}
              </p>
              <Button
                type="submit"
                disabled={busy || same || (!live && !consent)}
                pending={pending === "checkout"}
                pendingLabel="Opening checkout…"
              >
                {live ? "Change plan" : "Continue to checkout"}
              </Button>
            </div>
          </form>
        </SettingsSection>
      ) : !b.canManage ? (
        <Note>Only the organization owner can change the plan.</Note>
      ) : null}
      {(error || cooldown.seconds > 0) && (
        <Note role="alert" tone="error">
          {error || cooldownText(cooldown.seconds)}
        </Note>
      )}
      <FormDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`Change to ${names[plan]}?`}
        description={`You’ll pay $${products[plan][interval]} per ${interval} before tax. Polar ${plan === b.subscribedPlan ? (interval === "year" ? "will invoice the difference now." : "will prorate the next invoice.") : plan === "agency" ? "will invoice the difference now." : "will prorate the next invoice."}`}
        actions={
          <>
            <Button variant="secondary" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button pending={pending === "plan"} onClick={() => void act("plan")}>
              Confirm change
            </Button>
          </>
        }
      />
    </>
  );
}
