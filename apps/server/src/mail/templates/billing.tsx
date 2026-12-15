import type { Branding } from "../../services/branding";
import { formatExpiry } from "./invite";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "./layout";

export interface TrialPayload {
  organizationName: string;
  url: string;
  endsAt: string;
  ended: boolean;
  kind?:
    | "admin_90"
    | "admin_110"
    | "trial_ending"
    | "trial_ended"
    | "subscription_ended"
    | "reminder"
    | "deletion"
    | "no_plan";
}
export function trialSubject(p: TrialPayload) {
  switch (p.kind) {
    case "admin_90":
    case "admin_110":
      return `Review organization for deletion (day ${p.kind === "admin_90" ? 90 : 110})`;
    case "subscription_ended":
      return `The subscription for ${p.organizationName} has ended`;
    case "reminder":
    case "no_plan":
      return `${p.organizationName} is read-only`;
    case "deletion":
      return `Deletion notice for ${p.organizationName}`;
    default:
      return p.ended
        ? `The trial for ${p.organizationName} has ended`
        : `The trial for ${p.organizationName} ends soon`;
  }
}
export function TrialNotice({ branding, ...p }: TrialPayload & { branding: Branding }) {
  const subject = trialSubject(p);
  const end = new Date(p.endsAt);
  if (p.kind === "admin_90" || p.kind === "admin_110") {
    const due = new Date(end.getTime() + 120 * 86400000).toUTCString();
    return (
      <EmailLayout branding={branding} preview={subject}>
        <EmailHeading>{subject}</EmailHeading>
        <EmailText>
          Access ended for organization {p.organizationName} on {end.toUTCString()}. Check its
          current billing status and any holds before deleting it. Deletion is due by {due}.
        </EmailText>
        <EmailButton href={p.url} color={branding.color}>
          Review organizations
        </EmailButton>
      </EmailLayout>
    );
  }
  const deadline = new Date(end.getTime() + 90 * 86400000).toUTCString();
  return (
    <EmailLayout branding={branding} preview={subject}>
      <EmailHeading>{subject}</EmailHeading>
      <EmailText>
        {p.ended
          ? `${p.organizationName} is read-only. You can still read, export and delete your data.`
          : `Your trial ends on ${end.toUTCString()}. After that, ${p.organizationName} will be read-only.`}
      </EmailText>
      {p.ended && (
        <EmailText>
          Unless you subscribe, we’ll delete the organization and its screenshots between 90 and 120
          days after access ended. Export anything you need before {deadline}.
        </EmailText>
      )}
      <EmailText>
        The owner can choose a plan to {p.ended ? "resume" : "keep"} posting feedback and uploading
        screenshots.
      </EmailText>
      <EmailButton href={p.url} color={branding.color}>
        View billing
      </EmailButton>
    </EmailLayout>
  );
}

const PLAN_NAMES = { studio: "Studio", agency: "Agency" } as const;
const SUPPORT = "support@overmark.io";
const day = formatExpiry;
/** What Polar charges per period, before tax: an amount in the currency's minor units. */
export interface Price {
  amount: number;
  currency: string;
}
export function formatPrice({ amount, currency }: Price) {
  const code = currency.toUpperCase();
  const digits =
    new Intl.NumberFormat("en-US", { style: "currency", currency: code }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  const value = amount / 10 ** digits;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: code,
    minimumFractionDigits: Number.isInteger(value) ? 0 : digits,
  }).format(value);
}
/** How to cancel: only the payer sees “Manage payment and invoices” on the Billing page. */
function howToManage(p: { isPayer: boolean }, action: string, before = "") {
  return p.isPayer
    ? `To ${action}, open Billing and choose “Manage payment and invoices”${before}.`
    : `To ${action}, ask the person who pays for the subscription to do it in Billing${before}, or contact ${SUPPORT}.`;
}
const moment = (iso: string) => {
  const d = new Date(iso);
  return `${day(iso)}, ${d.toISOString().slice(11, 16)} UTC`;
};

export interface SubscriptionStartedPayload {
  organizationName: string;
  plan: "studio" | "agency";
  interval: "month" | "year";
  price: Price;
  /** False for an owner who doesn't pay: they can't open the payment portal. */
  isPayer: boolean;
  /** Null when Polar reported no period end. */
  renewsAt: string | null;
  /** The stored checkout consent; null when none is on record. */
  consent: { at: string; wording: string } | null;
  termsUrl: string;
  url: string;
}
export function subscriptionStartedSubject(p: SubscriptionStartedPayload) {
  return `Your ${PLAN_NAMES[p.plan]} subscription for ${p.organizationName} has started`;
}
export function SubscriptionStarted({
  branding,
  ...p
}: SubscriptionStartedPayload & { branding: Branding }) {
  const subject = subscriptionStartedSubject(p);
  return (
    <EmailLayout branding={branding} preview={subject}>
      <EmailHeading>{subject}</EmailHeading>
      <EmailText>
        {p.organizationName} is now on {PLAN_NAMES[p.plan]}.
      </EmailText>
      <EmailText>
        Price: {formatPrice(p.price)} per {p.interval}, plus any tax Polar added at checkout. Polar
        sends the invoice.
      </EmailText>
      <EmailText>
        {p.renewsAt
          ? `It renews on ${day(p.renewsAt)} and then every ${p.interval} until you cancel.`
          : `It renews every ${p.interval} until you cancel.`}
      </EmailText>
      {p.interval === "year" && (
        <EmailText>We’ll email you at least 14 days before each renewal.</EmailText>
      )}
      <EmailText>
        {howToManage(p, "cancel")} Access continues until the end of the period you’ve paid for.
      </EmailText>
      {p.consent && (
        <EmailText>
          You confirmed at checkout, on {moment(p.consent.at)}: “{p.consent.wording}”
        </EmailText>
      )}
      <EmailText>Overmark Cloud is sold for business use. The terms are at {p.termsUrl}.</EmailText>
      <EmailText>Questions: {SUPPORT}.</EmailText>
      <EmailButton href={p.url} color={branding.color}>
        Open Billing
      </EmailButton>
    </EmailLayout>
  );
}

export interface RenewalReminderPayload {
  organizationName: string;
  plan: "studio" | "agency";
  price: Price;
  /** False for an owner who doesn't pay: they can't open the payment portal. */
  isPayer: boolean;
  renewsAt: string;
  nextPeriodEnd: string;
  termsUrl: string;
  url: string;
}
export function renewalReminderSubject(p: RenewalReminderPayload) {
  return `${p.organizationName}: your ${PLAN_NAMES[p.plan]} plan renews on ${day(p.renewsAt)}`;
}
export function RenewalReminder({
  branding,
  ...p
}: RenewalReminderPayload & { branding: Branding }) {
  const subject = renewalReminderSubject(p);
  const renews = day(p.renewsAt);
  return (
    <EmailLayout branding={branding} preview={subject}>
      <EmailHeading>{subject}</EmailHeading>
      <EmailText>
        Your yearly {PLAN_NAMES[p.plan]} subscription for {p.organizationName} renews on {renews}.
      </EmailText>
      <EmailText>
        Polar will charge {formatPrice(p.price)}, plus any tax, to the payment method on file. The
        next period runs to {day(p.nextPeriodEnd)}.
      </EmailText>
      <EmailText>To keep the plan, do nothing.</EmailText>
      <EmailText>
        {howToManage(p, "cancel or change the payment method", ` before ${renews}`)} If you cancel,
        access continues until {renews} and the organization then becomes read-only.
      </EmailText>
      <EmailText>
        We don’t refund a renewal after it has been charged, except where the terms say so:{" "}
        {p.termsUrl}.
      </EmailText>
      <EmailText>Questions: {SUPPORT}.</EmailText>
      <EmailButton href={p.url} color={branding.color}>
        Open Billing
      </EmailButton>
    </EmailLayout>
  );
}
