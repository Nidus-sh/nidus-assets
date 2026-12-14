/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import { bootTwoCompanies } from "../test/kit";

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
    const lowStock = initial.rules.find((r) => r.key === "low_stock");
    expect(lowStock?.enabled).toBe(true);

    await admin.mutation(api.alerts.updateRule, {
      key: "low_stock",
      enabled: false,
      severity: "urgent",
      email: false,
      teams: true,
      push: false,
    });

    const updated = await admin.query(api.alerts.listRules, {});
    expect(updated.rules.find((r) => r.key === "low_stock")).toMatchObject({
      enabled: false,
      severity: "urgent",
      email: false,
      teams: true,
      push: false,
    });

    // Other company's rule defaults remain isolated from Contoso's update.
    const otherRules = await other.query(api.alerts.listRules, {});
    expect(otherRules.rules.find((r) => r.key === "low_stock")?.enabled).toBe(true);

    const audits = await t.run(async (ctx) =>
      ctx.db
        .query("auditEvents")
        .withIndex("by_entity", (q) => q.eq("entityTable", "alertRules").eq("entityId", "low_stock"))
        .collect(),
    );
    expect(audits).toHaveLength(1);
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
