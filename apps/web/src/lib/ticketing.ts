import type { TicketingProvider } from "@itam/shared";

export type TicketingFieldSpec = {
  key: string;
  label: string;
  placeholder: string;
  hint?: string;
  required?: boolean;
};

export type TicketingSecretSpec = {
  key: string;
  label: string;
  required?: boolean;
  hint?: string;
};

export type TicketingProviderCopy = {
  label: string;
  intro: string;
  fields: readonly TicketingFieldSpec[];
  secrets: readonly TicketingSecretSpec[];
  ticketPlaceholder: string;
  webhookSteps: readonly string[];
  sidebarHint: string;
};

export const TICKETING_PROVIDER_ORDER: readonly TicketingProvider[] = [
  "freshdesk",
  "halopsa",
  "connectwise",
  "autotask",
  "zendesk",
  "jira_sm",
];

export const TICKETING_PROVIDER_COPY: Record<TicketingProvider, TicketingProviderCopy> = {
  freshdesk: {
    label: "Freshdesk",
    intro:
      "Connect your Freshdesk helpdesk to import new tickets, link them by asset tag, open tickets from assets, and power the Freshdesk sidebar app.",
    fields: [
      { key: "domain", label: "Freshdesk domain", placeholder: "acme.freshdesk.com", required: true },
      {
        key: "assetTagField",
        label: "Asset tag field",
        placeholder: "cf_asset_tag",
        hint: "Optional custom field. Subject text can also carry a tag.",
      },
    ],
    secrets: [
      { key: "apiKey", label: "API key", required: true },
      { key: "webhookSecret", label: "Webhook secret", required: true },
    ],
    ticketPlaceholder: "1234 or https://acme.freshdesk.com/a/tickets/1234",
    webhookSteps: [
      "In Freshdesk, open Admin → Workflows → Automations → Ticket Creation and add a rule for new tickets.",
      "Action: Trigger webhook, method POST, URL above, encoding JSON, content Simple (Ticket ID, Subject, Status, Description, Ticket URL, Requester email, and any asset tag custom field).",
      "Add header Authorization: Bearer followed by the webhook secret saved here.",
      "The API key is for hourly sync, ticket creation, and lookup. Use an agent key that can view tickets.",
    ],
    sidebarHint:
      "Use the sidebar token in the Freshdesk sidebar app, not the webhook secret. It looks up assets and links tickets, cannot create tickets, and rotates when the webhook secret changes.",
  },
  halopsa: {
    label: "HaloPSA",
    intro:
      "Connect HaloPSA using an API application (Configuration → Integrations → HaloPSA API → Applications, Client ID and Secret with read:tickets and edit:tickets).",
    fields: [
      { key: "baseUrl", label: "HaloPSA URL", placeholder: "https://yourco.halopsa.com", required: true },
      { key: "clientId", label: "Client ID", placeholder: "", required: true },
      {
        key: "tenant",
        label: "Tenant (optional)",
        placeholder: "yourco",
        hint: "Required on hosted multi-tenant HaloPSA instances.",
      },
      {
        key: "ticketTypeId",
        label: "Default ticket type ID (optional)",
        placeholder: "1",
        hint: "Used when Nidus opens a new ticket in HaloPSA.",
      },
      {
        key: "assetTagField",
        label: "Asset tag field (optional)",
        placeholder: "CFassetTag",
        hint: "Optional HaloPSA custom field name. Subject text can also carry a tag.",
      },
    ],
    secrets: [
      { key: "clientSecret", label: "Client secret", required: true },
      {
        key: "webhookSecret",
        label: "Webhook / sidebar secret (optional)",
        hint: "Set to enable inbound webhooks and the HaloPSA custom tab / sidebar endpoint.",
      },
    ],
    ticketPlaceholder: "1234 or https://yourco.halopsa.com/tickets?id=1234",
    webhookSteps: [
      "In HaloPSA, open Configuration → Integrations → Webhooks and add a webhook for Ticket Created / Updated.",
      "Set POST to the Webhook URL above with header Authorization: Bearer followed by your webhook secret.",
      "Hourly sync also imports new tickets automatically once saved.",
    ],
    sidebarHint:
      "Use the Sidebar URL and Sidebar token in a HaloPSA custom tab or integration panel. Send GET ?assetTag= or ?ticketId= to view linked assets, or POST to link a ticket.",
  },
  connectwise: {
    label: "ConnectWise",
    intro:
      "Connect ConnectWise PSA (Manage) using an API member (System → Members → API Members → API Keys) and a ConnectWise Developer Client ID.",
    fields: [
      { key: "siteUrl", label: "ConnectWise URL", placeholder: "https://na.myconnectwise.net", required: true },
      { key: "companyId", label: "Company ID", placeholder: "yourco", required: true },
      { key: "publicKey", label: "Public API key", placeholder: "", required: true },
      {
        key: "clientId",
        label: "Client ID",
        placeholder: "00000000-0000-0000-0000-000000000000",
        required: true,
        hint: "GUID from the ConnectWise Developer Portal.",
      },
      {
        key: "boardName",
        label: "Default service board (optional)",
        placeholder: "Help Desk",
        hint: "Board used when Nidus creates a new service ticket.",
      },
      {
        key: "assetTagField",
        label: "Asset tag custom field (optional)",
        placeholder: "Asset Tag",
        hint: "Optional custom field caption. Summary text can also carry a tag.",
      },
    ],
    secrets: [
      { key: "privateKey", label: "Private API key", required: true },
      {
        key: "webhookSecret",
        label: "Webhook / sidebar secret (optional)",
        hint: "Set to enable ConnectWise callbacks and the pod / sidebar lookup endpoint.",
      },
    ],
    ticketPlaceholder: "1234 or ConnectWise service ticket URL",
    webhookSteps: [
      "In ConnectWise PSA, create a Callback Entry for service tickets pointing to the Webhook URL above.",
      "Send Authorization: Bearer followed by the webhook secret saved here.",
      "Hourly sync also imports new service tickets automatically.",
    ],
    sidebarHint:
      "Use the Sidebar URL and Sidebar token in a ConnectWise custom pod or hosted integration panel to view an asset or link a ticket.",
  },
  autotask: {
    label: "Autotask",
    intro:
      "Connect Datto Autotask PSA using an API User (Admin → Account Settings & Users → Resources/Users → New API User) with your zone URL and tracking identifier.",
    fields: [
      {
        key: "zoneUrl",
        label: "Autotask zone URL",
        placeholder: "https://webservices5.autotask.net",
        required: true,
        hint: "Your Autotask REST API zone host.",
      },
      { key: "username", label: "API user (username)", placeholder: "api-user@yourco.com", required: true },
      {
        key: "integrationCode",
        label: "API tracking identifier",
        placeholder: "",
        required: true,
        hint: "Custom integration code from the Autotask API User.",
      },
      {
        key: "companyId",
        label: "Default account ID (optional)",
        placeholder: "0",
        hint: "Numeric Autotask company ID used when opening tickets from Nidus (0 for your own company).",
      },
      {
        key: "queueId",
        label: "Default queue ID (optional)",
        placeholder: "",
        hint: "Optional numeric queue ID for tickets opened from Nidus.",
      },
      {
        key: "assetTagField",
        label: "Asset tag UDF name (optional)",
        placeholder: "Asset Tag",
        hint: "Optional ticket user-defined field. Title text can also carry a tag.",
      },
    ],
    secrets: [
      { key: "secret", label: "API secret", required: true },
      {
        key: "webhookSecret",
        label: "Webhook / sidebar secret (optional)",
        hint: "Set to enable inbound webhooks and the LiveLink / sidebar lookup endpoint.",
      },
    ],
    ticketPlaceholder: "T20261224.0001, 1234, or Autotask ticket URL",
    webhookSteps: [
      "In Autotask, configure a Ticket Callout or Workflow webhook to POST JSON to the Webhook URL above.",
      "Include header Authorization: Bearer followed by the webhook secret saved here.",
      "Hourly sync also pulls new tickets automatically.",
    ],
    sidebarHint:
      "Use the Sidebar URL and Sidebar token from an Autotask LiveLink or companion panel to query linked assets by ?assetTag= or ?ticketId=.",
  },
  zendesk: {
    label: "Zendesk",
    intro:
      "Connect Zendesk Support using an agent email and API token (Admin Center → Apps and integrations → APIs → Zendesk API → Token access).",
    fields: [
      {
        key: "subdomain",
        label: "Zendesk subdomain",
        placeholder: "yourco",
        required: true,
        hint: "Subdomain or full host (yourco or yourco.zendesk.com).",
      },
      { key: "email", label: "Agent email", placeholder: "it@yourco.com", required: true },
      {
        key: "assetTagField",
        label: "Asset tag custom field ID (optional)",
        placeholder: "123456789",
        hint: "Optional numeric Zendesk ticket field ID. Subject text can also carry a tag.",
      },
    ],
    secrets: [
      { key: "apiToken", label: "API token", required: true },
      {
        key: "webhookSecret",
        label: "Webhook / sidebar secret (optional)",
        hint: "Set to enable Zendesk trigger webhooks and the Zendesk sidebar app endpoint.",
      },
    ],
    ticketPlaceholder: "1234 or https://yourco.zendesk.com/agent/tickets/1234",
    webhookSteps: [
      "In Zendesk Admin Center, open Apps and integrations → Webhooks and add a POST webhook for the URL above with Bearer token auth using your webhook secret.",
      "Attach the webhook to a Ticket Created trigger sending ticket id, subject, status, description, requester email, and url.",
      "Hourly sync also imports new tickets automatically.",
    ],
    sidebarHint:
      "Use the Sidebar URL and Sidebar token in a Zendesk ticket sidebar app to look up assets and link tickets without exposing the webhook secret.",
  },
  jira_sm: {
    label: "Jira Service Management",
    intro:
      "Connect Jira Service Management Cloud using your Atlassian site URL, account email, and an Atlassian API token (id.atlassian.com → Security → API tokens).",
    fields: [
      { key: "siteUrl", label: "Atlassian site URL", placeholder: "https://yourco.atlassian.net", required: true },
      { key: "email", label: "Atlassian account email", placeholder: "it@yourco.com", required: true },
      {
        key: "projectKey",
        label: "Default project key (optional)",
        placeholder: "IT",
        hint: "Service project key used when creating issues from Nidus and filtering sync.",
      },
      {
        key: "issueType",
        label: "Default issue type (optional)",
        placeholder: "Incident",
        hint: "Issue type used when opening a ticket from Nidus (defaults to Incident or Service Request).",
      },
      {
        key: "assetTagField",
        label: "Asset tag custom field ID (optional)",
        placeholder: "customfield_10050",
        hint: "Optional Jira custom field ID. Summary text can also carry a tag.",
      },
    ],
    secrets: [
      { key: "apiToken", label: "Atlassian API token", required: true },
      {
        key: "webhookSecret",
        label: "Webhook / sidebar secret (optional)",
        hint: "Set to enable Jira automation webhooks and the issue glance / sidebar lookup endpoint.",
      },
    ],
    ticketPlaceholder: "IT-123 or https://yourco.atlassian.net/browse/IT-123",
    webhookSteps: [
      "In Jira Service Management, open Project settings → Automation and add a rule triggered on Issue created.",
      "Add action Send web request (POST) to the Webhook URL above with header Authorization: Bearer followed by your webhook secret.",
      "Hourly sync also imports new issues automatically.",
    ],
    sidebarHint:
      "Use the Sidebar URL and Sidebar token in a Forge issue glance or sidebar panel to look up linked assets (?assetTag= or ?ticketId=) and link issues.",
  },
};

/**
 * Formats an external ticket identifier cleanly across providers.
 * Jira issue keys (`IT-123`) and Autotask ticket numbers (`T20261224.0001`)
 * already carry a prefix, so they render as-is; numeric IDs get `#`.
 */
export function formatTicketRef(provider: string | null | undefined, ticketId: string): string {
  const clean = ticketId.trim().replace(/^#/, "");
  if (!clean) return "";
  if (provider === "jira_sm") return clean;
  if (/^\d+$/.test(clean)) return `#${clean}`;
  return clean;
}

/** Concise connector summary for the Support page stat tile. */
export function summarizeConnectedProviders(
  connected: ReadonlyArray<{ provider: string; label: string }>,
  fallbackEnabled = false,
): string {
  if (connected.length === 0) {
    return fallbackEnabled ? "Ticketing import on" : "No ticketing connector on";
  }
  if (connected.length === 1) {
    return `${connected[0]!.label} import on`;
  }
  if (connected.length === 2) {
    return `${connected[0]!.label} and ${connected[1]!.label} on`;
  }
  return `${connected.length} ticketing connectors on`;
}

/** Pick the initial provider for ticket creation or manual link dialogs. */
export function defaultTicketingProvider(
  connected: ReadonlyArray<{ provider: TicketingProvider }>,
  fallback: TicketingProvider = "freshdesk",
): TicketingProvider {
  return connected[0]?.provider ?? fallback;
}

/** Check whether all required credentials are saved for a ticketing provider. */
export function providerCredentialsReady(
  provider: TicketingProvider,
  secretsConfigured: Record<string, boolean>,
): boolean {
  const requiredSecrets = TICKETING_PROVIDER_COPY[provider].secrets.filter((s) => s.required);
  if (requiredSecrets.length === 0) return true;
  return requiredSecrets.every((s) => Boolean(secretsConfigured[s.key]));
}
