/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api } from "./_generated/api";

describe("no-code IT automation rules engine", () => {
  test("enforces admin RBAC, supports dry-run without side effects, and executes live actions", async () => {
    const { admin, tech, viewer, other } = await bootTwoCompanies();
    const assetId = await makeAsset(admin, "AUTO-1");

    // Non-admins cannot create or view rules
    await expect(viewer.query(api.automation.list, {})).rejects.toThrow();
    await expect(
      tech.mutation(api.automation.save, {
        name: "Unauthorized rule",
        trigger: "asset.status_changed",
        conditions: [],
        actions: [{ kind: "flag_discrepancy" }],
      }),
    ).rejects.toThrow();

    // Admin creates a rule matching status === "in_stock" that flags a discrepancy
    const { ruleId } = await admin.mutation(api.automation.save, {
      name: "Flag stock check",
      trigger: "asset.status_changed",
      conditions: [{ field: "status", op: "eq", value: "in_stock" }],
      actions: [
        {
          kind: "flag_discrepancy",
          messageTemplate: "Checked {{assetTag}} ({{status}})",
        },
        {
          kind: "notify_role",
          targetRole: "admin",
          severity: "info",
          titleTemplate: "Rule matched {{assetTag}}",
        },
      ],
    });

    // Other tenant cannot dry-run this rule
    await expect(other.mutation(api.automation.dryRun, { ruleId })).rejects.toThrow();

    // Dry run finds our asset but writes zero discrepancies
    const dry = await admin.mutation(api.automation.dryRun, { ruleId });
    expect(dry.matchedCount).toBe(1);
    const beforeDisc = await admin.query(api.discrepancies.list, { status: "open" });
    expect(beforeDisc.discrepancies).toHaveLength(0);

    // Live run executes both actions and logs run history
    const live = await admin.mutation(api.automation.runRuleNow, { ruleId });
    expect(live.matchedCount).toBe(1);
    expect(live.actionsExecuted).toBe(2);

    const afterDisc = await admin.query(api.discrepancies.list, { status: "open" });
    expect(afterDisc.discrepancies).toHaveLength(1);
    expect(afterDisc.discrepancies[0]!.source).toBe("automation");
    expect(afterDisc.discrepancies[0]!.assetId).toBe(assetId);

    const list = await admin.query(api.automation.list, {});
    expect(list.rules).toHaveLength(1);
    expect(list.rules[0]!.runCount).toBe(1);
    expect(list.runs).toHaveLength(2); // 1 dry_run + 1 live

    // Pause and delete cleanly
    await admin.mutation(api.automation.setEnabled, { ruleId, enabled: false });
    await admin.mutation(api.automation.remove, { ruleId });
    const afterDelete = await admin.query(api.automation.list, {});
    expect(afterDelete.rules).toHaveLength(0);
    expect(afterDelete.runs).toHaveLength(0);
  });
});
