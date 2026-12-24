import assert from "node:assert/strict";
import test from "node:test";
import {
  TICKETING_PROVIDER_COPY,
  TICKETING_PROVIDER_ORDER,
  defaultTicketingProvider,
  formatTicketRef,
  providerCredentialsReady,
  summarizeConnectedProviders,
} from "./ticketing.ts";

test("all 6 ticketing providers have fields, secrets, copy, and setup steps", () => {
  assert.deepEqual(TICKETING_PROVIDER_ORDER, [
    "freshdesk",
    "halopsa",
    "connectwise",
    "autotask",
    "zendesk",
    "jira_sm",
  ]);
  for (const provider of TICKETING_PROVIDER_ORDER) {
    const copy = TICKETING_PROVIDER_COPY[provider];
    assert.ok(copy.label.length > 0);
    assert.ok(copy.intro.length > 0);
    assert.ok(copy.fields.length > 0, `${provider} needs fields`);
    assert.ok(copy.secrets.some((secret) => secret.required), `${provider} needs at least one required secret`);
    assert.ok(copy.ticketPlaceholder.length > 0);
    assert.ok(copy.webhookSteps.length > 0);
    assert.ok(copy.sidebarHint.length > 0);
  }
});

test("formatTicketRef prefixes numeric ticket IDs and preserves keyed IDs", () => {
  assert.equal(formatTicketRef("freshdesk", "1234"), "#1234");
  assert.equal(formatTicketRef("freshdesk", "#1234"), "#1234");
  assert.equal(formatTicketRef("halopsa", "5678"), "#5678");
  assert.equal(formatTicketRef("connectwise", "9012"), "#9012");
  assert.equal(formatTicketRef("zendesk", "42"), "#42");
  assert.equal(formatTicketRef("jira_sm", "IT-123"), "IT-123");
  assert.equal(formatTicketRef("jira_sm", "#IT-123"), "IT-123");
  assert.equal(formatTicketRef("autotask", "T20261224.0001"), "T20261224.0001");
  assert.equal(formatTicketRef("autotask", "7788"), "#7788");
  assert.equal(formatTicketRef(null, ""), "");
});

test("summarizeConnectedProviders produces short plain summaries", () => {
  assert.equal(summarizeConnectedProviders([], false), "No ticketing connector on");
  assert.equal(summarizeConnectedProviders([], true), "Ticketing import on");
  assert.equal(
    summarizeConnectedProviders([{ provider: "halopsa", label: "HaloPSA" }]),
    "HaloPSA import on",
  );
  assert.equal(
    summarizeConnectedProviders([
      { provider: "freshdesk", label: "Freshdesk" },
      { provider: "zendesk", label: "Zendesk" },
    ]),
    "Freshdesk and Zendesk on",
  );
  assert.equal(
    summarizeConnectedProviders([
      { provider: "freshdesk", label: "Freshdesk" },
      { provider: "halopsa", label: "HaloPSA" },
      { provider: "jira_sm", label: "Jira Service Management" },
    ]),
    "3 ticketing connectors on",
  );
});

test("defaultTicketingProvider picks first connected or falls back to freshdesk", () => {
  assert.equal(defaultTicketingProvider([]), "freshdesk");
  assert.equal(defaultTicketingProvider([{ provider: "connectwise" }, { provider: "freshdesk" }]), "connectwise");
});

test("providerCredentialsReady checks all required secrets per provider", () => {
  assert.equal(providerCredentialsReady("freshdesk", { apiKey: true, webhookSecret: false }), false);
  assert.equal(providerCredentialsReady("freshdesk", { apiKey: true, webhookSecret: true }), true);
  assert.equal(providerCredentialsReady("halopsa", { clientSecret: true }), true);
  assert.equal(providerCredentialsReady("halopsa", { clientSecret: false, webhookSecret: true }), false);
  assert.equal(providerCredentialsReady("connectwise", { privateKey: true }), true);
  assert.equal(providerCredentialsReady("autotask", { secret: true }), true);
  assert.equal(providerCredentialsReady("zendesk", { apiToken: true }), true);
  assert.equal(providerCredentialsReady("jira_sm", { apiToken: true }), true);
});
