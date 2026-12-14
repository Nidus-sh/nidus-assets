/// <reference types="vite/client" />
import {
  addUtcMonths,
  bookValueMinor,
  elapsedMonths,
  formatMinor,
  isDigestRunDue,
  isQuietHours,
  toExcelSpreadsheetMl,
  toPdfDocument,
} from "@itam/shared";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { teamsAccepted, teamsCard } from "./alertsDispatch";
import { notifyUsers } from "./lib/notifyFanout";
import schema from "./schema";

const modules = import.meta.glob([
  "./**/*.ts",
  "!./**/*.test.ts",
  "!./auth.ts",
  "!./auth.config.ts",
  "!./convex.config.ts",
  "!./http.ts",
  "!./entra.ts",
]);

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const CLIENT_B = "33333333-3333-4333-8333-333333333333";
const ADMIN_GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TECH_GROUP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const VIEWER_GROUP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const MANAGER_GROUP = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const INVENTORY_GROUP = "abababab-abab-4aba-8aba-abababababab";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const TECH_OID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const VIEWER_OID = "12121212-1212-4212-8212-121212121212";
const MANAGER_OID = "34343434-3434-4434-8434-343434343434";
const INVENTORY_OID = "56565656-5656-4565-8565-565656565657";
const OTHER_OID = "56565656-5656-4565-8565-565656565656";

async function boot() {
  process.env.MICROSOFT_TENANT_ID = TENANT_A;
  process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  const t = convexTest(schema, modules);
  await t.mutation(api.authz.ensureSystemRoles, {});
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-admin",
    entraObjectId: ADMIN_OID,
    entraTenantId: TENANT_A,
    displayName: "Ada Admin",
    groupIds: [ADMIN_GROUP],
    source: "graph",
  });
  await t.mutation(internal.tenants.provision, {
    name: "Northwind",
    slug: "northwind",
    entraDirectoryId: TENANT_B,
    clientId: CLIENT_B,
    clientSecret: "northwind-secret",
  });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-other",
    entraObjectId: OTHER_OID,
    entraTenantId: TENANT_B,
    displayName: "Bea North",
    groupIds: [],
    source: "graph",
  });
  const admin = t.withIdentity({ subject: "ba-admin" });
  const other = t.withIdentity({ subject: "ba-other" });
  await admin.mutation(api.authz.upsertGroupMapping, {
    entraGroupObjectId: TECH_GROUP,
    roleKey: "tech",
  });
  await admin.mutation(api.authz.upsertGroupMapping, {
    entraGroupObjectId: VIEWER_GROUP,
    roleKey: "viewer",
  });
  await admin.mutation(api.authz.upsertGroupMapping, {
    entraGroupObjectId: MANAGER_GROUP,
    roleKey: "manager",
  });
  await admin.mutation(api.authz.upsertGroupMapping, {
    entraGroupObjectId: INVENTORY_GROUP,
    roleKey: "inventory",
  });
  const viewer = await syncRole(t, {
    betterAuthUserId: "ba-viewer",
    entraObjectId: VIEWER_OID,
    displayName: "Vera Viewer",
    groupIds: [VIEWER_GROUP],
  });
  const tech = await syncRole(t, {
    betterAuthUserId: "ba-tech",
    entraObjectId: TECH_OID,
    displayName: "Theo Tech",
    groupIds: [TECH_GROUP],
  });
  const manager = await syncRole(t, {
    betterAuthUserId: "ba-manager",
    entraObjectId: MANAGER_OID,
    displayName: "Mia Manager",
    groupIds: [MANAGER_GROUP],
  });
  const inventory = await syncRole(t, {
    betterAuthUserId: "ba-inventory",
    entraObjectId: INVENTORY_OID,
    displayName: "Ivy Inventory",
    groupIds: [INVENTORY_GROUP],
  });
  const adminAccess = await admin.query(api.authz.getMyAccess, {});
  const otherAccess = await other.query(api.authz.getMyAccess, {});
  const viewerAccess = await viewer.query(api.authz.getMyAccess, {});
  if (!adminAccess.company || !otherAccess.company || !viewerAccess.user) {
    throw new Error("Test companies were not ready.");
  }
  return {
    t,
    admin,
    other,
    viewer,
    tech,
    manager,
    inventory,
    companyA: adminAccess.company.id,
    companyB: otherAccess.company.id,
    viewerId: viewerAccess.user.id,
  };
}

async function syncRole(
  t: ReturnType<typeof convexTest<typeof schema.tables>>,
  args: {
    betterAuthUserId: string;
    entraObjectId: string;
    groupIds: string[];
    displayName: string;
  },
) {
  await t.mutation(internal.authz.applyDirectorySync, {
    ...args,
    entraTenantId: TENANT_A,
    source: "graph",
  });
  return t.withIdentity({ subject: args.betterAuthUserId });
}

async function asset(
  client: Awaited<ReturnType<typeof boot>>["admin"],
  args: {
    assetTag: string;
    name: string;
    purchaseCostMinor?: number;
    purchaseCurrency?: string;
    purchaseDate?: number;
    warrantyExpiresAt?: number;
  },
) {
  const category = await client.mutation(api.categories.create, { name: `${args.assetTag} category`, kind: "asset" });
  return await client.mutation(api.assets.create, {
    assetTag: args.assetTag,
    categoryId: category.categoryId,
    name: args.name,
    condition: "good",
    status: "in_stock",
    serials: [],
    customFields: [],
    ...(args.purchaseCostMinor !== undefined ? { purchaseCostMinor: args.purchaseCostMinor } : {}),
    ...(args.purchaseCurrency ? { purchaseCurrency: args.purchaseCurrency } : {}),
    ...(args.purchaseDate !== undefined ? { purchaseDate: args.purchaseDate } : {}),
    ...(args.warrantyExpiresAt !== undefined ? { warrantyExpiresAt: args.warrantyExpiresAt } : {}),
  });
}

describe("reporting and alerts", () => {
  test("builds straight-line book value and excel and pdf documents", () => {
    const purchase = Date.UTC(2024, 0, 15);
    const asOf = Date.UTC(2025, 6, 15);
    expect(elapsedMonths(purchase, asOf)).toBe(18);
    expect(bookValueMinor(360000, purchase, asOf)).toBe(180000);
    expect(bookValueMinor(360000, purchase, Date.UTC(2027, 0, 15))).toBe(0);
    expect(isQuietHours(Date.UTC(2026, 9, 23, 22, 0))).toBe(true);
    expect(isQuietHours(Date.UTC(2026, 9, 23, 12, 0))).toBe(false);
    expect(isQuietHours(Date.UTC(2026, 9, 23, 7, 0))).toBe(false);
    const excel = toExcelSpreadsheetMl({ title: "Assets", headers: ["Tag"], rows: [["LAP-1"]] });
    expect(excel.startsWith("<?xml")).toBe(true);
    expect(excel).toContain("LAP-1");
    const pdf = toPdfDocument({ title: "Assets", headers: ["Tag"], rows: [["LAP-1"]] });
    expect(pdf.startsWith("%PDF")).toBe(true);
    expect(pdf).toContain("LAP-1");
    expect(pdf.trimEnd().endsWith("%%EOF")).toBe(true);
  });

  test("keeps dashboard KPIs, exports, and saved filters inside the company and the role", async () => {
    const { admin, other, viewer, tech, manager, inventory } = await boot();
    const purchaseDate = addUtcMonths(Date.now(), -18);
    const warrantyExpiresAt = Date.now() + 10 * 86_400_000;
    const active = await asset(admin, {
      assetTag: "LAP-1",
      name: "Ada laptop",
      purchaseCostMinor: 360000,
      purchaseCurrency: "USD",
      purchaseDate,
      warrantyExpiresAt,
    });
    const archived = await asset(admin, {
      assetTag: "ARCH-1",
      name: "Old laptop",
      purchaseCostMinor: 999900,
      purchaseCurrency: "EUR",
      purchaseDate,
      warrantyExpiresAt,
    });
    await admin.mutation(api.assets.archive, { assetId: archived.assetId });
    await asset(other, { assetTag: "NORTH-1", name: "Bea laptop", purchaseCostMinor: 100, purchaseCurrency: "USD", purchaseDate });

    const dash = await admin.query(api.reporting.dashboard, {});
    expect(dash.assetKpis?.active).toBe(1);
    expect(dash.assetKpis?.archivedExcluded).toBe(1);
    expect(dash.financial?.currencies.map((row) => row.currency)).toEqual(["USD"]);
    expect(dash.financial?.warrantyExpiring30).toBe(1);
    const otherDash = await other.query(api.reporting.dashboard, {});
    expect(otherDash.assetKpis?.active).toBe(1);
    expect(otherDash.assetKpis?.archivedExcluded).toBe(0);

    const techDash = await tech.query(api.reporting.dashboard, {});
    expect(techDash.assetKpis?.active).toBe(1);
    expect(techDash.financial).toBeNull();
    expect(techDash.integrations).toBeNull();
    expect(techDash.reliability).toEqual({ openReviews: 0, replacementRecommended: 0, capped: false });

    await expect(tech.query(api.reporting.run, { family: "assets", filters: {} })).rejects.toThrow(/Missing permission/);
    await expect(
      inventory.query(api.reporting.exportDocument, { family: "financial", filters: {}, format: "pdf" }),
    ).rejects.toThrow(/Missing permission/);

    const exported = await viewer.query(api.reporting.exportDocument, {
      family: "financial",
      filters: {},
      format: "excel",
    });
    expect(exported.body.startsWith("<?xml")).toBe(true);
    expect(exported.body).toContain("LAP-1");
    expect(exported.body).not.toContain("ARCH-1");
    expect(exported.body).not.toContain("NORTH-1");
    expect(exported.body).toContain(formatMinor(bookValueMinor(360000, purchaseDate, Date.now()) ?? 0, "USD"));
    const pdf = await viewer.query(api.reporting.exportDocument, {
      family: "financial",
      filters: { includeArchived: true },
      format: "pdf",
    });
    expect(pdf.body.startsWith("%PDF")).toBe(true);
    expect(pdf.body).toContain("ARCH-1");
    expect(pdf.body).not.toContain("NORTH-1");
    expect((await admin.query(api.assets.get, { assetId: archived.assetId })).isArchived).toBe(true);
    expect((await admin.query(api.assets.get, { assetId: active.assetId })).isArchived).toBe(false);

    for (const family of ["assets", "custody", "stock", "discovery", "reliability", "financial"] as const) {
      const report = await viewer.query(api.reporting.run, { family, filters: {} });
      expect(report.family).toBe(family);
      expect(report.headers.length).toBeGreaterThan(0);
    }

    const location = await other.mutation(api.locations.create, { name: "North store", kind: "office" });
    await expect(
      viewer.query(api.reporting.exportDocument, {
        family: "assets",
        filters: { locationId: location.locationId },
        format: "pdf",
      }),
    ).rejects.toThrow(/not found/i);

    const saved = await viewer.mutation(api.reporting.save, {
      name: "Active laptops",
      family: "assets",
      filters: { assetStatus: "in_stock" },
    });
    expect((await viewer.query(api.reporting.listSaved, {})).saved.map((row) => row.name)).toEqual(["Active laptops"]);
    expect((await manager.query(api.reporting.listSaved, {})).saved).toEqual([]);
    await expect(manager.mutation(api.reporting.removeSaved, { savedId: saved.savedId })).rejects.toThrow(/not found/i);
    await expect(other.mutation(api.reporting.removeSaved, { savedId: saved.savedId })).rejects.toThrow(/not found/i);

    await admin.mutation(api.reporting.setDashboardLayout, { hiddenCardKeys: ["financial"] });
    expect((await admin.query(api.reporting.dashboard, {})).financial).toBeNull();
    await expect(admin.mutation(api.reporting.setDashboardLayout, { hiddenCardKeys: ["nope"] })).rejects.toThrow(
      /Unknown dashboard card/,
    );
  });

  test("fans alerts out inside one company and keeps push tokens with that user", async () => {
    process.env.ITAM_NOTIFY_DRY_RUN = "fixtures";
    try {
      const { t, admin, other, viewer, companyA, companyB, viewerId } = await boot();
      // Five days after the evaluation below, not the real clock, so the test does not expire.
      const noon = Date.UTC(2026, 9, 23, 12, 0, 0);
      const warrantyExpiresAt = noon + 5 * 86_400_000;
      const kept = await asset(admin, { assetTag: "LAP-1", name: "Ada laptop", warrantyExpiresAt });
      const retiredLookalike = await asset(admin, { assetTag: "ARCH-1", name: "Old laptop", warrantyExpiresAt });
      await admin.mutation(api.assets.archive, { assetId: retiredLookalike.assetId });
      await asset(other, { assetTag: "NORTH-1", name: "Bea laptop", warrantyExpiresAt });
      const first = await t.mutation(internal.alerts.evaluateCompany, { tenantId: companyA, now: noon });
      expect(first.created).toBeGreaterThan(0);
      const second = await t.mutation(internal.alerts.evaluateCompany, { tenantId: companyA, now: noon });
      expect(second.created).toBe(0);

      const notes = await t.run(async (ctx) => ctx.db.query("notifications").take(50));
      const companyANotes = notes.filter((row) => row.tenantId === companyA);
      const companyBNotes = notes.filter((row) => row.tenantId === companyB);
      expect(companyANotes.some((row) => row.body.includes("LAP-1"))).toBe(true);
      expect(companyANotes.some((row) => row.body.includes("ARCH-1") || row.body.includes("NORTH-1"))).toBe(false);
      expect(companyBNotes).toEqual([]);
      expect(new Set(companyANotes.map((row) => row.userId)).size).toBeGreaterThan(0);

      const quiet = Date.UTC(2026, 9, 24, 22, 0, 0);
      await t.run(async (ctx) => {
        await ctx.db.insert("reliabilityReviews", {
          tenantId: companyA,
          assetId: kept.assetId,
          windowStart: quiet - 90 * 86_400_000,
          windowEnd: quiet,
          qualifyingTicketCount: 5,
          status: "open",
          openedAt: quiet,
        });
        await ctx.db.insert("integrationSyncRuns", {
          tenantId: companyA,
          provider: "intune",
          startedAt: quiet,
          finishedAt: quiet,
          status: "failed",
          error: "token rejected",
        });
      });
      await t.mutation(internal.alerts.evaluateCompany, { tenantId: companyA, now: quiet });
      const deliveries = await t.run(async (ctx) => ctx.db.query("notificationDeliveries").take(80));
      const ownDeliveries = deliveries.filter((row) => row.tenantId === companyA);
      expect(ownDeliveries.some((row) => row.status === "held" && row.detail === "quiet_hours")).toBe(true);
      expect(ownDeliveries.some((row) => row.channel === "push" && row.status === "dry_run")).toBe(true);
      expect(deliveries.some((row) => row.tenantId === companyB)).toBe(false);
      const viewerInbox = await viewer.query(api.notifications.listMine, {});
      expect(viewerInbox.notifications.some((row) => row.title === "intune sync failed")).toBe(false);
      const adminInbox = await admin.query(api.notifications.listMine, {});
      expect(adminInbox.notifications.some((row) => row.title === "intune sync failed")).toBe(true);

      await admin.mutation(api.alerts.updateRule, {
        key: "warranty_expiring",
        enabled: false,
        severity: "info",
        email: true,
        teams: false,
        push: false,
      });
      const before = (await t.run(async (ctx) => ctx.db.query("notifications").take(80))).filter(
        (row) => row.ruleKey === "warranty_expiring",
      ).length;
      await t.mutation(internal.alerts.evaluateCompany, { tenantId: companyA, now: Date.UTC(2026, 9, 25, 12, 0, 0) });
      const after = (await t.run(async (ctx) => ctx.db.query("notifications").take(80))).filter(
        (row) => row.ruleKey === "warranty_expiring",
      ).length;
      expect(after).toBe(before);
      const audits = await t.run(async (ctx) => ctx.db.query("auditEvents").take(40));
      expect(audits.some((event) => event.action === "admin.alert_rule_updated" && event.tenantId === companyA)).toBe(
        true,
      );
      await expect(
        viewer.mutation(api.alerts.updateRule, {
          key: "warranty_expiring",
          enabled: true,
          severity: "info",
          email: true,
          teams: false,
          push: false,
        }),
      ).rejects.toThrow(/Missing permission/);

      const assigned = await admin.mutation(api.custody.assign, { assetId: kept.assetId, assigneeId: viewerId });
      await t.run(async (ctx) => {
        const ack = await ctx.db.get(assigned.acknowledgmentId!);
        if (!ack) {
          throw new Error("Acknowledgment was not created.");
        }
        await ctx.db.patch(ack._id, { requestedAt: noon - 25 * 60 * 60 * 1000 });
      });
      await t.mutation(internal.alerts.evaluateCompany, { tenantId: companyA, now: noon + 60 * 60 * 1000 });
      const reminder = (await viewer.query(api.notifications.listMine, {})).notifications.find(
        (row) => row.title === "Acknowledgment reminder",
      );
      expect(reminder?.severity).toBe("urgent");
      expect(reminder?.body).toContain("LAP-1");
      expect(
        (await other.query(api.notifications.listMine, {})).notifications.some(
          (row) => row.title === "Acknowledgment reminder",
        ),
      ).toBe(false);

      const digest = await t.mutation(internal.alerts.digestCompany, { tenantId: companyA, now: noon + 2 * 60 * 60 * 1000 });
      expect(digest.created).toBeGreaterThan(0);
      const again = await t.mutation(internal.alerts.digestCompany, { tenantId: companyA, now: noon + 2 * 60 * 60 * 1000 });
      expect(again.created).toBe(0);
      const digested = await t.run(async (ctx) => ctx.db.query("notifications").take(80));
      const info = digested.find((row) => row.tenantId === companyA && row.ruleKey === "warranty_expiring");
      const urgent = digested.find((row) => row.tenantId === companyA && row.ruleKey === "reliability_review");
      expect(info?.includedInDigestAt).toBeTypeOf("number");
      expect(urgent?.includedInDigestAt).toBeUndefined();
      expect(digested.some((row) => row.tenantId === companyB && row.ruleKey === "daily_digest")).toBe(false);

      expect(await viewer.query(api.notifications.deliveryMode, {})).toMatchObject({
        mode: "fixtures",
        push: "dry_run",
      });

      await admin.mutation(api.alerts.loadSample, {});
      expect(
        (await admin.query(api.notifications.listMine, {})).notifications.some((row) => row.title === "Sample urgent alert"),
      ).toBe(true);
      expect(
        (await other.query(api.notifications.listMine, {})).notifications.some((row) => row.title === "Sample urgent alert"),
      ).toBe(false);
      expect((await viewer.query(api.assets.get, { assetId: kept.assetId })).isArchived).toBe(false);
    } finally {
      delete process.env.ITAM_NOTIFY_DRY_RUN;
    }
  });

  test("redacts the Teams webhook and scopes recovery checks", async () => {
    process.env.ITAM_TEAMS_COMPANY_SLUG = "northwind";
    process.env.ITAM_TEAMS_WEBHOOK_URL = "https://contoso.webhook.office.com/webhookb2/secret-value-1234";
    try {
      const { t, admin, other } = await boot();
      const north = await other.query(api.alerts.listRules, {});
      expect(north.teams.source).toBe("environment");
      expect(north.teams.last4).toBe("1234");
      expect(JSON.stringify(north.teams)).not.toContain("secret-value");
      expect((await admin.query(api.alerts.listRules, {})).teams.source).toBe("unconfigured");
      // Only Teams and Power Automate hosts: never a private, loopback or metadata address.
      for (const webhookUrl of [
        "https://example.com/hooks/x",
        "https://169.254.169.254/latest/meta-data",
        "https://localhost/hook",
        "https://[::1]/hook",
        "http://contoso.webhook.office.com/webhookb2/x",
        "https://contoso.webhook.office.com:8443/webhookb2/x",
      ]) {
        await expect(other.mutation(api.alerts.updateTeams, { enabled: true, webhookUrl })).rejects.toThrow(/Teams or Power Automate/);
      }
      const saved = await other.mutation(api.alerts.updateTeams, {
        enabled: true,
        webhookUrl: "https://prod-01.westus.logic.azure.com/workflows/company-north-9999",
      });
      expect(saved.last4).toBe("9999");
      const audits = await t.run(async (ctx) => ctx.db.query("auditEvents").take(40));
      const webhookAudit = audits.find((event) => event.action === "admin.teams_webhook_updated");
      expect(webhookAudit?.afterJson ?? "").not.toContain("company-north-9999/");
      expect(webhookAudit?.afterJson ?? "").not.toContain("logic.azure.com/workflows");
      expect(webhookAudit?.afterJson ?? "").toContain("9999");

      const kept = await asset(admin, { assetTag: "LAP-1", name: "Ada laptop" });
      const northAsset = await asset(other, { assetTag: "NORTH-1", name: "Bea laptop" });
      const first = await admin.mutation(api.reporting.recoveryCheck, {});
      expect(first.posture).toBe("within_rpo");
      await t.run(async (ctx) => {
        await ctx.db.insert("attachments", {
          tenantId: (await ctx.db.get(kept.assetId))!.tenantId,
          ownerTable: "assets",
          ownerId: kept.assetId,
          kind: "document",
          fileName: "missing.pdf",
          contentType: "application/pdf",
          createdAt: Date.now(),
        });
      });
      const second = await admin.mutation(api.reporting.recoveryCheck, {});
      expect(second.posture).toBe("gap");
      const history = await admin.query(api.reporting.recoveryHistory, {});
      expect(history.checks.some((row) => row.notes.includes("NORTH-1"))).toBe(false);
      expect(history.rpoHours).toBe(24);
      expect(history.rtoHours).toBe(8);
      const otherHistory = await other.query(api.reporting.recoveryHistory, {});
      const otherIds = new Set(otherHistory.checks.map((row) => row.id));
      for (const row of history.checks) {
        expect(otherIds.has(row.id)).toBe(false);
      }
      const adminAudit = await admin.query(api.reporting.listAudit, {});
      expect(adminAudit.events.some((event) => event.action === "dr.recovery_check")).toBe(true);
      expect(adminAudit.events.some((event) => event.entityId === northAsset.assetId || event.detail.includes("NORTH-1"))).toBe(
        false,
      );
      expect((await admin.query(api.assets.get, { assetId: kept.assetId })).isArchived).toBe(false);
    } finally {
      delete process.env.ITAM_TEAMS_COMPANY_SLUG;
      delete process.env.ITAM_TEAMS_WEBHOOK_URL;
    }
  });

  test("queues one Teams post per alert, not one per recipient", async () => {
    process.env.ITAM_NOTIFY_DRY_RUN = "fixtures";
    try {
      const { t, admin, viewer, manager, companyA } = await boot();
      const userIds = [
        (await admin.query(api.authz.getMyAccess, {})).user!.id,
        (await viewer.query(api.authz.getMyAccess, {})).user!.id,
        (await manager.query(api.authz.getMyAccess, {})).user!.id,
      ];
      const send = (ids: typeof userIds) =>
        t.run(async (ctx) =>
          notifyUsers(ctx, {
            tenantId: companyA,
            userIds: ids,
            severity: "urgent",
            title: "Teams once",
            body: "One channel post",
            digestKey: "teams-once",
            ruleKey: "sample",
            channels: ["email", "teams"],
            now: Date.now(),
          }),
        );
      expect((await send(userIds.slice(0, 2))).created).toBe(2);
      // A later run that reaches a new recipient must not post to Teams again.
      expect((await send(userIds)).created).toBe(1);
      const deliveries = await t.run(async (ctx) => ctx.db.query("notificationDeliveries").take(50));
      const own = deliveries.filter((row) => row.tenantId === companyA);
      expect(own.filter((row) => row.channel === "teams")).toHaveLength(1);
      expect(own.filter((row) => row.channel === "email")).toHaveLength(3);
    } finally {
      delete process.env.ITAM_NOTIFY_DRY_RUN;
    }
  });

  test("a person's own settings mute alerts and turn off email, but not workflow notices", async () => {
    process.env.ITAM_NOTIFY_DRY_RUN = "fixtures";
    try {
      const { t, admin, viewer, companyA } = await boot();
      const adminId = (await admin.query(api.authz.getMyAccess, {})).user!.id;
      const viewerId = (await viewer.query(api.authz.getMyAccess, {})).user!.id;
      const before = await admin.query(api.notifications.myPreferences, {});
      expect(before.digest).toBe(true);
      expect(before.rules.some((rule) => rule.key === "integration_failed")).toBe(true);
      expect(before.rules.some((rule) => rule.key === "acknowledgment_reminder")).toBe(false);
      await expect(
        admin.mutation(api.notifications.updateMyPreferences, {
          digest: true,
          email: true,
          push: true,
          mutedRules: ["acknowledgment_reminder"],
        }),
      ).rejects.toThrow();

      await admin.mutation(api.notifications.updateMyPreferences, {
        digest: true,
        email: true,
        push: true,
        mutedRules: ["low_stock"],
      });
      await viewer.mutation(api.notifications.updateMyPreferences, {
        digest: true,
        email: false,
        push: true,
        mutedRules: [],
      });
      expect((await admin.query(api.notifications.myPreferences, {})).rules.find((rule) => rule.key === "low_stock")?.muted).toBe(
        true,
      );

      const send = (ruleKey: string, digestKey: string) =>
        t.run(async (ctx) =>
          notifyUsers(ctx, {
            tenantId: companyA,
            userIds: [adminId, viewerId],
            severity: "urgent",
            title: digestKey,
            body: "body",
            digestKey,
            ruleKey,
            channels: ["email", "push"],
            now: Date.now(),
          }),
        );
      expect((await send("low_stock", "stock-1")).created).toBe(1);
      expect((await send("entries_submitted", "entries-1")).created).toBe(2);

      const rows = await t.run(async (ctx) => {
        const notifications = await ctx.db.query("notifications").take(50);
        const deliveries = await ctx.db.query("notificationDeliveries").take(50);
        return { notifications, deliveries };
      });
      const stock = rows.notifications.filter((row) => row.digestKey === "stock-1");
      expect(stock.map((row) => row.userId)).toEqual([viewerId]);
      const stockDeliveries = rows.deliveries.filter((row) => row.notificationId === stock[0]!._id);
      expect(stockDeliveries.find((row) => row.channel === "email")).toMatchObject({ status: "skipped", detail: "user_off" });
      expect(stockDeliveries.find((row) => row.channel === "push")?.status).toBe("dry_run");
      // Workflow notices ignore the email switch.
      const entries = rows.notifications.find((row) => row.digestKey === "entries-1" && row.userId === viewerId)!;
      expect(rows.deliveries.find((row) => row.notificationId === entries._id && row.channel === "email")?.status).toBe("dry_run");
    } finally {
      delete process.env.ITAM_NOTIFY_DRY_RUN;
    }
  });

  test("the digest skips people who turned it off and releases Teams posts held overnight", async () => {
    const { t, admin, viewer, companyA } = await boot();
    const adminId = (await admin.query(api.authz.getMyAccess, {})).user!.id;
    const viewerId = (await viewer.query(api.authz.getMyAccess, {})).user!.id;
    await viewer.mutation(api.notifications.updateMyPreferences, { digest: false, email: true, push: true, mutedRules: [] });
    const night = Date.UTC(2026, 10, 14, 22, 0);
    const morning = Date.UTC(2026, 10, 15, 8, 0);
    const held = await t.run(async (ctx) => {
      const ids: Record<string, { notificationId: Id<"notifications">; teams?: Id<"notificationDeliveries"> }> = {};
      for (const [name, userId] of [
        ["admin", adminId],
        ["viewer", viewerId],
      ] as const) {
        const notificationId = await ctx.db.insert("notifications", {
          tenantId: companyA,
          userId,
          channel: "in_app",
          severity: "info",
          title: "Low stock",
          body: "2 items",
          isRead: false,
          digestKey: "low_stock:night",
          ruleKey: "low_stock",
          createdAt: night,
        });
        await ctx.db.insert("notificationDeliveries", {
          tenantId: companyA,
          notificationId,
          userId,
          channel: "email",
          status: "held",
          detail: "quiet_hours",
          createdAt: night,
          updatedAt: night,
        });
        ids[name] = { notificationId };
      }
      ids.admin!.teams = await ctx.db.insert("notificationDeliveries", {
        tenantId: companyA,
        notificationId: ids.admin!.notificationId,
        userId: adminId,
        channel: "teams",
        status: "held",
        detail: "quiet_hours",
        createdAt: night,
        updatedAt: night,
      });
      return ids;
    });

    await t.mutation(internal.alerts.digestCompany, { tenantId: companyA, now: morning });
    const after = await t.run(async (ctx) => ({
      notifications: await ctx.db.query("notifications").take(50),
      deliveries: await ctx.db.query("notificationDeliveries").take(50),
    }));
    const digests = after.notifications.filter((row) => row.ruleKey === "daily_digest");
    expect(digests.map((row) => row.userId)).toEqual([adminId]);
    const viewerEmail = after.deliveries.find(
      (row) => row.notificationId === held.viewer!.notificationId && row.channel === "email",
    );
    expect(viewerEmail).toMatchObject({ status: "skipped", detail: "digest_off" });
    expect(after.deliveries.find((row) => row._id === held.admin!.teams)).toMatchObject({
      status: "queued",
      detail: "after_quiet_hours",
    });
  });

  test("the digest never runs inside quiet hours", () => {
    const tenets = { digestHourUtc: 7, digestMinuteUtc: 15, quietHourStartUtc: 20, quietHourEndUtc: 7 };
    expect(isDigestRunDue(Date.UTC(2026, 10, 15, 7, 0), tenets)).toBe(false);
    expect(isDigestRunDue(Date.UTC(2026, 10, 15, 7, 15), tenets)).toBe(true);
    expect(isDigestRunDue(Date.UTC(2026, 10, 15, 14, 0), tenets)).toBe(true);
    // Evening quiet hours: alerts held now wait for tomorrow's digest.
    expect(isDigestRunDue(Date.UTC(2026, 10, 15, 21, 0), tenets)).toBe(false);
    // A slot set inside quiet hours sends once they end.
    const late = { ...tenets, digestHourUtc: 22, digestMinuteUtc: 0 };
    expect(isDigestRunDue(Date.UTC(2026, 10, 15, 7, 30), late)).toBe(true);
  });

  test("Teams alerts post an Adaptive Card and read the webhook reply", () => {
    const card = teamsCard({ title: "Low stock", body: "2 items", href: "/inventory", baseUrl: "https://acme.nidus.sh" });
    expect(card.type).toBe("message");
    expect(card.attachments[0]?.contentType).toBe("application/vnd.microsoft.card.adaptive");
    expect(JSON.stringify(card)).toContain("https://acme.nidus.sh/inventory");
    expect(JSON.stringify(card)).toContain("Low stock");
    expect(teamsAccepted(202, "")).toBe(true);
    expect(teamsAccepted(200, "1")).toBe(true);
    expect(teamsAccepted(200, "Microsoft Teams endpoint returned HTTP error 413")).toBe(false);
    expect(teamsAccepted(400, "")).toBe(false);
  });

  test("web inbox pages, counts, marks, and dismisses only the user's own alerts", async () => {
    const { t, admin, viewer, other, companyA, companyB } = await boot();
    const adminUser = (await admin.query(api.authz.getMyAccess, {})).user;
    const viewerUser = (await viewer.query(api.authz.getMyAccess, {})).user;
    const otherUser = (await other.query(api.authz.getMyAccess, {})).user;
    if (!adminUser || !viewerUser || !otherUser) throw new Error("Test users were not ready.");
    const base = Date.UTC(2026, 9, 23, 12, 0, 0);
    await t.run(async (ctx) => {
      for (let index = 0; index < 30; index += 1) {
        await ctx.db.insert("notifications", {
          tenantId: companyA,
          userId: adminUser.id,
          channel: "in_app",
          severity: index === 29 ? "urgent" : "info",
          title: `alert ${index}`,
          body: "body",
          href: "/discovery",
          isRead: index < 5,
          createdAt: base + index * 1000,
        });
      }
      await ctx.db.insert("notifications", {
        tenantId: companyA,
        userId: viewerUser.id,
        channel: "in_app",
        severity: "info",
        title: "viewer only",
        body: "body",
        isRead: false,
        createdAt: base,
      });
      await ctx.db.insert("notifications", {
        tenantId: companyB,
        userId: otherUser.id,
        channel: "in_app",
        severity: "info",
        title: "other company",
        body: "body",
        isRead: false,
        createdAt: base,
      });
    });

    expect(await admin.query(api.notifications.unreadCount, {})).toEqual({ count: 25, capped: false });

    const first = await admin.query(api.notifications.inbox, { view: "all", paginationOpts: { numItems: 20, cursor: null } });
    expect(first.page).toHaveLength(20);
    expect(first.page[0]?.title).toBe("alert 29");
    expect(first.isDone).toBe(false);
    const second = await admin.query(api.notifications.inbox, {
      view: "all",
      paginationOpts: { numItems: 20, cursor: first.continueCursor },
    });
    expect(second.page).toHaveLength(10);
    expect([...first.page, ...second.page].every((row) => row.title.startsWith("alert "))).toBe(true);

    const unread = await admin.query(api.notifications.inbox, { view: "unread", paginationOpts: { numItems: 100, cursor: null } });
    expect(unread.page).toHaveLength(25);
    expect(unread.page.every((row) => !row.isRead)).toBe(true);

    const top = first.page[0]!;
    await admin.mutation(api.notifications.markRead, { notificationId: top.id });
    expect((await admin.query(api.notifications.unreadCount, {})).count).toBe(24);
    await admin.mutation(api.notifications.markUnread, { notificationId: top.id });
    expect((await admin.query(api.notifications.unreadCount, {})).count).toBe(25);

    await admin.mutation(api.notifications.dismiss, { notificationId: top.id });
    expect((await admin.query(api.notifications.unreadCount, {})).count).toBe(24);
    const afterDismiss = await admin.query(api.notifications.inbox, { view: "all", paginationOpts: { numItems: 100, cursor: null } });
    expect(afterDismiss.page.some((row) => row.id === top.id)).toBe(false);
    expect((await admin.query(api.notifications.listMine, {})).notifications.some((row) => row.id === top.id)).toBe(false);
    await admin.mutation(api.notifications.restore, { notificationId: top.id });
    const afterRestore = await admin.query(api.notifications.inbox, { view: "all", paginationOpts: { numItems: 100, cursor: null } });
    expect(afterRestore.page.some((row) => row.id === top.id)).toBe(true);

    // Someone else's alert reads as not found, even inside the same company.
    const viewerRow = (await viewer.query(api.notifications.listMine, {})).notifications[0]!;
    await expect(admin.mutation(api.notifications.dismiss, { notificationId: viewerRow.id })).rejects.toThrow(/not found/i);
    await expect(admin.mutation(api.notifications.markRead, { notificationId: viewerRow.id })).rejects.toThrow(/not found/i);

    const marked = await admin.mutation(api.notifications.markAllRead, {});
    expect(marked).toEqual({ marked: 24, remaining: false });
    expect(await admin.query(api.notifications.unreadCount, {})).toEqual({ count: 0, capped: false });
    expect((await viewer.query(api.notifications.unreadCount, {})).count).toBe(1);
    expect((await other.query(api.notifications.unreadCount, {})).count).toBe(1);
  });

  test("refuses sample alerts when the dry run is off", async () => {
    delete process.env.ITAM_NOTIFY_DRY_RUN;
    const { admin } = await boot();
    await expect(admin.mutation(api.alerts.loadSample, {})).rejects.toThrow(/dry run/);
  });
});
