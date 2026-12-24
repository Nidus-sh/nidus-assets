import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { TICKET_CLASSIFICATION_LABELS, TICKET_CLASSIFICATIONS, type TicketClassification } from "@itam/shared";
import { useRouter } from "expo-router";
import { Alert, Linking } from "react-native";
import { useMutation, useRun } from "~/lib/data";
import { formatDate } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { formatTicketNumber, openInProviderLabel, ticketingProviderLabel } from "~/lib/ticketing";
import { NavRow } from "./ui";

type Ticket = {
  id: string;
  provider?: string | null;
  providerLabel?: string | null;
  href?: string | null;
  external: {
    ticketId?: string;
    freshdeskTicketId: string;
    subject: string;
    status: string;
    openedAt: number;
    url?: string | null;
  };
  itam: { classification: string; links: { assetId: string; assetTag: string; assetName: string }[] };
};

/** A support ticket from any connected ticketing provider: open it, open its assets, or classify it. */
export function TicketRow({ ticket }: { ticket: Ticket }) {
  const router = useRouter();
  const { can } = useSession();
  const { run } = useRun();
  const classify = useMutation(api.support.classify);
  const href = ticket.href ?? ticket.external.url ?? null;
  const label = TICKET_CLASSIFICATION_LABELS[ticket.itam.classification as TicketClassification] ?? ticket.itam.classification;
  const ticketNumber = formatTicketNumber(ticket.external.ticketId ?? ticket.external.freshdeskTicketId, ticket.provider);
  const providerName = ticketingProviderLabel(ticket.provider, ticket.providerLabel);
  const statusText = `${ticket.external.status.charAt(0).toUpperCase()}${ticket.external.status.slice(1)}`;
  return (
    <NavRow
      title={`${ticketNumber} ${ticket.external.subject}`.trim()}
      subtitle={[
        `${providerName} · ${statusText} · ${formatDate(ticket.external.openedAt)}`,
        ...ticket.itam.links.map((link) => `${link.assetTag} ${link.assetName}`),
      ].join("\n")}
      value={label}
      onPress={() =>
        Alert.alert(ticket.external.subject, `${providerName} · ${ticketNumber}`, [
          ...(href
            ? [{ text: openInProviderLabel(ticket.provider, ticket.providerLabel), onPress: () => void Linking.openURL(href) }]
            : []),
          ...ticket.itam.links.map((link) => ({ text: `Open ${link.assetTag}`, onPress: () => router.push(routes.asset(link.assetId)) })),
          ...(can("support.write")
            ? TICKET_CLASSIFICATIONS.filter((value) => value !== ticket.itam.classification).map((value) => ({
                text: `Mark as ${TICKET_CLASSIFICATION_LABELS[value]}`,
                onPress: () => void run(() => classify({ ticketId: ticket.id as Id<"tickets">, classification: value })),
              }))
            : []),
          { text: "Cancel", style: "cancel" as const },
        ])
      }
    />
  );
}
