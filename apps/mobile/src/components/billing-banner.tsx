import { api } from "@itam/convex/api";
import { useRouter } from "expo-router";
import { useState } from "react";
import { ActionRow, NavRow, Section } from "~/components/ui";
import { DashboardCard, DashboardRow } from "~/components/wide-home";
import { useLive } from "~/lib/data";
import { formatDate, formatMoney, whole } from "~/lib/format";
import { daysLeft } from "~/lib/purchases";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

function useBillingNoticeState() {
  const { access, can, isDemo } = useSession();
  const theme = useTheme();
  const [dismissed, setDismissed] = useState<string | null>(null);

  const enabled = access?.status === "allowed" && !isDemo;
  const paymentQuery = useLive(api.billing.paymentNotice, enabled ? {} : "skip");
  const capQuery = useLive(api.billing.capNotice, enabled ? {} : "skip");
  const trialQuery = useLive(api.billing.trialNotice, enabled ? {} : "skip");

  if (!enabled) return null;
  const payment = paymentQuery.data;
  const cap = capQuery.data;
  const trial = trialQuery.data;
  const canManage = can("admin.access");

  const notice = (() => {
    if (payment) {
      return {
        key: "payment",
        icon: "warning" as const,
        color: theme.danger,
        text:
          payment.source === "apple"
            ? "Your last App Store renewal did not go through. Everything keeps working while Apple retries."
            : payment.source === "google"
              ? "Your last Google Play renewal did not go through. Everything keeps working while Google Play retries."
              : "Your last payment did not go through. Everything keeps working while Stripe retries.",
        dismissable: false,
        action: canManage ? "Open billing" : null,
      };
    }
    if (cap && (cap.level === "grace" || cap.level === "over") && cap.cap != null) {
      const billed = cap.overage != null;
      const baseText = billed
        ? `You have ${whole(cap.count)} assets on a ${whole(cap.cap)} plan (${whole(cap.overage!.extra)} extra at ${formatMoney(cap.overage!.perAssetMinor)} each).`
        : cap.level === "grace"
          ? `You have ${whole(cap.count)} assets on a ${whole(cap.cap)} limit (allowance up to ${whole(cap.graceLimit ?? cap.cap)} until ${cap.graceEndsAt ? formatDate(cap.graceEndsAt) : "the end of grace"}).`
          : `You have ${whole(cap.count)} assets on a ${whole(cap.cap)} limit. Asset work carries on.`;
      return {
        key: `cap:${cap.level}`,
        icon: billed ? ("addCircle" as const) : ("warning" as const),
        color: billed ? theme.tint : theme.warning,
        text: canManage || billed ? baseText : `${baseText} An admin can upgrade.`,
        dismissable: billed,
        action: cap.canManage ? "See plans" : null,
      };
    }
    if (trial) {
      const urgent = trial.trialEndsAt - Date.now() <= 3 * 86_400_000;
      const text = urgent
        ? `${trial.planLabel} trial, ${daysLeft(trial.trialEndsAt)}. After ${formatDate(trial.trialEndsAt)} this company moves to Free limits unless you choose a plan.`
        : `${trial.planLabel} trial, ${daysLeft(trial.trialEndsAt)}.`;
      return {
        key: `trial:${trial.trialEndsAt}`,
        icon: "sparkles" as const,
        color: urgent ? theme.warning : theme.tint,
        text,
        dismissable: !urgent,
        action: canManage ? "Choose a plan" : null,
      };
    }
    if (cap && cap.level === "near" && cap.cap != null) {
      const baseText = `You have ${whole(cap.count)} of ${whole(cap.cap)} included assets.`;
      return {
        key: `cap:near:${cap.cap}`,
        icon: "warning" as const,
        color: theme.warning,
        text: canManage ? baseText : `${baseText} An admin can upgrade.`,
        dismissable: true,
        action: cap.canManage ? "See plans" : null,
      };
    }
    return null;
  })();

  if (!notice || notice.key === dismissed) return null;
  return { notice, dismiss: () => setDismissed(notice.key) };
}

/**
 * The web's cap, trial and payment banners (#97–#99) inside the Home screen:
 * a failed renewal, the asset cap, or trial days left — one at a time, most urgent first.
 */
export function BillingBanner() {
  const router = useRouter();
  const state = useBillingNoticeState();
  if (!state) return null;
  const { notice, dismiss } = state;

  return (
    <Section>
      <NavRow
        icon={notice.icon}
        iconColor={notice.color}
        title={notice.text}
        value={notice.action ?? undefined}
        onPress={notice.action ? () => router.push("/account/billing") : undefined}
      />
      {notice.dismissable ? <ActionRow label="Hide for now" onPress={dismiss} /> : null}
    </Section>
  );
}

/** Wide dashboard card variant for iPad, unfolded foldables, and Android tablets. */
export function WideBillingBanner() {
  const router = useRouter();
  const state = useBillingNoticeState();
  if (!state) return null;
  const { notice, dismiss } = state;

  return (
    <DashboardCard title="Plan & billing" icon={notice.icon} tint={notice.color}>
      <DashboardRow
        title={notice.text}
        value={notice.action ?? undefined}
        onPress={notice.action ? () => router.push("/account/billing") : undefined}
      />
      {notice.dismissable ? <DashboardRow title="Hide for now" onPress={dismiss} /> : null}
    </DashboardCard>
  );
}
