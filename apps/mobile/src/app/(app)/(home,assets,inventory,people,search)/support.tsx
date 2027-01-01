import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { TICKETING_PROVIDER_LABELS, type TicketingProvider } from "@itam/shared";
import { Picker } from "@expo/ui";
import { Stack } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { HeaderButton } from "~/components/header";
import { TicketRow } from "~/components/tickets";
import { toolbarIcons } from "~/components/toolbar";
import { FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { ScreenOptions, useIsSelected, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

/** Support tickets linked to assets across all ticketing providers, replacement reviews, and recurring issues. */
export default function SupportScreen() {
  const router = useListRouter();
  const isSelected = useIsSelected();
  const theme = useTheme();
  const { can } = useSession();
  const { run } = useRun();
  const inColumn = Boolean(useListColumn());
  const [providerFilter, setProviderFilter] = useState<"all" | TicketingProvider>("all");
  const overview = useLive(api.support.overview, providerFilter === "all" ? {} : { provider: providerFilter });
  const recommend = useMutation(api.support.recommendReplacement);
  const dismiss = useMutation(api.support.dismissReview);
  if (overview.status === "loading") return <Loading />;
  if (overview.status === "error") return <Message icon="warning" title="Couldn't load" message={overview.error} />;
  const o = overview.data;
  const open = o.reviews.filter((review) => review.status === "open");
  const connected = o.connectedProviders ?? [];
  const hasConnectedProvider = connected.length > 0 || o.connector.enabled;

  // Build provider filter options from connected providers plus any providers already on tickets.
  const filterProviders = new Map<TicketingProvider, string>();
  for (const item of connected) {
    filterProviders.set(item.provider, item.label);
  }
  for (const ticket of o.tickets) {
    if (ticket.provider) {
      filterProviders.set(ticket.provider, ticket.providerLabel ?? TICKETING_PROVIDER_LABELS[ticket.provider]);
    }
  }
  if (providerFilter !== "all" && !filterProviders.has(providerFilter)) {
    filterProviders.set(providerFilter, TICKETING_PROVIDER_LABELS[providerFilter]);
  }
  const showFilter = filterProviders.size > 1 || providerFilter !== "all";

  const openLinkTicket = () =>
    router.push(routes.linkTicket(providerFilter === "all" ? undefined : { provider: providerFilter }));

  return (
    <>
      <ScreenOptions
        options={{ title: "Support" }}
        columnRight={can("support.write") ? () => <HeaderButton icon="link" label="Link ticket" onPress={openLinkTicket} /> : undefined}
      />
      {!inColumn && can("support.write") ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon={toolbarIcons.link()}
            accessibilityLabel="Link ticket"
            onPress={openLinkTicket}
          />
        </Stack.Toolbar>
      ) : null}
      <FormScreen>
        {!hasConnectedProvider ? (
          <Section>
            <NavRow
              icon="info"
              title="No ticketing provider is connected. An admin can set one up under Admin → Integrations."
            />
          </Section>
        ) : null}
        {showFilter ? (
          <Section>
            <Picker
              selectedValue={providerFilter}
              onValueChange={(value) => setProviderFilter(String(value) as "all" | TicketingProvider)}
            >
              <Picker.Item label="Provider: All" value="all" />
              {Array.from(filterProviders.entries()).map(([provider, label]) => (
                <Picker.Item key={provider} label={`Provider: ${label}`} value={provider} />
              ))}
            </Picker>
          </Section>
        ) : null}
        {open.length > 0 ? (
          <Section title="Replacement reviews">
            {open.map((review) => (
              <NavRow
                key={review.id}
                icon="warning"
                iconColor={theme.warning}
                title={`${review.assetTag} · ${review.assetName}`}
                subtitle={`${whole(review.liveQualifyingTicketCount)} tickets in 90 days`}
                onPress={() =>
                  Alert.alert(`${review.assetTag} · ${review.assetName}`, `${whole(review.liveQualifyingTicketCount)} tickets in 90 days`, [
                    { text: "Open asset", onPress: () => router.push(routes.asset(review.assetId)) },
                    ...(can("support.write")
                      ? [
                          { text: "Recommend replacement", onPress: () => void run(() => recommend({ reviewId: review.id as Id<"reliabilityReviews"> })) },
                          { text: "Dismiss review", style: "destructive" as const, onPress: () => void run(() => dismiss({ reviewId: review.id as Id<"reliabilityReviews"> })) },
                        ]
                      : []),
                    { text: "Cancel", style: "cancel" as const },
                  ])
                }
              />
            ))}
          </Section>
        ) : null}
        {o.recurringSignals.length > 0 ? (
          <Section title="Recurring issues">
            {o.recurringSignals.map((signal) => (
              <NavRow
                key={signal.assetId}
                title={`${signal.assetTag} · ${signal.assetName}`}
                value={`${whole(signal.recurringIncidentCount)} ${signal.recurringClassification ?? ""}`.trim()}
                onPress={() => router.push(routes.asset(signal.assetId))}
                selected={isSelected(routes.asset(signal.assetId))}
              />
            ))}
          </Section>
        ) : null}
        {can("assets.read") ? (
          <Section title="AI insights">
            <NavRow
              icon="sparkles"
              title="Ticket summary & recurring hardware (AI)"
              subtitle="Summarize linked tickets by model and location"
              onPress={() => router.push(routes.ticketSummaries())}
            />
          </Section>
        ) : null}
        <Section title="Tickets">
          {o.tickets.length === 0 ? <InfoRow label="No tickets yet" value="" /> : null}
          {o.tickets.map((ticket) => (
            <TicketRow key={ticket.id} ticket={ticket} />
          ))}
        </Section>
      </FormScreen>
    </>
  );
}
