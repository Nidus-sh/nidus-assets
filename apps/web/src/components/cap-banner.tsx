import { api } from "@itam/convex/api";
import { formatPriceMinor } from "@itam/shared";
import { Link } from "@tanstack/react-router";
import { useConvexAuth, useQuery } from "convex/react";
import { CreditCard, Sparkles, TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import { formatDate } from "~/components/page-kit";
import { Button } from "~/components/ui/button";

const DISMISS_KEY = "itam-cap-banner-dismissed";

function readDismissed() {
  try {
    return window.sessionStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

/**
 * The soft asset cap nudge (#97): from 90% of the plan's assets, through the
 * 10% allowance, and after it. Nothing is blocked; this only says so. The
 * 90% notice can be dismissed for the session; being over cannot, unless the
 * company pays per extra asset (Stripe-billed paid plans), when it is a bill
 * and not a problem.
 */
export function CapBanner() {
  const { isLoading: authLoading } = useConvexAuth();
  const notice = useQuery(api.billing.capNotice, authLoading ? "skip" : {});
  const [dismissed, setDismissed] = useState(() => (typeof window === "undefined" ? null : readDismissed()));
  if (!notice || notice.cap === null) return null;
  const key = `${notice.level}:${notice.cap}`;
  // Paying per extra asset is expected, so that notice can be hidden for the session too.
  const dismissible = notice.level === "near" || notice.overage !== null;
  if (dismissible && dismissed === key) return null;

  const cap = notice.cap.toLocaleString();
  const plan = notice.planLabel ?? "Your";
  const perAsset = notice.overage ? `${formatPriceMinor(notice.overage.perAssetMinor)} a ${notice.overage.interval}` : null;
  const message =
    notice.level === "near"
      ? `${notice.count.toLocaleString()} of ${cap} assets on the ${plan} plan.${perAsset ? ` Extra assets are ${perAsset} each.` : ""}`
      : notice.overage
        ? `${notice.count.toLocaleString()} assets on ${cap} included: ${notice.overage.extra.toLocaleString()} extra at ${perAsset} each, billed with your next invoice. A bigger plan may cost less.`
        : notice.level === "grace"
        ? `${notice.count.toLocaleString()} assets on a ${cap} limit. You can go up to ${notice.graceLimit?.toLocaleString()} until ${formatDate(notice.graceEndsAt)}; nothing stops working.`
        : `${notice.count.toLocaleString()} assets on a ${cap} limit. Asset work carries on; please upgrade to stay within your plan.`;

  return (
    <div
      role="status"
      className="mb-3 flex items-start gap-3 rounded-lg border border-amber-300/60 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-100"
    >
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 flex-1">
        {message}{" "}
        {notice.canManage ? (
          <Link to="/admin/billing" className="font-medium underline underline-offset-2">
            See plans
          </Link>
        ) : (
          "An admin can upgrade."
        )}
      </p>
      {dismissible ? (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="-my-1 size-7 shrink-0"
          aria-label="Dismiss"
          onClick={() => {
            try {
              window.sessionStorage.setItem(DISMISS_KEY, key);
            } catch {
              // The notice comes back next page load; that is fine.
            }
            setDismissed(key);
          }}
        >
          <X />
        </Button>
      ) : null}
    </div>
  );
}

/**
 * A failed renewal (#98), for admins only. It stays until Stripe collects
 * the payment; nothing stops working meanwhile.
 */
export function PaymentBanner() {
  const { isLoading: authLoading } = useConvexAuth();
  const notice = useQuery(api.billing.paymentNotice, authLoading ? "skip" : {});
  if (!notice) return null;
  return (
    <div
      role="alert"
      className="mb-3 flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive"
    >
      <CreditCard aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 flex-1">
        {notice.source === "apple"
          ? "Your last App Store renewal did not go through. Everything keeps working while Apple retries; update the payment method in the Apple account that bought the plan."
          : notice.source === "google"
            ? "Your last Google Play renewal did not go through. Everything keeps working while Google Play retries; update the payment method in the Google account that bought the plan."
            : "Your last payment did not go through. Everything keeps working while Stripe retries."}{" "}
        <Link to="/admin/billing" className="font-medium underline underline-offset-2">
          {notice.canManage ? "Update your card" : "Open billing"}
        </Link>
      </p>
    </div>
  );
}

const TRIAL_DISMISS_KEY = "itam-trial-banner-dismissed";
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Days left on a trial Nidus runs (#99), for admins, with the upgrade link.
 * It can be hidden for the session until the last three days.
 */
export function TrialBanner() {
  const { isLoading: authLoading } = useConvexAuth();
  const notice = useQuery(api.billing.trialNotice, authLoading ? "skip" : {});
  const [dismissed, setDismissed] = useState(() => {
    if (typeof window === "undefined") return null;
    try {
      return window.sessionStorage.getItem(TRIAL_DISMISS_KEY);
    } catch {
      return null;
    }
  });
  if (!notice) return null;
  const days = Math.max(0, Math.ceil((notice.trialEndsAt - Date.now()) / DAY_MS));
  const urgent = days <= 3;
  const key = String(notice.trialEndsAt);
  if (!urgent && dismissed === key) return null;
  const left = days === 0 ? "ends today" : days === 1 ? "1 day left" : `${days} days left`;
  return (
    <div
      role="status"
      className={
        urgent
          ? "mb-3 flex items-start gap-3 rounded-lg border border-amber-300/60 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-100"
          : "mb-3 flex items-start gap-3 rounded-lg border bg-muted/40 px-3 py-2 text-sm"
      }
    >
      <Sparkles aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 flex-1">
        <span className="font-medium">
          {notice.planLabel} trial, {left}.
        </span>{" "}
        {urgent ? `After ${formatDate(notice.trialEndsAt)} this company moves to Free limits unless you choose a plan. Nothing is deleted. ` : null}
        <Link to="/admin/billing" className="font-medium underline underline-offset-2">
          Choose a plan
        </Link>
      </p>
      {!urgent ? (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="-my-1 size-7 shrink-0"
          aria-label="Hide until next visit"
          onClick={() => {
            try {
              window.sessionStorage.setItem(TRIAL_DISMISS_KEY, key);
            } catch {
              // It comes back on the next page load; that is fine.
            }
            setDismissed(key);
          }}
        >
          <X />
        </Button>
      ) : null}
    </div>
  );
}
