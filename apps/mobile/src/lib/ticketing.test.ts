import { describe, expect, it } from "vitest";
import {
  buildEndpointUrl,
  cleanProviderFields,
  cleanProviderSecrets,
  defaultProblemReportSelection,
  formatTicketNumber,
  isTicketingProvider,
  openInProviderLabel,
  problemTicketChannelLabel,
  ticketingProviderLabel,
} from "./ticketing";

describe("ticketing mobile helpers", () => {
  it("recognizes all six ticketing providers", () => {
    for (const provider of ["freshdesk", "halopsa", "connectwise", "autotask", "zendesk", "jira_sm"]) {
      expect(isTicketingProvider(provider)).toBe(true);
    }
    expect(isTicketingProvider("intune")).toBe(false);
    expect(isTicketingProvider("datto")).toBe(false);
    expect(isTicketingProvider(null)).toBe(false);
  });

  it("formats ticket numbers per provider", () => {
    expect(formatTicketNumber("1234", "freshdesk")).toBe("#1234");
    expect(formatTicketNumber("#5678", "halopsa")).toBe("#5678");
    expect(formatTicketNumber("901", "connectwise")).toBe("#901");
    expect(formatTicketNumber("T20261224.0001", "autotask")).toBe("T20261224.0001");
    expect(formatTicketNumber("44", "zendesk")).toBe("#44");
    expect(formatTicketNumber("IT-142", "jira_sm")).toBe("IT-142");
    expect(formatTicketNumber("HELP-9")).toBe("HELP-9");
    expect(formatTicketNumber("  ")).toBe("");
  });

  it("resolves provider labels and open action text", () => {
    expect(ticketingProviderLabel("jira_sm")).toBe("Jira Service Management");
    expect(ticketingProviderLabel("halopsa")).toBe("HaloPSA");
    expect(ticketingProviderLabel("freshdesk", "Custom Desk")).toBe("Custom Desk");
    expect(ticketingProviderLabel("unknown")).toBe("Ticketing");
    expect(openInProviderLabel("connectwise")).toBe("Open in ConnectWise");
    expect(openInProviderLabel("zendesk", "Zendesk")).toBe("Open in Zendesk");
  });

  it("builds endpoint URLs cleanly without double slashes", () => {
    expect(buildEndpointUrl("https://acme.convex.site/", "/ticketing/sidebar/halopsa/acme")).toBe(
      "https://acme.convex.site/ticketing/sidebar/halopsa/acme",
    );
    expect(buildEndpointUrl("https://acme.convex.site", "ticketing/webhook/zendesk/acme")).toBe(
      "https://acme.convex.site/ticketing/webhook/zendesk/acme",
    );
    expect(buildEndpointUrl("", "/ticketing/sidebar/halopsa/acme")).toBeNull();
    expect(buildEndpointUrl("https://acme.convex.site", null)).toBeNull();
  });

  it("cleans provider fields and omits blank secrets", () => {
    expect(cleanProviderFields({ baseUrl: " https://halo.example.com ", clientId: " abc " })).toEqual({
      baseUrl: "https://halo.example.com",
      clientId: "abc",
    });
    expect(cleanProviderSecrets({ apiToken: "   ", webhookSecret: "" })).toBeUndefined();
    expect(cleanProviderSecrets({ apiToken: " tok_123 ", webhookSecret: "  " })).toEqual({
      apiToken: "tok_123",
    });
  });

  it("selects default problem reporting channel and label", () => {
    expect(
      defaultProblemReportSelection({
        maintenanceOn: false,
        ticketingAvailable: true,
        ticketingProviders: [{ provider: "halopsa", label: "HaloPSA" }],
      }),
    ).toEqual({
      ticketingAvailable: true,
      channel: "ticket",
      provider: "halopsa",
    });

    expect(
      defaultProblemReportSelection({
        maintenanceOn: true,
        ticketingAvailable: true,
        ticketingProviders: [
          { provider: "freshdesk", label: "Freshdesk" },
          { provider: "jira_sm", label: "Jira Service Management" },
        ],
      }),
    ).toEqual({
      ticketingAvailable: true,
      channel: "repair",
      provider: "freshdesk",
    });

    expect(problemTicketChannelLabel([{ provider: "zendesk", label: "Zendesk" }])).toBe("Open a Zendesk ticket");
    expect(
      problemTicketChannelLabel([
        { provider: "zendesk", label: "Zendesk" },
        { provider: "jira_sm", label: "Jira Service Management" },
      ]),
    ).toBe("Open a support ticket");
    expect(problemTicketChannelLabel([])).toBe("Open a support ticket");
  });
});
