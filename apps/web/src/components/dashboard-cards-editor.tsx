import { api } from "@itam/convex/api";
import { readConvexError, type DashboardCard } from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { BlockSkeleton } from "~/components/loading";
import { SettingsRow } from "~/components/settings-section";
import { Switch } from "~/components/ui/switch";

const CARD_DETAILS: Record<DashboardCard, string> = {
  tasks: "Acknowledgments waiting for you, open discrepancies, devices waiting for approval, and reviews.",
  upcoming_handoffs: "Assets held for a future checkout date.",
  asset_kpis: "Active, assigned, in stock, and source-absent counts. Archived assets stay out.",
  alerts: "Unread alerts, including how many are urgent.",
  reliability: "Open five-in-90 reviews and assets recommended for replacement.",
  integrations: "Last sync for each integration that is turned on: Intune, Datto RMM, Jamf Pro, Kandji, Google Workspace, and ticketing.",
  financial: "Book value where a purchase date and cost exist, plus warranties ending soon.",
};

/**
 * Which dashboard sections this user sees, as rows for a `flush` SettingsSection.
 * Saved per user, per company, on every change.
 */
export function DashboardCardsEditor() {
  const dashboard = useQuery(api.reporting.dashboard, {});
  const setLayout = useMutation(api.reporting.setDashboardLayout);
  const [pending, setPending] = useState(false);

  if (dashboard === undefined) {
    return <BlockSkeleton bordered={false} lines={4} label="Loading dashboard sections…" className="p-5" />;
  }

  const cards = dashboard.cards.filter((card) => card.available);
  const hiddenKeys = cards.filter((card) => card.hidden).map((card) => card.key);

  if (cards.length === 0) {
    return <p className="p-5 text-sm text-muted-foreground">No dashboard sections are available for your role.</p>;
  }

  return (
    <>
      {cards.map((card) => (
        <SettingsRow
          key={card.key}
          htmlFor={`dashboard-${card.key}`}
          title={card.label}
          description={CARD_DETAILS[card.key as DashboardCard]}
          control={
            <Switch
              id={`dashboard-${card.key}`}
              checked={!card.hidden}
              disabled={pending}
              onCheckedChange={(checked) => {
                const next = checked ? hiddenKeys.filter((key) => key !== card.key) : [...hiddenKeys, card.key];
                setPending(true);
                void setLayout({ hiddenCardKeys: next })
                  .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the dashboard.")))
                  .finally(() => setPending(false));
              }}
            />
          }
        />
      ))}
    </>
  );
}
