import { afterEach, describe, expect, test, vi } from "vitest";
import { outboundFetch, outboundInit } from "./lib/outbound";
import { canonicalSlackWebhook } from "./lib/slackSettings";
import { canonicalTeamsWebhook } from "./lib/teamsSettings";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("outbound fetch", () => {
  test("never follows redirects and always has a timeout, unless the caller sets its own", () => {
    const init = outboundInit({ method: "POST" });
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.method).toBe("POST");
    const own = new AbortController().signal;
    expect(outboundInit({ redirect: "error", signal: own })).toMatchObject({ redirect: "error", signal: own });
  });

  test("reads the global fetch on each call, so stubs apply", async () => {
    const seen: RequestInit[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      seen.push(init);
      return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
    });
    const response = await outboundFetch("https://contoso.webhook.office.com/webhookb2/x", { method: "POST" });
    expect(response.ok).toBe(false);
    expect(seen[0]).toMatchObject({ redirect: "manual", method: "POST" });
  });
});

describe("Teams webhook hosts", () => {
  test("Teams and Power Automate only", () => {
    expect(canonicalTeamsWebhook("https://contoso.webhook.office.com/webhookb2/abc")).toBe("https://contoso.webhook.office.com/webhookb2/abc");
    expect(canonicalTeamsWebhook("https://prod-12.westus.logic.azure.com:443/workflows/abc")).toBe("https://prod-12.westus.logic.azure.com/workflows/abc");
    expect(canonicalTeamsWebhook("https://default123.4f.environment.api.powerplatform.com/powerautomate/abc")).not.toBeNull();
    for (const bad of [
      "https://169.254.169.254/latest",
      "https://10.0.0.5/hook",
      "https://[fd00::1]/hook",
      "https://hooks.internal/x",
      "https://webhook.office.com.evil.example/x",
      "https://evilwebhook.office.com/x",
      "https://user:pw@contoso.webhook.office.com/x",
      "http://contoso.webhook.office.com/x",
    ]) {
      expect(canonicalTeamsWebhook(bad)).toBeNull();
    }
  });
});

describe("Slack webhook hosts", () => {
  test("Slack incoming and workflow webhooks only", () => {
    expect(canonicalSlackWebhook("https://hooks.slack.com/services/T000/B000/secret")).toBe(
      "https://hooks.slack.com/services/T000/B000/secret",
    );
    expect(canonicalSlackWebhook("https://hooks.slack-gov.com/services/T000/B000/secret")).toBe(
      "https://hooks.slack-gov.com/services/T000/B000/secret",
    );
    expect(canonicalSlackWebhook("https://hooks.slack.com/triggers/T000/1234/secret")).toBe(
      "https://hooks.slack.com/triggers/T000/1234/secret",
    );
    expect(canonicalSlackWebhook("https://hooks.slack.com/workflows/T000/1234/secret")).not.toBeNull();
    for (const bad of [
      "https://169.254.169.254/services/a/b/c",
      "https://10.0.0.5/services/a/b/c",
      "https://hooks.slack.com/",
      "https://hooks.slack.com/services/",
      "https://hooks.slack.com/api/chat.postMessage",
      "https://hooks.slack.com.evil.example/services/a/b/c",
      "https://evilhooks.slack.com/services/a/b/c",
      "https://user:pw@hooks.slack.com/services/a/b/c",
      "http://hooks.slack.com/services/a/b/c",
    ]) {
      expect(canonicalSlackWebhook(bad)).toBeNull();
    }
  });
});
