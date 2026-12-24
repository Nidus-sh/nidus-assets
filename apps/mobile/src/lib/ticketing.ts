import {
  isTicketingProvider as sharedIsTicketingProvider,
  TICKETING_PROVIDER_LABELS,
  TICKETING_PROVIDERS,
  type TicketingProvider,
} from "@itam/shared";

/**
 * Helpers for multi-provider ticketing UI across Expo mobile screens.
 */

export { TICKETING_PROVIDERS };
export type MobileTicketingProvider = TicketingProvider;

const NUMERIC_TICKET_PATTERN = /^\d+$/;

export function isTicketingProvider(provider: string | null | undefined): provider is TicketingProvider {
  return !!provider && sharedIsTicketingProvider(provider);
}

export function ticketingProviderLabel(provider?: string | null, explicitLabel?: string | null): string {
  const explicit = explicitLabel?.trim();
  if (explicit) return explicit;
  if (provider && sharedIsTicketingProvider(provider)) return TICKETING_PROVIDER_LABELS[provider];
  return "Ticketing";
}

export function openInProviderLabel(provider?: string | null, explicitLabel?: string | null): string {
  return `Open in ${ticketingProviderLabel(provider, explicitLabel)}`;
}

/**
 * Formats an external ticket identifier cleanly:
 * numeric IDs render with a single `#` (`#1234`); alphanumeric keys (`IT-123`, `T20261224.0001`) stay as-is.
 */
export function formatTicketNumber(ticketId: string | null | undefined, provider?: string | null): string {
  const trimmed = (ticketId ?? "").trim();
  if (!trimmed) return "";
  const withoutHash = trimmed.replace(/^#+/, "");
  if (!withoutHash) return "";
  if (provider === "jira_sm" || !NUMERIC_TICKET_PATTERN.test(withoutHash)) {
    return withoutHash;
  }
  return `#${withoutHash}`;
}

/** Joins the Convex HTTP site URL with a relative webhook or sidebar path. */
export function buildEndpointUrl(siteUrl: string | null | undefined, path: string | null | undefined): string | null {
  const base = (siteUrl ?? "").trim().replace(/\/+$/, "");
  const suffix = (path ?? "").trim();
  if (!base || !suffix) return null;
  return `${base}${suffix.startsWith("/") ? suffix : `/${suffix}`}`;
}

/** Trims field values for provider settings save payloads. */
export function cleanProviderFields(fields: Record<string, string>): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    cleaned[key] = value.trim();
  }
  return cleaned;
}

/** Trims secret values and omits blank entries so saved secrets are preserved. */
export function cleanProviderSecrets(secrets: Record<string, string>): Record<string, string> | undefined {
  const cleaned: Record<string, string> = {};
  let hasAny = false;
  for (const [key, value] of Object.entries(secrets)) {
    const trimmed = value.trim();
    if (trimmed) {
      cleaned[key] = trimmed;
      hasAny = true;
    }
  }
  return hasAny ? cleaned : undefined;
}

export type ProblemReportingState = {
  maintenanceOn: boolean;
  ticketingAvailable?: boolean;
  freshdeskAvailable?: boolean;
  ticketingProviders?: ReadonlyArray<{ provider: TicketingProvider; label: string }>;
};

export function isProblemTicketingAvailable(reporting: ProblemReportingState): boolean {
  return Boolean(
    reporting.ticketingAvailable ??
      ((reporting.ticketingProviders && reporting.ticketingProviders.length > 0) || reporting.freshdeskAvailable),
  );
}

export function defaultProblemReportSelection(reporting: ProblemReportingState): {
  ticketingAvailable: boolean;
  channel: "repair" | "ticket";
  provider: TicketingProvider | undefined;
} {
  const ticketingAvailable = isProblemTicketingAvailable(reporting);
  const provider = reporting.ticketingProviders?.[0]?.provider;
  const channel = ticketingAvailable && !reporting.maintenanceOn ? "ticket" : "repair";
  return { ticketingAvailable, channel, provider };
}

export function problemTicketChannelLabel(
  providers?: ReadonlyArray<{ provider: string; label: string }>,
): string {
  if (providers && providers.length === 1) {
    return `Open a ${providers[0].label} ticket`;
  }
  return "Open a support ticket";
}
