/// <reference types="vite/client" />
import {
  WARRANTY_RECHECK_MS,
  addMonthsUtc,
  computeWarrantyEndFromPurchase,
  matchWarrantyProvider,
  normalizeInvoiceRead,
  warrantyLookupLink,
} from "@itam/shared";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import {
  fetchDellWarranties,
  fetchHpWarranties,
  fetchLenovoWarranties,
  parseDellWarranties,
  parseHpWarranties,
  parseLenovoWarranty,
  parseWarrantyDate,
} from "./lib/warrantyFetch";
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
const ADMIN_GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TECH_GROUP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const VIEWER_GROUP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const TECH_OID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const VIEWER_OID = "12121212-1212-4212-8212-121212121212";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.ITAM_WARRANTY_DRY_RUN;
  delete process.env.ITAM_LOCAL_DEV_BYPASS;
  delete process.env.ITAM_DISCOVERY_DRY_RUN;
});

async function boot() {
  process.env.MICROSOFT_TENANT_ID = TENANT_A;
  process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  delete process.env.ITAM_WARRANTY_DRY_RUN;
  delete process.env.ITAM_LOCAL_DEV_BYPASS;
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
  return {
    t,
    admin: t.withIdentity({ subject: "ba-admin" }),
  };
}

async function syncUser(
  t: Awaited<ReturnType<typeof boot>>["t"],
  args: { betterAuthUserId: string; entraObjectId: string; displayName: string; groupIds: string[] },
) {
  await t.mutation(internal.authz.applyDirectorySync, {
    ...args,
    entraTenantId: TENANT_A,
    source: "graph",
  });
  return t.withIdentity({ subject: args.betterAuthUserId });
}

describe("warranty manufacturer matching and parsers", () => {
  test("matches Dell, Lenovo and HP variants and ignores other makers", () => {
    expect(matchWarrantyProvider("Dell")).toBe("dell");
    expect(matchWarrantyProvider("Dell Inc.")).toBe("dell");
    expect(matchWarrantyProvider("Alienware")).toBe("dell");
    expect(matchWarrantyProvider("LENOVO")).toBe("lenovo");
    expect(matchWarrantyProvider("Lenovo Group")).toBe("lenovo");
    expect(matchWarrantyProvider("HP")).toBe("hp");
    expect(matchWarrantyProvider("HP Inc.")).toBe("hp");
    expect(matchWarrantyProvider("Hewlett-Packard")).toBe("hp");
    expect(matchWarrantyProvider("Hewlett Packard Enterprise")).toBeNull();
    expect(matchWarrantyProvider("Apple")).toBeNull();
    expect(matchWarrantyProvider("")).toBeNull();
    expect(matchWarrantyProvider(null)).toBeNull();
  });

  test("parses warranty dates into UTC midnight", () => {
    expect(parseWarrantyDate("2028-06-15T23:59:59.999Z")).toBe(Date.UTC(2028, 5, 15));
    expect(parseWarrantyDate("2027-02-01")).toBe(Date.UTC(2027, 1, 1));
    expect(parseWarrantyDate("03/20/2029")).toBe(Date.UTC(2029, 2, 20));
    expect(parseWarrantyDate("1980-01-01")).toBeNull();
    expect(parseWarrantyDate("not-a-date")).toBeNull();
  });

  test("builds manufacturer lookup URLs and computes purchase/invoice warranty end dates", () => {
    expect(warrantyLookupLink("Dell Inc.", "ABC1234")).toEqual({
      label: "Look up at Dell",
      url: "https://www.dell.com/support/home/en-us/product-support/servicetag/ABC1234/overview",
    });
    expect(warrantyLookupLink("Dell", "bad serial / with spaces")).toEqual({
      label: "Look up at Dell",
      url: "https://www.dell.com/support/contractservices/",
    });
    expect(warrantyLookupLink("Lenovo", "PF3WABCD")?.url).toBe("https://pcsupport.lenovo.com/warrantylookup");
    expect(warrantyLookupLink("HP Inc.", "5CG31408YV")?.url).toBe("https://support.hp.com/us-en/check-warranty");
    expect(warrantyLookupLink("Apple", "C02XYZ")?.url).toBe("https://checkcoverage.apple.com/");
    expect(warrantyLookupLink("Custom Whitebox", "123")).toBeNull();

    expect(addMonthsUtc(Date.UTC(2026, 0, 31), 1)).toBe(Date.UTC(2026, 1, 28));
    expect(addMonthsUtc(Date.UTC(2024, 1, 29), 12)).toBe(Date.UTC(2025, 1, 28));
    expect(
      computeWarrantyEndFromPurchase({ purchaseDate: Date.UTC(2026, 5, 15), warrantyMonths: 12 }),
    ).toBe(Date.UTC(2027, 5, 15));
    expect(
      computeWarrantyEndFromPurchase({
        purchaseDate: Date.UTC(2026, 5, 15),
        warrantyMonths: 12,
        warrantyExpires: Date.UTC(2029, 0, 1),
      }),
    ).toBe(Date.UTC(2029, 0, 1));

    const extracted = normalizeInvoiceRead({
      vendor: "B&H Photo",
      invoiceNumber: "BH-991",
      invoiceDate: "2026-06-15",
      currency: "USD",
      total: 1499,
      lines: [
        {
          description: "Dell Latitude 5450 (3-Year Warranty)",
          kind: "asset",
          quantity: 1,
          unitPrice: 1499,
          lineTotal: 1499,
          manufacturer: "Dell",
          model: "Latitude 5450",
          partNumber: "DL5450",
          serialNumbers: ["BHDELL01"],
          categoryName: "Laptops",
          warrantyMonths: 36,
          warrantyExpires: null,
        },
      ],
    });
    expect(extracted.lines[0]?.warrantyMonths).toBe(36);
    expect(extracted.lines[0]?.warrantyExpires).toBeNull();
  });

  test("parses Dell TechDirect v5 entitlements and picks latest highest-tier coverage", () => {
    const parsed = parseDellWarranties(
      [
        {
          serviceTag: "ABC1234",
          invalid: false,
          entitlements: [
            {
              endDate: "2027-08-19T04:59:59.999Z",
              entitlementType: "INITIAL",
              serviceLevelDescription: "C, NBD ONSITE",
            },
            {
              endDate: "2029-08-19T23:59:59.999Z",
              entitlementType: "INITIAL",
              serviceLevelDescription: "ProSupport Plus",
            },
            {
              endDate: "2031-08-19T23:59:59.999Z",
              entitlementType: "CANCELLED",
              serviceLevelDescription: "Canceled plan",
            },
          ],
        },
        {
          serviceTag: "BADTAG1",
          invalid: true,
          entitlements: [{ endDate: "2029-01-01", serviceLevelDescription: "Should ignore" }],
        },
      ],
      ["abc1234", "BADTAG1", "MISSING"],
    );
    expect(parsed).toEqual([
      {
        serial: "abc1234",
        found: true,
        expiresAt: Date.UTC(2029, 7, 19),
        coverage: "ProSupport Plus",
      },
      { serial: "BADTAG1", found: false, expiresAt: null, coverage: null },
      { serial: "MISSING", found: false, expiresAt: null, coverage: null },
    ]);
  });

  test("parses Lenovo eSupport v2.5 warranty payload", () => {
    const result = parseLenovoWarranty(
      {
        Serial: "PF3WABCD",
        Warranty: [
          { Name: "1YR Battery", Type: "BATTERY", End: "2026-09-13T00:00:00", Status: "Expired" },
          { Name: "3Y Premier Support", Type: "UPGRADE", End: "2028-09-13T00:00:00", Status: "Active" },
        ],
      },
      "PF3WABCD",
    );
    expect(result).toEqual({
      serial: "PF3WABCD",
      found: true,
      expiresAt: Date.UTC(2028, 8, 13),
      coverage: "3Y Premier Support",
    });
  });

  test("parses HP Warranty API v2 offers", () => {
    const results = parseHpWarranties(
      [
        {
          sn: "5CG31408YV",
          offers: [
            {
              serviceObligationLineItemEndDate: "2027-04-10T00:00:00Z",
              offerDescription: "Base Warranty",
            },
            {
              serviceObligationLineItemEndDate: "2029-04-10T00:00:00Z",
              offerDescription: "HP Care Pack Next Business Day Onsite",
            },
          ],
        },
      ],
      ["5CG31408YV", "NOPE123"],
    );
    expect(results).toEqual([
      {
        serial: "5CG31408YV",
        found: true,
        expiresAt: Date.UTC(2029, 3, 10),
        coverage: "HP Care Pack Next Business Day Onsite",
      },
      { serial: "NOPE123", found: false, expiresAt: null, coverage: null },
    ]);
  });

  test("vendor fetchers authenticate and send expected headers", async () => {
    const calls: Array<{ url: string; method?: string; headers?: Record<string, string>; body?: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method,
        headers: init?.headers as Record<string, string> | undefined,
        body: typeof init?.body === "string" ? init.body : init?.body?.toString(),
      });
      if (url.includes("dell.com/auth/oauth")) {
        return new Response(JSON.stringify({ access_token: "dell-tok" }), { status: 200 });
      }
      if (url.includes("dell.com/PROD")) {
        return new Response(
          JSON.stringify([{ serviceTag: "ST1", entitlements: [{ endDate: "2028-01-15", serviceLevelDescription: "ProSupport" }] }]),
          { status: 200 },
        );
      }
      if (url.includes("supportapi.lenovo.com")) {
        if (url.includes("NOTFOUND")) return new Response("", { status: 404 });
        return new Response(
          JSON.stringify({ Serial: "LN1", Warranty: [{ Name: "3Y Depot", End: "2028-02-20" }] }),
          { status: 200 },
        );
      }
      if (url.includes("warranty.api.hp.com/oauth")) {
        return new Response(JSON.stringify({ access_token: "hp-tok" }), { status: 200 });
      }
      if (url.includes("warranty.api.hp.com/productwarranty")) {
        return new Response(
          JSON.stringify([{ sn: "HP1", offers: [{ obligationEndDate: "2028-03-25", offerDescription: "Care Pack" }] }]),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const dell = await fetchDellWarranties({ provider: "dell", clientId: "cid", clientSecret: "secret-1234" }, ["ST1"], mockFetch);
    expect(dell[0]).toEqual({ serial: "ST1", found: true, expiresAt: Date.UTC(2028, 0, 15), coverage: "ProSupport" });

    const lenovo = await fetchLenovoWarranties({ provider: "lenovo", clientId: "lenovo-cid-99" }, ["LN1", "NOTFOUND"], mockFetch);
    expect(lenovo).toEqual([
      { serial: "LN1", found: true, expiresAt: Date.UTC(2028, 1, 20), coverage: "3Y Depot" },
      { serial: "NOTFOUND", found: false, expiresAt: null, coverage: null },
    ]);

    const hp = await fetchHpWarranties(
      { provider: "hp", apiKey: "hp-key", apiSecret: "hp-secret-12", countryCode: "US" },
      ["HP1"],
      mockFetch,
    );
    expect(hp[0]).toEqual({ serial: "HP1", found: true, expiresAt: Date.UTC(2028, 2, 25), coverage: "Care Pack" });
    expect(calls.find((c) => c.url.includes("supportapi.lenovo.com"))?.headers?.ClientId).toBe("lenovo-cid-99");
    expect(calls.find((c) => c.url.includes("warranty.api.hp.com/oauth"))?.headers?.Authorization).toMatch(/^Basic /);
  });
});

describe("warranty settings, manual check, discovery hook, cron, and alerts", () => {
  test("saves write-only settings, redacts secrets, and enforces admin.access", async () => {
    const { t, admin } = await boot();
    await admin.mutation(api.authz.upsertGroupMapping, {
      entraGroupObjectId: VIEWER_GROUP,
      displayLabel: "Viewers",
      roleKey: "viewer",
    });
    const viewer = await syncUser(t, {
      betterAuthUserId: "ba-viewer",
      entraObjectId: VIEWER_OID,
      displayName: "Val Viewer",
      groupIds: [VIEWER_GROUP],
    });

    await expect(
      viewer.mutation(api.warranty.saveSettings, {
        provider: "dell",
        enabled: true,
        fields: { clientId: "dell-client" },
        secret: "super-secret-dell-9876",
      }),
    ).rejects.toThrow();

    await admin.mutation(api.warranty.saveSettings, {
      provider: "dell",
      enabled: true,
      fields: { clientId: "dell-client" },
      secret: "super-secret-dell-9876",
    });

    // Blank secret preserves the previously saved secret.
    await admin.mutation(api.warranty.saveSettings, {
      provider: "dell",
      enabled: true,
      fields: { clientId: "dell-client-2" },
    });

    const settings = await admin.query(api.warranty.getSettings, {});
    const dell = settings.providers.find((row) => row.provider === "dell")!;
    expect(dell.enabled).toBe(true);
    expect(dell.fields.clientId).toBe("dell-client-2");
    expect(dell.secretConfigured).toBe(true);
    expect(dell.secretLast4).toBe("9876");
    expect(JSON.stringify(settings)).not.toContain("super-secret-dell-9876");

    const audits = await t.run(async (ctx) => ctx.db.query("auditEvents").collect());
    const savedAudit = audits.find((row) => row.action === "admin.warranty_settings_updated");
    expect(savedAudit).toBeTruthy();
    expect(savedAudit?.afterJson ?? "").not.toContain("super-secret-dell-9876");
  });

  test("manual Check warranty updates asset fields, respects permissions/scope, and preserves manual edits", async () => {
    const { t, admin } = await boot();
    await admin.mutation(api.authz.upsertGroupMapping, {
      entraGroupObjectId: TECH_GROUP,
      displayLabel: "Techs",
      roleKey: "tech",
    });
    const tech = await syncUser(t, {
      betterAuthUserId: "ba-tech",
      entraObjectId: TECH_OID,
      displayName: "Toby Tech",
      groupIds: [TECH_GROUP],
    });

    const cat = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
    const hq = await admin.mutation(api.locations.create, { name: "HQ", kind: "office" });
    const branch = await admin.mutation(api.locations.create, { name: "Branch", kind: "office" });

    const dellAsset = await admin.mutation(api.assets.create, {
      assetTag: "LT-DELL-1",
      categoryId: cat.categoryId,
      name: "Latitude 5450",
      make: "Dell Inc.",
      model: "Latitude 5450",
      condition: "good",
      status: "in_stock",
      locationId: hq.locationId,
      serials: [{ serialRaw: "DELLTAG1", isPrimary: true }],
      customFields: [],
    });
    const appleAsset = await admin.mutation(api.assets.create, {
      assetTag: "LT-MAC-1",
      categoryId: cat.categoryId,
      name: "MacBook Pro",
      make: "Apple",
      model: "MacBook Pro",
      condition: "good",
      status: "in_stock",
      locationId: hq.locationId,
      serials: [{ serialRaw: "C02MAC1", isPrimary: true }],
      customFields: [],
    });

    // Unsupported maker is hidden from API checks but still gets a direct maker link for Apple;
    // unconfigured supported maker gets unavailable + direct Dell link with service tag.
    const appleCap = await admin.query(api.warranty.assetCapability, { assetId: appleAsset.assetId });
    expect(appleCap.state).toBe("hidden");
    expect(appleCap.lookupLabel).toBe("Look up at Apple");
    expect(appleCap.lookupUrl).toBe("https://checkcoverage.apple.com/");
    const unconfigured = await admin.query(api.warranty.assetCapability, { assetId: dellAsset.assetId });
    expect(unconfigured.state).toBe("unavailable");
    expect(unconfigured.reason).toContain("Administration → Integrations");
    expect(unconfigured.lookupLabel).toBe("Look up at Dell");
    expect(unconfigured.lookupUrl).toContain("DELLTAG1");

    await admin.mutation(api.warranty.saveSettings, {
      provider: "dell",
      enabled: true,
      fields: { clientId: "dell-cid" },
      secret: "dell-secret-1234",
    });
    expect((await admin.query(api.warranty.assetCapability, { assetId: dellAsset.assetId })).state).toBe("ready");

    // Scope technician to Branch so HQ asset is out of scope.
    const techUserId = await t.run(async (ctx) => {
      const row = await ctx.db.query("users").withIndex("by_better_auth_user_id", (q) => q.eq("betterAuthUserId", "ba-tech")).unique();
      return row!._id;
    });
    await admin.mutation(api.companyUsers.setLocationScope, {
      userId: techUserId,
      locationIds: [branch.locationId],
    });
    await expect(tech.action(api.warranty.checkAsset, { assetId: dellAsset.assetId })).rejects.toThrow();

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/oauth/v2/token")) {
          return new Response(JSON.stringify({ access_token: "tok-1" }), { status: 200 });
        }
        return new Response(
          JSON.stringify([
            {
              serviceTag: "DELLTAG1",
              entitlements: [{ endDate: "2029-05-01T00:00:00Z", serviceLevelDescription: "ProSupport Plus" }],
            },
          ]),
          { status: 200 },
        );
      }),
    );

    const outcome = await admin.action(api.warranty.checkAsset, { assetId: dellAsset.assetId });
    expect(outcome.ok).toBe(true);
    expect(outcome.found).toBe(true);
    expect(outcome.expiresAt).toBe(Date.UTC(2029, 4, 1));
    expect(outcome.coverage).toBe("ProSupport Plus");

    const detail = await admin.query(api.assets.get, { assetId: dellAsset.assetId });
    expect(detail.warrantyExpiresAt).toBe(Date.UTC(2029, 4, 1));
    expect(detail.warrantyCoverage).toBe("ProSupport Plus");
    expect(detail.warrantySource).toBe("dell");
    expect(detail.warrantyCheckedAt).toBeTypeOf("number");
    expect(detail.warrantyCheckError).toBeNull();

    // Editing notes without changing warrantyExpiresAt preserves automated metadata.
    await admin.mutation(api.assets.update, {
      assetId: dellAsset.assetId,
      assetTag: "LT-DELL-1",
      categoryId: cat.categoryId,
      name: "Latitude 5450",
      make: "Dell Inc.",
      model: "Latitude 5450",
      condition: "good",
      status: "in_stock",
      locationId: hq.locationId,
      warrantyExpiresAt: Date.UTC(2029, 4, 1),
      notes: "Checked in office",
      serials: [{ serialRaw: "DELLTAG1", isPrimary: true }],
      customFields: [],
    });
    const afterNotes = await admin.query(api.assets.get, { assetId: dellAsset.assetId });
    expect(afterNotes.warrantySource).toBe("dell");
    expect(afterNotes.warrantyCoverage).toBe("ProSupport Plus");

    // Changing warrantyExpiresAt switches source to manual and clears maker coverage.
    await admin.mutation(api.assets.update, {
      assetId: dellAsset.assetId,
      assetTag: "LT-DELL-1",
      categoryId: cat.categoryId,
      name: "Latitude 5450",
      make: "Dell Inc.",
      model: "Latitude 5450",
      condition: "good",
      status: "in_stock",
      locationId: hq.locationId,
      warrantyExpiresAt: Date.UTC(2030, 0, 15),
      notes: "Extended by vendor contract",
      serials: [{ serialRaw: "DELLTAG1", isPrimary: true }],
      customFields: [],
    });
    const afterManual = await admin.query(api.assets.get, { assetId: dellAsset.assetId });
    expect(afterManual.warrantySource).toBe("manual");
    expect(afterManual.warrantyCoverage).toBeNull();
  });

  test("discovery triggers warranty lookup, cron re-checks stale assets, and expiring warranties feed alerts", async () => {
    vi.useFakeTimers();
    const { t, admin } = await boot();
    process.env.ITAM_WARRANTY_DRY_RUN = "fixtures";
    const cat = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
    await admin.mutation(api.warranty.saveSettings, {
      provider: "dell",
      enabled: true,
      fields: { clientId: "dell-cid" },
      secret: "dell-secret-1234",
    });
    await admin.mutation(api.warranty.saveSettings, {
      provider: "lenovo",
      enabled: true,
      fields: {},
      secret: "lenovo-client-1234",
    });

    const tenantId = await t.run(async (ctx) => (await ctx.db.query("tenants").first())!._id);
    // Ingest a Dell device with an EXPIRING serial and approve it via discovery.decide.
    await t.mutation(internal.discovery.applySyncBatch, {
      tenantId,
      provider: "intune",
      seenAt: Date.now(),
      devices: [
        {
          externalId: "intune-dev-1",
          name: "LT-EXPIRING",
          serialRaw: "DELL-EXPIRING-01",
          manufacturer: "Dell Inc.",
          model: "Latitude 7450",
        },
      ],
    });
    const queue = await admin.query(api.discovery.queue, { bucket: "new" });
    expect(queue.candidates).toHaveLength(1);

    const decision = await admin.mutation(api.discovery.decide, {
      candidateId: queue.candidates[0]!.id,
      decision: "approve_create",
      categoryId: cat.categoryId,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const asset = await admin.query(api.assets.get, { assetId: decision.assetId! });
    expect(asset.warrantySource).toBe("dell");
    expect(asset.warrantyCoverage).toBe("ProSupport Plus");
    expect(asset.warrantyExpiresAt).toBeTypeOf("number");
    expect(asset.warrantyCheckedAt).toBeTypeOf("number");

    // Existing warranty_expiring alert rule picks up the looked-up date!
    const evalResult = await t.mutation(internal.alerts.evaluateCompany, {
      tenantId,
      now: Date.now(),
    });
    expect(evalResult.created).toBeGreaterThan(0);
    const alerts = await t.run(async (ctx) =>
      ctx.db
        .query("notifications")
        .filter((q) => q.eq(q.field("ruleKey"), "warranty_expiring"))
        .collect(),
    );
    expect(alerts.length).toBeGreaterThan(0);
    expect(alerts[0]!.body).toContain(asset.assetTag);

    // Create a Lenovo asset with a manual warranty and one stale Lenovo asset for cron recheck.
    const manualLenovo = await admin.mutation(api.assets.create, {
      assetTag: "LN-MANUAL",
      categoryId: cat.categoryId,
      name: "ThinkPad Manual",
      make: "Lenovo",
      model: "T14",
      condition: "good",
      status: "in_stock",
      warrantyExpiresAt: Date.UTC(2031, 0, 1),
      serials: [{ serialRaw: "LN-MAN-01", isPrimary: true }],
      customFields: [],
    });
    const invoiceLenovo = await admin.mutation(api.assets.create, {
      assetTag: "LN-INVOICE",
      categoryId: cat.categoryId,
      name: "ThinkPad Invoice",
      make: "Lenovo",
      model: "T14",
      condition: "good",
      status: "in_stock",
      warrantyExpiresAt: Date.UTC(2027, 0, 1),
      warrantySource: "invoice",
      serials: [{ serialRaw: "LN-INV-01", isPrimary: true }],
      customFields: [],
    });
    const staleLenovo = await admin.mutation(api.assets.create, {
      assetTag: "LN-STALE",
      categoryId: cat.categoryId,
      name: "ThinkPad Stale",
      make: "Lenovo",
      model: "T14",
      condition: "good",
      status: "in_stock",
      serials: [{ serialRaw: "LN-STALE-01", isPrimary: true }],
      customFields: [],
    });
    const oldCheck = Date.now() - WARRANTY_RECHECK_MS - 60_000;
    await t.run(async (ctx) => {
      await ctx.db.patch(staleLenovo.assetId, {
        warrantySource: "lenovo",
        warrantyCheckedAt: oldCheck,
        warrantyExpiresAt: Date.UTC(2026, 0, 1),
      });
    });

    const refresh = await t.mutation(internal.warranty.refreshAll, {});
    expect(refresh.scheduled).toBe(1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const refreshedStale = await admin.query(api.assets.get, { assetId: staleLenovo.assetId });
    expect(refreshedStale.warrantyCheckedAt).toBeGreaterThan(oldCheck);
    expect(refreshedStale.warrantyCoverage).toBe("3Y Premier Support");

    // Manual Lenovo date was NOT overwritten by the scheduled refresh, while an invoice fallback IS upgraded.
    const untouchedManual = await admin.query(api.assets.get, { assetId: manualLenovo.assetId });
    expect(untouchedManual.warrantyExpiresAt).toBe(Date.UTC(2031, 0, 1));
    expect(untouchedManual.warrantySource).toBe("manual");

    const upgradedInvoice = await admin.query(api.assets.get, { assetId: invoiceLenovo.assetId });
    expect(upgradedInvoice.warrantySource).toBe("lenovo");
    expect(upgradedInvoice.warrantyCoverage).toBe("3Y Premier Support");
  });
});
