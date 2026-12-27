/// <reference types="vite/client" />
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { slackAccepted, slackMessage } from "./alertsDispatch";
import { bootTwoCompanies } from "../test/kit";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("alerts configuration and evaluation (alerts.ts)", () => {
  test("lists default rules, persists rule updates with audit, and enforces admin.access", async () => {
    const { t, admin, tech, other } = await bootTwoCompanies();

    await expect(tech.query(api.alerts.listRules, {})).rejects.toThrow(/Missing permission admin.access/i);
    await expect(
      tech.mutation(api.alerts.updateRule, {
        key: "low_stock",
        enabled: false,
        severity: "info",
        email: false,
        teams: false,
        push: false,
      }),
    ).rejects.toThrow(/Missing permission admin.access/i);

    const initial = await admin.query(api.alerts.listRules, {});
    expect(initial.rules.length).toBeGreaterThan(0);
    expect(initial.slack).toMatchObject({ enabled: false, source: "unconfigured", configured: false });
    const lowStock = initial.rules.find((r) => r.key === "low_stock");
    expect(lowStock?.enabled).toBe(true);
    expect(lowStock?.slack).toBe(false);
    expect(initial.rules.find((r) => r.key === "reliability_review")?.slack).toBe(true);

    await admin.mutation(api.alerts.updateRule, {
      key: "low_stock",
      enabled: false,
      severity: "urgent",
      email: false,
      teams: true,
      slack: true,
      push: false,
    });

    const updated = await admin.query(api.alerts.listRules, {});
    expect(updated.rules.find((r) => r.key === "low_stock")).toMatchObject({
      enabled: false,
      severity: "urgent",
      email: false,
      teams: true,
      slack: true,
      push: false,
    });

    // Omitting slack (older clients) preserves the saved Slack setting.
    await admin.mutation(api.alerts.updateRule, {
      key: "low_stock",
      enabled: true,
      severity: "info",
      email: true,
      teams: false,
      push: false,
    });
    const preserved = await admin.query(api.alerts.listRules, {});
    expect(preserved.rules.find((r) => r.key === "low_stock")?.slack).toBe(true);

    // Other company's rule defaults remain isolated from Contoso's update.
    const otherRules = await other.query(api.alerts.listRules, {});
    expect(otherRules.rules.find((r) => r.key === "low_stock")?.enabled).toBe(true);

    const audits = await t.run(async (ctx) =>
      ctx.db
        .query("auditEvents")
        .withIndex("by_entity", (q) => q.eq("entityTable", "alertRules").eq("entityId", "low_stock"))
        .collect(),
    );
    expect(audits).toHaveLength(2);
    expect(audits[0]?.action).toBe("admin.alert_rule_updated");
  });

  test("validates Teams webhooks, keeps secret out of audit logs, and preserves saved URL on blank input", async () => {
    const { t, admin } = await bootTwoCompanies();
    const webhookUrl = "https://contoso.webhook.office.com/webhookb2/aaaa-bbbb/IncomingWebhook/secret-token-9999/cccc";

    await expect(
      admin.mutation(api.alerts.updateTeams, { enabled: true, webhookUrl: "https://evil.example.com/hook" }),
    ).rejects.toThrow(/Teams or Power Automate/i);

    await expect(
      admin.mutation(api.alerts.updateTeams, { enabled: true, webhookUrl: "" }),
    ).rejects.toThrow(/Paste the Teams webhook once/i);

    const saved = await admin.mutation(api.alerts.updateTeams, { enabled: true, webhookUrl });
    expect(saved.enabled).toBe(true);
    expect(saved.last4).toBe("cccc");

    // Turning Teams off with a blank URL keeps the stored webhook so re-enabling works later.
    const disabled = await admin.mutation(api.alerts.updateTeams, { enabled: false, webhookUrl: "" });
    expect(disabled.enabled).toBe(false);
    expect(disabled.last4).toBe("cccc");

    const reenabled = await admin.mutation(api.alerts.updateTeams, { enabled: true, webhookUrl: "" });
    expect(reenabled.enabled).toBe(true);

    // Raw webhook URL must never appear in audit events.
    const audits = await t.run(async (ctx) => ctx.db.query("auditEvents").collect());
    expect(JSON.stringify(audits)).not.toContain("secret-token-9999");
  });

  test("validates Slack webhooks, keeps secret out of audit logs, preserves saved URL, and enforces admin.access", async () => {
    const { t, admin, tech, other } = await bootTwoCompanies();
    const webhookUrl = "https://hooks.slack.com/services/T11111111/B22222222/slack-secret-token-8888";

    await expect(
      tech.mutation(api.alerts.updateSlack, { enabled: true, webhookUrl }),
    ).rejects.toThrow(/Missing permission admin.access/i);

    await expect(
      admin.mutation(api.alerts.updateSlack, { enabled: true, webhookUrl: "https://evil.example.com/services/a/b/c" }),
    ).rejects.toThrow(/hooks\.slack\.com/i);

    await expect(
      admin.mutation(api.alerts.updateSlack, { enabled: true, webhookUrl: "" }),
    ).rejects.toThrow(/Paste the Slack webhook once/i);

    const saved = await admin.mutation(api.alerts.updateSlack, { enabled: true, webhookUrl });
    expect(saved.enabled).toBe(true);
    expect(saved.last4).toBe("8888");

    const disabled = await admin.mutation(api.alerts.updateSlack, { enabled: false, webhookUrl: "" });
    expect(disabled.enabled).toBe(false);
    expect(disabled.last4).toBe("8888");

    const reenabled = await admin.mutation(api.alerts.updateSlack, { enabled: true, webhookUrl: "" });
    expect(reenabled.enabled).toBe(true);

    // Other company stays isolated.
    expect((await other.query(api.alerts.listRules, {})).slack).toMatchObject({
      enabled: false,
      configured: false,
      last4: null,
    });

    const audits = await t.run(async (ctx) => ctx.db.query("auditEvents").collect());
    expect(JSON.stringify(audits)).not.toContain("slack-secret-token-8888");
  });

  test("formats Slack Block Kit payloads and evaluates Slack acceptance responses", () => {
    const payload = slackMessage({
      title: "Low stock",
      body: "2 items below reorder point",
      href: "/inventory",
      baseUrl: "https://acme.nidus.sh",
    });
    expect(payload.text).toContain("Low stock");
    expect(payload.text).toContain("https://acme.nidus.sh/inventory");
    expect(payload.blocks).toHaveLength(3);
    expect(payload.blocks[0]).toMatchObject({ type: "header", text: { type: "plain_text", text: "Low stock" } });
    expect(payload.blocks[2]).toMatchObject({
      type: "actions",
      elements: [{ type: "button", url: "https://acme.nidus.sh/inventory" }],
    });

    expect(slackAccepted(200, "ok")).toBe(true);
    expect(slackAccepted(200, '{"ok":true}')).toBe(true);
    expect(slackAccepted(202, "")).toBe(true);
    expect(slackAccepted(200, '{"ok":false,"error":"channel_not_found"}')).toBe(false);
    expect(slackAccepted(200, "channel_is_archived")).toBe(false);
    expect(slackAccepted(400, "invalid_payload")).toBe(false);
  });

  test("queues Slack once per alert, releases held quiet-hours Slack alerts at digest, and dispatches to Slack webhook", async () => {
    const { t, admin, userId } = await bootTwoCompanies();
    const prevDryRun = process.env.ITAM_NOTIFY_DRY_RUN;
    try {
      delete process.env.ITAM_NOTIFY_DRY_RUN;
      const webhookUrl = "https://hooks.slack.com/services/T11111111/B22222222/dispatch-token-7777";
      await admin.mutation(api.alerts.updateSlack, { enabled: true, webhookUrl });
      await admin.mutation(api.alerts.updateRule, {
        key: "low_stock",
        enabled: true,
        severity: "info",
        email: false,
        teams: false,
        slack: true,
        push: false,
      });

      // Seed a low-stock item (1 on hand <= default 3) so low_stock fires for both admin and tech (inventory.read).
      const category = await admin.mutation(api.categories.create, { name: "Cables", kind: "stock" });
      const location = await admin.mutation(api.locations.create, { name: "Closet", kind: "room" });
      const item = await admin.mutation(api.stock.create, {
        sku: "HDMI-1",
        name: "HDMI cable",
        categoryId: category.categoryId,
        unit: "each",
      });
      await admin.mutation(api.stock.move, {
        stockItemId: item.stockItemId,
        movementType: "receipt",
        quantity: 1,
        toLocationId: location.locationId,
      });

      const adminId = await userId("ba-admin");
      const tenantId = await t.run(async (ctx) => (await ctx.db.get(adminId))!.tenantId);

      // Evaluate during quiet hours (22:00 UTC) -> Slack info delivery is held, queued only once across recipients.
      const quietNow = Date.UTC(2026, 11, 26, 22, 0, 0);
      await t.mutation(internal.alerts.evaluateCompany, { tenantId, now: quietNow });
      const heldDeliveries = await t.run(async (ctx) =>
        ctx.db
          .query("notificationDeliveries")
          .withIndex("by_company_channel_status", (q) => q.eq("tenantId", tenantId).eq("channel", "slack").eq("status", "held"))
          .collect(),
      );
      expect(heldDeliveries).toHaveLength(1);

      // Mock Slack webhook response and release held Slack deliveries via digest.
      const calls: Array<{ url: string; body: string }> = [];
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        calls.push({ url, body: String(init?.body ?? "") });
        return new Response("ok", { status: 200 });
      });

      const morningNow = Date.UTC(2026, 11, 27, 7, 15, 0);
      await t.mutation(internal.alerts.digestCompany, { tenantId, now: morningNow });

      const queuedDeliveries = await t.run(async (ctx) =>
        ctx.db
          .query("notificationDeliveries")
          .withIndex("by_company_channel_status", (q) => q.eq("tenantId", tenantId).eq("channel", "slack").eq("status", "queued"))
          .collect(),
      );
      expect(queuedDeliveries).toHaveLength(1);

      await t.action(internal.alertsDispatch.dispatchDeliveries, {
        notificationId: queuedDeliveries[0]!.notificationId,
      });

      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toBe(webhookUrl);
      const sentBody = JSON.parse(calls[0]!.body) as { text: string; blocks: Array<{ type: string }> };
      expect(sentBody.text).toContain("Low stock");
      expect(sentBody.blocks[0]?.type).toBe("header");

      const finalDelivery = await t.run(async (ctx) => ctx.db.get(queuedDeliveries[0]!._id));
      expect(finalDelivery?.status).toBe("sent");
    } finally {
      if (prevDryRun === undefined) delete process.env.ITAM_NOTIFY_DRY_RUN;
      else process.env.ITAM_NOTIFY_DRY_RUN = prevDryRun;
    }
  });

  test("evaluates rules on demand and gates sample alerts behind local dry-run mode", async () => {
    const { admin, tech } = await bootTwoCompanies();
    const prevDryRun = process.env.ITAM_NOTIFY_DRY_RUN;
    try {
      delete process.env.ITAM_NOTIFY_DRY_RUN;
      const result = await admin.mutation(api.alerts.evaluateNow, {});
      expect(result).toBeDefined();
      await expect(tech.mutation(api.alerts.evaluateNow, {})).rejects.toThrow(/Missing permission admin.access/i);
      await expect(admin.mutation(api.alerts.loadSample, {})).rejects.toThrow(/dry run/i);
    } finally {
      if (prevDryRun === undefined) delete process.env.ITAM_NOTIFY_DRY_RUN;
      else process.env.ITAM_NOTIFY_DRY_RUN = prevDryRun;
    }
  });
});
