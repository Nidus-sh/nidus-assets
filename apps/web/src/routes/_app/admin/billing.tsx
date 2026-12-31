import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import {
  ADDON_KEYS,
  ADDONS,
  addonPriceMinor,
  cheaperPlanAt,
  ENTITLEMENT_LABELS,
  ENTITLEMENTS,
  formatPriceMinor,
  isCheckoutPlan,
  PLANS,
  readConvexError,
  type BillingInterval,
  type CapState,
  type CheckoutPlan,
} from "@itam/shared";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useAction, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Check, Gift, Loader2, Minus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BillingPlanPicker } from "~/components/billing-plan-picker";
import { ManageBillingButton } from "~/components/manage-billing-button";
import { PageSkeleton } from "~/components/loading";
import { DetailList, formatDate, Page, PageHeader, StatGrid, StatTile } from "~/components/page-kit";
import { SettingsSection } from "~/components/settings-section";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { apexFromEnv } from "~/lib/company-host";

type CheckoutResult = "success" | "canceled";
type BillingSearch =
  | { checkout?: CheckoutResult }
  /** Straight from signup (#99): open Stripe Checkout for this plan. */
  | { checkout: "start"; plan: CheckoutPlan; interval: BillingInterval };

export const Route = createFileRoute("/_app/admin/billing")({
  head: () => ({ meta: [{ title: "Billing · Nidus" }] }),
  validateSearch: (search: Record<string, unknown>): BillingSearch => {
    if (search.checkout === "success" || search.checkout === "canceled") return { checkout: search.checkout };
    if (
      search.checkout === "start" &&
      typeof search.plan === "string" &&
      isCheckoutPlan(search.plan) &&
      (search.interval === "month" || search.interval === "year")
    ) {
      return { checkout: "start", plan: search.plan, interval: search.interval };
    }
    return {};
  },
  component: BillingPage,
});

/**
 * Opens Stripe Checkout once for the plan picked at signup. On any problem it
 * drops back to the normal page, where the picker is.
 */
function StartCheckout({ plan, interval }: { plan: CheckoutPlan; interval: BillingInterval }) {
  const choosePlan = useAction(api.stripe.choosePlan);
  const navigate = useNavigate();
  const started = useRef(false);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void choosePlan({ plan, interval, addons: [] })
      .then((result) => {
        if (result.kind === "checkout") window.location.assign(result.url);
        else void navigate({ to: "/admin/billing", search: {}, replace: true });
      })
      .catch((caught: unknown) => setFailed(readConvexError(caught, "Checkout did not open.")));
  }, []);
  if (failed) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Checkout did not open</AlertTitle>
        <AlertDescription>{failed} Choose your plan below to try again.</AlertDescription>
      </Alert>
    );
  }
  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
      <Loader2 aria-hidden className="size-4 animate-spin" /> Opening secure checkout for {PLANS[plan].label}…
    </p>
  );
}

const DAY = 24 * 60 * 60 * 1000;

function daysLeft(until: number) {
  const days = Math.max(0, Math.ceil((until - Date.now()) / DAY));
  return days === 1 ? "1 day left" : `${days} days left`;
}

const STATUS_LABELS = { trialing: "Trial", active: "Active", past_due: "Payment due", canceled: "Canceled" } as const;

/** A page on the marketing site (contact, pricing), which lives on the apex. */
function apexHref(path: string) {
  if (typeof window === "undefined") return `https://${apexFromEnv()}${path}`;
  const port = window.location.port ? `:${window.location.port}` : "";
  return `${window.location.protocol}//${apexFromEnv()}${port}${path}`;
}

function capHint(state: CapState | null, cap: number | null) {
  if (cap === null) return "No limit";
  if (!state) return `Limit ${cap.toLocaleString()}`;
  if (state.level === "grace") return `Over by ${state.count - cap}; allowance ends ${formatDate(state.graceEndsAt)}`;
  if (state.level === "over") return `Over the ${cap.toLocaleString()} limit`;
  return `of ${cap.toLocaleString()}`;
}

function capTone(state: CapState | null) {
  if (!state) return undefined;
  if (state.level === "over") return "bad" as const;
  if (state.level === "grace" || state.level === "near") return "warn" as const;
  return undefined;
}

type OverageInfo = NonNullable<FunctionReturnType<typeof api.billing.mine>["overage"]>;

/** How pay-per-asset works for this company, or why it does not apply yet. */
function overageExplanation(overage: OverageInfo, planLabel: string, cap: number) {
  const price = `${formatPriceMinor(overage.perAssetMinor)} a ${overage.interval}`;
  const how = `${planLabel} includes ${cap.toLocaleString()} active assets. Each one over that is ${price}, billed in arrears on the highest count in the billing period. Archived assets do not count.`;
  switch (overage.reason) {
    case "apple":
      return `${planLabel} includes ${cap.toLocaleString()} active assets. Plans bought in the App Store are not billed per extra asset: going over shows a reminder to choose a bigger plan. Pay on the web instead to pay ${formatPriceMinor(overage.monthlyPerAssetMinor)} a month per extra asset.`;
    case "trial":
      return `${how} Nothing is billed for extra assets during the trial.`;
    case "no_subscription":
      return `${how} It starts once you pay for the plan on this page.`;
    case "grant":
      return `${planLabel} includes ${cap.toLocaleString()} active assets. While Nidus grants a bigger plan, extra assets are not billed.`;
    default:
      return overage.peak > 0
        ? `${how} So far this period: ${overage.peak.toLocaleString()} extra, ${formatPriceMinor(overage.estimateMinor)}.`
        : how;
  }
}

function BillingPage() {
  const search = Route.useSearch();
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const billing = useQuery(api.billing.mine, allowed ? {} : "skip");

  if (access === undefined || (allowed && billing === undefined)) {
    return (
      <Page narrow>
        <PageSkeleton variant="settings" label="Loading billing…" />
      </Page>
    );
  }
  if (!allowed || !billing) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>Billing requires the Admin role.</AlertDescription>
      </Alert>
    );
  }

  const contact = (
    <Button asChild variant="outline">
      <a href={apexHref("/contact")} target="_blank" rel="noopener">
        Talk to Nidus
      </a>
    </Button>
  );

  if (billing.legacy) {
    return (
      <Page narrow>
        <PageHeader title="Billing" description="Your plan, add-ons, and limits." actions={contact} />
        <Alert>
          <AlertTitle>Early access terms</AlertTitle>
          <AlertDescription>
            This company joined before plans existed. It has no limits and keeps every integration it already uses until Nidus moves it
            onto a plan with you. See{" "}
            <a href={apexHref("/pricing")} target="_blank" rel="noopener" className="text-primary hover:underline">
              the plans
            </a>
            .
          </AlertDescription>
        </Alert>
      </Page>
    );
  }

  const plan = billing.effectivePlan ?? "free";
  const paidPlan = billing.plan ?? plan;
  const interval = billing.interval ?? "month";
  const quote = billing.quote;
  const planGrant = billing.activeGrants.find((grant) => grant.kind === "plan");
  const perPeriod = interval === "year" ? "/ year" : "/ month";
  const payment = billing.payment;
  const canceled = billing.status === "canceled";
  const enterprise = paidPlan === "enterprise" && !canceled;
  const nonprofitPercent = billing.nonprofit && !billing.nonprofit.expired ? billing.nonprofit.percent : null;
  // Bought in the iOS/Mac app (#100) or Google Play: the store bills it, so plan changes happen there.
  const appStore = payment.source === "apple";
  const playStore = payment.source === "google";
  const storeBilled = appStore || playStore;
  const overage = billing.overage;
  const cheaperPlan = overage?.billed && billing.assetCount !== null ? cheaperPlanAt(paidPlan, billing.assetCount) : null;

  return (
    <Page narrow>
      <PageHeader
        title="Billing"
        description="Your plan, add-ons, and limits."
        actions={
          <div className="flex flex-wrap gap-2">
            {payment.available && payment.canManage ? <ManageBillingButton /> : null}
            {contact}
          </div>
        }
      />

      {search.checkout === "start" && !payment.subscribed ? (
        payment.available ? (
          <StartCheckout plan={search.plan} interval={search.interval} />
        ) : (
          <Alert>
            <AlertTitle>Online payment is not set up yet</AlertTitle>
            <AlertDescription>Your company is on the Free plan for now. Talk to Nidus to move it onto {PLANS[search.plan].label}.</AlertDescription>
          </Alert>
        )
      ) : null}

      {search.checkout === "success" ? (
        <Alert>
          <AlertTitle>Thanks, payment is set up</AlertTitle>
          <AlertDescription>Your plan updates on this page as soon as Stripe confirms it, usually within a few seconds.</AlertDescription>
        </Alert>
      ) : search.checkout === "canceled" ? (
        <Alert>
          <AlertTitle>Checkout canceled</AlertTitle>
          <AlertDescription>Nothing was charged. Choose a plan below whenever you are ready.</AlertDescription>
        </Alert>
      ) : null}

      {appStore ? (
        <Alert>
          <AlertTitle>Billed through the App Store</AlertTitle>
          <AlertDescription>
            {payment.apple?.autoRenew === false && billing.currentPeriodEnd
              ? `This plan was bought in the Nidus app and ends on ${formatDate(billing.currentPeriodEnd)}. `
              : "This plan was bought in the Nidus app. "}
            To change or cancel it, open Account → Plan & billing in the app, or Subscriptions in the Apple account that bought it.
          </AlertDescription>
        </Alert>
      ) : playStore ? (
        <Alert>
          <AlertTitle>Billed through Google Play</AlertTitle>
          <AlertDescription>
            {payment.google?.autoRenew === false && billing.currentPeriodEnd
              ? `This plan was bought through Google Play and ends on ${formatDate(billing.currentPeriodEnd)}. `
              : "This plan was bought through Google Play. "}
            To change or cancel it, open Google Play → Payments & subscriptions on the Google account that bought it.
          </AlertDescription>
        </Alert>
      ) : null}

      {billing.status === "past_due" && !storeBilled ? (
        <Alert variant="destructive">
          <AlertTitle>Payment failed</AlertTitle>
          <AlertDescription>
            <p>Your last payment did not go through. Everything keeps working while Stripe retries; update your card to keep your plan.</p>
            {payment.canManage && payment.available ? (
              <div className="mt-2">
                <ManageBillingButton variant="default" />
              </div>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {payment.incomplete ? (
        <Alert>
          <AlertTitle>Payment needs attention</AlertTitle>
          <AlertDescription>Your first payment has not gone through yet. Open Manage billing to finish it.</AlertDescription>
        </Alert>
      ) : null}

      {payment.cancelAtPeriodEnd && billing.currentPeriodEnd && !storeBilled ? (
        <Alert>
          <AlertTitle>Your subscription ends on {formatDate(billing.currentPeriodEnd)}</AlertTitle>
          <AlertDescription>
            After that this company moves to the Free plan's limits. Nothing is deleted. To keep your plan, renew it in Manage billing.
          </AlertDescription>
        </Alert>
      ) : null}

      {billing.assets && (billing.assets.level === "grace" || billing.assets.level === "over") && overage?.billed ? (
        <Alert>
          <AlertTitle>Paying for extra assets</AlertTitle>
          <AlertDescription>
            {`You have ${billing.assets.count.toLocaleString()} assets and ${PLANS[paidPlan].label} includes ${billing.assetCap?.toLocaleString()}. The highest count over that this period is ${overage.peak.toLocaleString()}, at ${formatPriceMinor(overage.perAssetMinor)} each (${formatPriceMinor(overage.estimateMinor)} so far), added to your next invoice. Nothing stops working.`}
            {cheaperPlan ? ` ${PLANS[cheaperPlan].label} would cost less at this size.` : ""}
          </AlertDescription>
        </Alert>
      ) : billing.assets && (billing.assets.level === "grace" || billing.assets.level === "over") ? (
        <Alert>
          <AlertTitle>{billing.assets.level === "grace" ? "Over your asset limit" : "Time to upgrade"}</AlertTitle>
          <AlertDescription>
            {billing.assets.level === "grace"
              ? `You have ${billing.assets.count.toLocaleString()} assets on a ${billing.assetCap?.toLocaleString()} limit. You can go up to ${billing.assets.graceLimit?.toLocaleString()} until ${formatDate(billing.assets.graceEndsAt)}. Nothing stops working.`
              : `You have ${billing.assets.count.toLocaleString()} assets on a ${billing.assetCap?.toLocaleString()} limit. Asset work carries on; upgrade to keep within your plan.`}
            {overage?.reason === "apple"
              ? " Plans bought in the App Store are not billed per extra asset, so choose a bigger plan in the app, or pay on the web to pay per extra asset."
              : overage?.reason === "google"
                ? " Plans bought in Google Play are not billed per extra asset, so choose a bigger plan in Google Play, or pay on the web to pay per extra asset."
                : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <StatGrid>
        <StatTile
          label="Plan"
          value={PLANS[plan].label}
          hint={
            planGrant
              ? `Granted by Nidus, ${planGrant.endsAt ? `until ${formatDate(planGrant.endsAt)}` : "no end date"}`
              : billing.status === "trialing" && billing.trialEndsAt
                ? `Trial, ${daysLeft(billing.trialEndsAt)}`
                : billing.status
                  ? STATUS_LABELS[billing.status]
                  : undefined
          }
        />
        <StatTile
          label="Assets"
          value={billing.assetCount === null ? "—" : billing.assetCount.toLocaleString()}
          hint={
            overage?.billed && overage.current > 0
              ? `${overage.current.toLocaleString()} over ${billing.assetCap?.toLocaleString()}, ${formatPriceMinor(overage.perAssetMinor)} each`
              : capHint(billing.assets, billing.assetCap)
          }
          tone={overage?.billed ? undefined : capTone(billing.assets)}
        />
        <StatTile
          label="Users"
          value={billing.userCount.toLocaleString()}
          hint={billing.userCap === null ? "No limit" : `of ${billing.userCap}`}
          tone={billing.userCap !== null && !billing.canInvite ? "warn" : undefined}
        />
        <StatTile
          label="Next renewal"
          value={quote?.totalMinor === null || quote === null ? "Custom" : formatPriceMinor(quote.totalMinor)}
          hint={billing.currentPeriodEnd ? `On ${formatDate(billing.currentPeriodEnd)}` : interval === "year" ? "Billed yearly" : "Billed monthly"}
        />
      </StatGrid>

      <SettingsSection title="Subscription">
        <DetailList
          items={[
            ["Plan", `${PLANS[paidPlan].label}${paidPlan !== plan ? ` (using ${PLANS[plan].label} while granted)` : ""}`],
            ["Billing", interval === "year" ? "Yearly (ten months for twelve)" : "Monthly"],
            ["Status", billing.status ? STATUS_LABELS[billing.status] : null],
            ...(billing.trialEndsAt ? ([["Trial ends", formatDate(billing.trialEndsAt)]] as Array<[string, string | null]>) : []),
          ]}
        />
      </SettingsSection>

      {payment.available && !enterprise && !appStore ? (
        <SettingsSection
          title={payment.subscribed ? "Change plan" : "Choose a plan"}
          description={
            payment.subscribed
              ? "Upgrade, downgrade, switch between monthly and yearly, or change add-ons. To move to Free, cancel in Manage billing; you keep your plan until the end of the period you paid for."
              : billing.status === "trialing"
                ? "Choose the plan to keep when your trial ends. You are not charged before the trial ends."
                : "Pay by card on a secure Stripe page."
          }
        >
          <BillingPlanPicker
            current={{
              plan: billing.plan,
              interval: billing.interval,
              paidAddons: billing.paidAddons,
              subscribed: payment.subscribed,
              canceled,
              nonprofitPercent,
            }}
          />
        </SettingsSection>
      ) : !payment.available && !enterprise && !appStore ? (
        <p className="text-sm text-muted-foreground">To change plan or add-ons, talk to Nidus.</p>
      ) : null}

      {quote ? (
        <SettingsSection
          flush
          title="Next renewal"
          description={`What the next renewal costs before any sales tax or VAT. Anything Nidus granted is never charged.${
            overage?.billed ? " Extra assets are this period's highest count so far, billed with the renewal." : ""
          }`}
        >
          {quote.lines.map((line) => (
            <div key={line.key} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
              <span>
                {line.label}
                {line.coveredBy ? (
                  <span className="ml-2 text-xs text-muted-foreground">
                    {line.coveredBy === "grant" ? "Granted by Nidus" : `Included in ${PLANS[plan].label}`}
                  </span>
                ) : null}
              </span>
              <span className="tabular-nums">
                {line.coveredBy && line.listMinor !== null ? <s className="mr-2 text-muted-foreground">{formatPriceMinor(line.listMinor)}</s> : null}
                {formatPriceMinor(line.chargedMinor)}
              </span>
            </div>
          ))}
          {quote.discountMinor !== null ? (
            <div className="flex items-center justify-between gap-3 px-5 py-3 text-sm text-emerald-700 dark:text-emerald-400">
              <span>Nonprofit pricing ({quote.nonprofitPercent}% off)</span>
              <span className="tabular-nums">−{formatPriceMinor(quote.discountMinor)}</span>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-3 px-5 py-3 text-sm font-medium">
            <span>Total {perPeriod}</span>
            <span className="tabular-nums">{formatPriceMinor(quote.totalMinor)}</span>
          </div>
        </SettingsSection>
      ) : null}

      {overage && billing.assetCap !== null ? (
        <SettingsSection card title="Extra assets">
          <p className="text-sm text-muted-foreground">{overageExplanation(overage, PLANS[paidPlan].label, billing.assetCap)}</p>
        </SettingsSection>
      ) : paidPlan === "free" || canceled ? (
        <SettingsSection card title="Extra assets">
          <p className="text-sm text-muted-foreground">
            Free includes {PLANS.free.assetCap} assets and is not billed per extra asset. Paid plans paid on the web can go past their included
            assets for a small charge per extra asset; choose one above.
          </p>
        </SettingsSection>
      ) : null}

      <SettingsSection
        flush
        title="Add-ons"
        description={
          PLANS[plan].includesAllAddons
            ? `${PLANS[plan].label} includes every add-on.`
            : `Each add-on is ${formatPriceMinor(addonPriceMinor("month"))} a month or ${formatPriceMinor(addonPriceMinor("year"))} a year. Business includes all three.`
        }
      >
        {ADDON_KEYS.map((addon) => {
          const on = billing.addons.includes(addon);
          const grant = billing.activeGrants.find((row) => row.kind === "addon" && row.addon === addon);
          return (
            <div key={addon} className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">{ADDONS[addon].label}</p>
                <p className="text-sm text-muted-foreground">{ADDONS[addon].description}</p>
              </div>
              {on ? (
                <ToneBadge tone={grant ? "info" : "good"}>
                  {grant
                    ? `Granted by Nidus${grant.endsAt ? ` until ${formatDate(grant.endsAt)}` : ", no end date"}`
                    : PLANS[plan].includesAllAddons
                      ? "Included"
                      : "On"}
                </ToneBadge>
              ) : (
                <ToneBadge tone="muted">Off</ToneBadge>
              )}
            </div>
          );
        })}
      </SettingsSection>

      <SettingsSection card title="What your plan includes">
        <ul className="grid gap-2 text-sm sm:grid-cols-2">
          {ENTITLEMENTS.map((key) => (
            <li key={key} className="flex items-center gap-2">
              {billing.entitlements[key] ? (
                <Check aria-hidden className="size-4 text-primary" />
              ) : (
                <Minus aria-hidden className="size-4 text-muted-foreground" />
              )}
              <span className={billing.entitlements[key] ? "" : "text-muted-foreground"}>{ENTITLEMENT_LABELS[key]}</span>
              <span className="sr-only">{billing.entitlements[key] ? "included" : "not included"}</span>
            </li>
          ))}
        </ul>
      </SettingsSection>

      {billing.activeGrants.length > 0 ? (
        <SettingsSection card title="Granted by Nidus">
          <ul className="flex flex-col gap-2 text-sm">
            {billing.activeGrants.map((grant) => (
              <li key={grant.id} className="flex items-center gap-2">
                <Gift aria-hidden className="size-4 text-primary" />
                {grant.label}: {grant.endsAt ? `until ${formatDate(grant.endsAt)}` : "No end date"}
              </li>
            ))}
          </ul>
        </SettingsSection>
      ) : null}
    </Page>
  );
}
