import type { BannerInfo } from "@overmark/shared/types";
import { Link } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { readOnlyMessage } from "../api/messages";
import { shortDate } from "../lib/time";
import { daysLeft } from "./billing-access";

export function bannerText(info: BannerInfo) {
  if (info.access === "read_only") return readOnlyMessage(info.reason);
  if (info.overrideUntil && Date.parse(info.overrideUntil) > Date.now()) return null;
  if (info.status === "past_due" && info.pastDueAt)
    return `Payment failed. This organization becomes read-only on ${shortDate(new Date(Date.parse(info.pastDueAt) + 7 * 86400000).toISOString())}.`;
  if (info.cancelAtPeriodEnd && info.currentPeriodEnd)
    return `Your subscription ends on ${shortDate(info.currentPeriodEnd)}.`;
  if (info.status === "trialing" && info.trialEndsAt) {
    const days = daysLeft(info.trialEndsAt);
    if (days <= 3) return `Your trial ends in ${days} ${days === 1 ? "day" : "days"}.`;
  }
  return null;
}
export default function BillingBanner({
  info,
  orgId,
  manage,
}: {
  info: BannerInfo;
  orgId: string;
  manage: boolean;
}) {
  const text = bannerText(info);
  if (!text) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 bg-warn-soft px-4 py-3 text-body text-foreground lg:rounded-t-xl"
    >
      <TriangleAlert size={16} strokeWidth={1.5} className="text-warn-strong" aria-hidden="true" />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {text}{" "}
        {info.reason === "suspended"
          ? "Contact support@overmark.io."
          : !manage
            ? `Ask ${info.owner} about billing.`
            : null}
      </span>
      {manage && info.reason !== "suspended" && (
        <Link
          className="inline-flex min-h-10 items-center rounded-sm text-control underline focus-visible:ring-2 focus-visible:ring-ring"
          to="/o/$orgId/settings/$section"
          params={{ orgId, section: "billing" }}
        >
          View billing
        </Link>
      )}
    </div>
  );
}
