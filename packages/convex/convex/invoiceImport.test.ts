/// <reference types="vite/client" />
import type { InvoiceExtraction } from "@itam/shared";
import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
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




const extraction: InvoiceExtraction = {
  vendor: "CDW",
  invoiceNumber: "INV-77",
  invoiceDate: Date.UTC(2026, 10, 1),
  currency: "USD",
  totalMinor: 212990,
  lines: [
    {
      description: "Latitude laptop",
      kind: "asset",
      quantity: 2,
      unitPriceMinor: 100000,
      lineTotalMinor: 200000,
      manufacturer: "Dell",
      model: "Latitude 7450",
      partNumber: null,
      serialNumbers: ["SN-1", "SN-2"],
      categoryName: "laptops",
    },
    {
      description: "HDMI cable",
      kind: "stock",
      quantity: 10,
      unitPriceMinor: 1299,
      lineTotalMinor: 12990,
      manufacturer: null,
      model: null,
      partNumber: "cable-hdmi",
      serialNumbers: [],
      categoryName: null,
    },
  ],
};

async function makeInvoice(t: Awaited<ReturnType<typeof boot>>["t"], tenantId: Awaited<ReturnType<typeof boot>>["companyA"]) {
  return await t.run(async (ctx) =>
    ctx.db.insert("invoices", {
      tenantId,
      fileName: "cdw.pdf",
      contentType: "application/pdf",
      contentSha256: "abc",
      searchText: "cdw.pdf",
      createdAt: Date.now(),
    }),
  );
}

const ANTHROPIC_TEST_KEY = "sk-ant-test-0000000000001234";
const OPENAI_TEST_KEY = "sk-openai-test-000000005678";

async function useKey(
  client: Awaited<ReturnType<typeof boot>>["admin"],
  provider: "anthropic" | "openai" = "anthropic",
  model: string | null = null,
) {
  await client.mutation(api.ai.save, {
    invoiceReading: true,
    provider,
    model,
    apiKey: provider === "openai" ? OPENAI_TEST_KEY : ANTHROPIC_TEST_KEY,
  });
}

describe("invoice reading (#70 follow-up)", () => {
  test("is off until the company adds its own key, even when the deployment has one", async () => {
    const { t, admin, companyA } = await boot();
    const invoiceId = await makeInvoice(t, companyA);
    process.env.ANTHROPIC_API_KEY = "deployment-key-is-ignored";
    expect(await admin.query(api.invoiceImport.enabled, {})).toBe(false);
    await expect(admin.mutation(api.invoiceImport.start, { invoiceId })).rejects.toThrow(/Administration → AI/);
    delete process.env.ANTHROPIC_API_KEY;
    expect(await admin.query(api.invoiceImport.latest, { invoiceId })).toEqual({ enabled: false, extraction: null });
  });

  test("a read is reviewed, matched to what exists, and marked applied, inside one company", async () => {
    const { t, admin, viewer, other, companyA } = await boot();
    await useKey(admin);
    {
      const invoiceId = await makeInvoice(t, companyA);
      const laptops = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
      const existing = await admin.mutation(api.assets.create, {
        assetTag: "LAP-1",
        categoryId: laptops.categoryId,
        name: "Old laptop",
        condition: "good",
        status: "in_stock",
        serials: [{ serialRaw: "sn-1", isPrimary: true }],
        customFields: [],
      });
      const cable = await admin.mutation(api.stock.create, { sku: "cable-hdmi", name: "HDMI cable" });

      await expect(viewer.mutation(api.invoiceImport.start, { invoiceId })).rejects.toThrow(/assets.write or inventory.write/);
      await expect(other.mutation(api.invoiceImport.start, { invoiceId })).rejects.toThrow(/not found/);
      const { extractionId } = await admin.mutation(api.invoiceImport.start, { invoiceId });
      // A second press while reading returns the same read.
      expect((await admin.mutation(api.invoiceImport.start, { invoiceId })).extractionId).toBe(extractionId);
      expect((await viewer.query(api.invoiceImport.latest, { invoiceId }))?.extraction?.status).toBe("reading");

      await t.mutation(internal.invoiceImport.finishRead, { extractionId, resultJson: JSON.stringify(extraction) });
      const ready = await viewer.query(api.invoiceImport.latest, { invoiceId });
      expect(ready?.extraction?.status).toBe("ready");
      expect(ready?.extraction?.matches[0]).toMatchObject({
        existingAssets: [{ serial: "SN-1", assetId: existing.assetId, assetTag: "LAP-1" }],
        categoryId: laptops.categoryId,
      });
      expect(ready?.extraction?.matches[1]).toMatchObject({ stockItem: { id: cable.stockItemId, exactSku: true } });
      expect(await other.query(api.invoiceImport.latest, { invoiceId })).toBeNull();

      await expect(
        other.mutation(api.invoiceImport.markApplied, { extractionId, summaryJson: "{}" }),
      ).rejects.toThrow(/not found/);
      await admin.mutation(api.invoiceImport.markApplied, { extractionId, summaryJson: JSON.stringify({ assets: 1 }) });
      const applied = await admin.query(api.invoiceImport.latest, { invoiceId });
      expect(applied?.extraction).toMatchObject({ status: "applied", appliedSummary: { assets: 1 } });
      await expect(admin.mutation(api.invoiceImport.markApplied, { extractionId, summaryJson: "{}" })).rejects.toThrow(
        /not waiting/,
      );
    }
  });

  test("a read done on an Apple device is saved for review without a company AI key", async () => {
    const { t, admin, viewer, other, companyA } = await boot();
    const invoiceId = await makeInvoice(t, companyA);
    const laptops = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
    const read = {
      vendor: "  CDW   Direct ",
      invoiceNumber: "INV-9",
      invoiceDate: "2026-11-01",
      currency: "usd",
      total: 2129.9,
      lines: [
        {
          description: "Latitude laptop",
          kind: "asset" as const,
          quantity: 2.4,
          unitPrice: 1000,
          lineTotal: 2000,
          manufacturer: "Dell",
          model: "Latitude 7450",
          partNumber: null,
          serialNumbers: ["SN-1", " SN-1 ", "", "SN-2"],
          categoryName: "laptops",
        },
        {
          description: "Shipping",
          kind: "other" as const,
          quantity: 0,
          unitPrice: -5,
          lineTotal: null,
          manufacturer: null,
          model: null,
          partNumber: null,
          serialNumbers: [],
          categoryName: null,
        },
      ],
    };
    // No AI key is set: cloud reading is off, but a device read is still accepted.
    expect(await admin.query(api.invoiceImport.enabled, {})).toBe(false);
    await expect(viewer.mutation(api.invoiceImport.saveDeviceRead, { invoiceId, readBy: "apple:on-device", read })).rejects.toThrow(
      /assets.write or inventory.write/,
    );
    await expect(other.mutation(api.invoiceImport.saveDeviceRead, { invoiceId, readBy: "apple:on-device", read })).rejects.toThrow(
      /not found/,
    );
    await expect(admin.mutation(api.invoiceImport.saveDeviceRead, { invoiceId, readBy: "anthropic:claude-opus-5-5", read })).rejects.toThrow(
      /Apple on-device/,
    );
    const { extractionId } = await admin.mutation(api.invoiceImport.saveDeviceRead, { invoiceId, readBy: "apple:on-device", read });
    const latest = await admin.query(api.invoiceImport.latest, { invoiceId });
    expect(latest?.enabled).toBe(false);
    expect(latest?.extraction).toMatchObject({
      id: extractionId,
      status: "ready",
      readBy: "apple:on-device",
      result: {
        vendor: "CDW Direct",
        invoiceDate: Date.UTC(2026, 10, 1),
        currency: "USD",
        totalMinor: 212990,
        lines: [
          { quantity: 2, unitPriceMinor: 100000, serialNumbers: ["SN-1", "SN-2"] },
          { quantity: 1, unitPriceMinor: null },
        ],
      },
    });
    expect(latest?.extraction?.matches[0]?.categoryId).toBe(laptops.categoryId);
    await admin.mutation(api.invoiceImport.markApplied, { extractionId, summaryJson: JSON.stringify({ assets: 2 }) });
    expect((await admin.query(api.invoiceImport.latest, { invoiceId }))?.extraction?.status).toBe("applied");
  });

  test("a failed read reports why", async () => {
    const { t, admin, companyA } = await boot();
    await useKey(admin);
    {
      const invoiceId = await makeInvoice(t, companyA);
      const { extractionId } = await admin.mutation(api.invoiceImport.start, { invoiceId });
      await t.mutation(internal.invoiceImport.finishRead, { extractionId, error: "The invoice could not be read." });
      expect((await admin.query(api.invoiceImport.latest, { invoiceId }))?.extraction).toMatchObject({
        status: "failed",
        error: "The invoice could not be read.",
      });
    }
  });

  test("the read sends the file to Claude and stores the cleaned result", async () => {
    const { t, admin, companyA } = await boot();
    await useKey(admin);
    const requests: Array<{ url: string; body: Record<string, unknown> | null; headers: Headers }> = [];
    const reply = {
      vendor: " CDW  Corp ",
      invoiceNumber: "INV-77",
      purchaseOrderNumber: " PO-909 ",
      invoiceDate: "2026-11-01",
      currency: "usd",
      total: 2129.9,
      lines: [
        {
          description: "Latitude laptop",
          kind: "asset",
          quantity: 2,
          unitPrice: 1000,
          lineTotal: 2000,
          manufacturer: "Dell",
          model: "Latitude 7450",
          partNumber: null,
          serialNumbers: ["SN-1", "SN-1", " SN-2 "],
          categoryName: null,
          warrantyMonths: 36,
          warrantyExpires: null,
        },
        {
          description: "Shipping",
          kind: "other",
          quantity: 0,
          unitPrice: 12.99,
          lineTotal: 12.99,
          manufacturer: null,
          model: null,
          partNumber: null,
          serialNumbers: [],
          categoryName: null,
          warrantyMonths: null,
          warrantyExpires: null,
        },
      ],
    };
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("api.anthropic.com")) {
        requests.push({ url, body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
        return new Response(
          JSON.stringify({
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "claude-opus-5-5",
            content: [{ type: "text", text: JSON.stringify(reply) }],
            stop_reason: "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 10 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    }) as typeof fetch;
    try {
      const storageId = await t.run(async (ctx) => ctx.storage.store(new Blob(["%PDF"], { type: "application/pdf" })));
      const invoiceId = await t.run(async (ctx) =>
        ctx.db.insert("invoices", {
          tenantId: companyA,
          fileName: "cdw.pdf",
          contentType: "application/pdf",
          storageId,
          contentSha256: "abc",
          searchText: "cdw.pdf",
          createdAt: Date.now(),
        }),
      );
      await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
      const { extractionId } = await admin.mutation(api.invoiceImport.start, { invoiceId });
      await t.action(internal.invoiceImportRead.read, { extractionId });

      // convex-test also runs the scheduled read, so the call can appear twice.
      expect(requests.length).toBeGreaterThan(0);
      const body = requests[0]!.body!;
      expect(body.model).toBe("claude-opus-5-5");
      expect(body.fallbacks).toBe("default");
      // The company's key, not any deployment key.
      expect(requests[0]!.headers.get("authorization")).toBe(`Bearer ${ANTHROPIC_TEST_KEY}`);
      expect(requests[0]!.headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
      const content = (body.messages as Array<{ content: Array<Record<string, unknown>> }>)[0]!.content;
      expect(content[0]).toMatchObject({ type: "document", source: { type: "base64", media_type: "application/pdf", data: "JVBERg==" } });
      expect(String(content[1]!.text)).toContain('"Laptops"');
      expect((body.output_config as { format: { type: string } }).format.type).toBe("json_schema");

      const latest = await admin.query(api.invoiceImport.latest, { invoiceId });
      expect(latest?.extraction?.status).toBe("ready");
      expect(latest?.extraction?.result).toEqual({
        vendor: "CDW Corp",
        invoiceNumber: "INV-77",
        purchaseOrderNumber: "PO-909",
        invoiceDate: Date.UTC(2026, 10, 1),
        currency: "USD",
        totalMinor: 212990,
        lines: [
          expect.objectContaining({ kind: "asset", quantity: 2, unitPriceMinor: 100000, serialNumbers: ["SN-1", "SN-2"] }),
          expect.objectContaining({ kind: "other", quantity: 1, unitPriceMinor: 1299 }),
        ],
      });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("AI settings are admin-only, per company, and never return the key", async () => {
    const { admin, viewer, other } = await boot();
    await expect(viewer.query(api.ai.settings, {})).rejects.toThrow(/admin.access/);
    await expect(
      viewer.mutation(api.ai.save, { invoiceReading: true, provider: "openai", model: null, apiKey: OPENAI_TEST_KEY }),
    ).rejects.toThrow(/admin.access/);
    expect(await admin.query(api.ai.settings, {})).toMatchObject({ invoiceReading: false, enabled: false, keyLast4: null });
    await expect(admin.mutation(api.ai.save, { invoiceReading: true, provider: "openai", model: null })).rejects.toThrow(
      /Enter an OpenAI API key/,
    );
    await expect(
      admin.mutation(api.ai.save, { invoiceReading: true, provider: "openai", model: "bad model!", apiKey: OPENAI_TEST_KEY }),
    ).rejects.toThrow(/not a model id/);

    await useKey(admin, "openai", "gpt-5.4");
    const saved = await admin.query(api.ai.settings, {});
    expect(saved).toMatchObject({ enabled: true, provider: "openai", model: "gpt-5.4", keyLast4: "5678", readBy: "openai:gpt-5.4" });
    expect(JSON.stringify(saved)).not.toContain(OPENAI_TEST_KEY);
    expect((await other.query(api.ai.settings, {})).enabled).toBe(false);

    // Switching provider without a new key never reuses the other provider's key.
    await expect(admin.mutation(api.ai.save, { invoiceReading: true, provider: "anthropic", model: null })).rejects.toThrow(
      /Enter an Anthropic API key/,
    );
    // Turning reading off keeps the key; removing the key turns reading off.
    await admin.mutation(api.ai.save, { invoiceReading: false, provider: "openai", model: "gpt-5.4" });
    expect(await admin.query(api.ai.settings, {})).toMatchObject({ enabled: false, keyLast4: "5678" });
    await admin.mutation(api.ai.save, { invoiceReading: true, provider: "openai", model: "gpt-5.4" });
    await admin.mutation(api.ai.removeKey, {});
    expect(await admin.query(api.ai.settings, {})).toMatchObject({ enabled: false, invoiceReading: false, keyLast4: null });
  });

  test("a company on OpenAI reads with its own key through the Responses API", async () => {
    const { t, admin, companyA } = await boot();
    await useKey(admin, "openai", "gpt-5.4");
    const requests: Array<{ url: string; body: Record<string, unknown>; headers: Headers }> = [];
    const parsed = {
      vendor: "Insight",
      invoiceNumber: "A-1",
      purchaseOrderNumber: null,
      invoiceDate: null,
      currency: "EUR",
      total: 49.5,
      lines: [
        {
          description: "USB-C dock",
          kind: "stock",
          quantity: 3,
          unitPrice: 16.5,
          lineTotal: 49.5,
          manufacturer: null,
          model: null,
          partNumber: "DOCK-1",
          serialNumbers: [],
          categoryName: null,
          warrantyMonths: null,
          warrantyExpires: null,
        },
      ],
    };
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("api.openai.com")) {
        requests.push({ url, body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
        return new Response(
          JSON.stringify({
            id: "resp_1",
            object: "response",
            created_at: 0,
            status: "completed",
            model: "gpt-5.4",
            output: [
              {
                type: "message",
                id: "msg_1",
                status: "completed",
                role: "assistant",
                content: [{ type: "output_text", text: JSON.stringify(parsed), annotations: [] }],
              },
            ],
            usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("api.anthropic.com")) throw new Error("An OpenAI company must not call Anthropic.");
      return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 });
    }) as typeof fetch;
    try {
      const storageId = await t.run(async (ctx) => ctx.storage.store(new Blob(["png"], { type: "image/png" })));
      const invoiceId = await t.run(async (ctx) =>
        ctx.db.insert("invoices", {
          tenantId: companyA,
          fileName: "insight.png",
          contentType: "image/png",
          storageId,
          contentSha256: "def",
          searchText: "insight.png",
          createdAt: Date.now(),
        }),
      );
      const { extractionId } = await admin.mutation(api.invoiceImport.start, { invoiceId });
      await t.action(internal.invoiceImportRead.read, { extractionId });

      expect(requests.length).toBeGreaterThan(0);
      const request = requests[0]!;
      expect(request.url).toContain("/responses");
      expect(request.headers.get("authorization")).toBe(`Bearer ${OPENAI_TEST_KEY}`);
      expect(request.body.model).toBe("gpt-5.4");
      const content = (request.body.input as Array<{ content: Array<Record<string, unknown>> }>)[0]!.content;
      expect(content[0]).toMatchObject({ type: "input_image", image_url: "data:image/png;base64,iVBORw==" });
      expect((request.body.text as { format: { type: string; strict: boolean } }).format).toMatchObject({
        type: "json_schema",
        strict: true,
      });

      const latest = await admin.query(api.invoiceImport.latest, { invoiceId });
      expect(latest?.extraction).toMatchObject({ status: "ready", readBy: "openai:gpt-5.4" });
      expect(latest?.extraction?.result).toMatchObject({
        vendor: "Insight",
        currency: "EUR",
        totalMinor: 4950,
        lines: [expect.objectContaining({ kind: "stock", quantity: 3, unitPriceMinor: 1650, partNumber: "DOCK-1" })],
      });
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

const GEMINI_TEST_KEY = "test-gemini-key-00009876";
const geminiSettings = { provider: "gemini", invoiceReading: true, model: null, apiKey: GEMINI_TEST_KEY } as const;
const geminiModel = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite";

describe("Google Gemini invoice reader", () => {
  test("keeps the key private and tests the saved model without sending an invoice", async () => {
    const { admin, other, viewer } = await boot();
    await useKey(admin, "openai");
    await expect(admin.mutation(api.ai.save, { ...geminiSettings, apiKey: "" })).rejects.toThrow(/Google Gemini API key/);
    await expect(admin.mutation(api.ai.save, { ...geminiSettings, model: "../other" })).rejects.toThrow(/model id/);
    await admin.mutation(api.ai.save, { ...geminiSettings, model: "models/gemini-4-neon" });
    const saved = await admin.query(api.ai.settings, {});
    expect(saved).toMatchObject({
      provider: "gemini",
      keyProvider: "gemini",
      keyLast4: "9876",
      readBy: "gemini:gemini-4-neon",
    });
    expect(JSON.stringify(saved)).not.toContain(GEMINI_TEST_KEY);
    expect((await other.query(api.ai.settings, {})).enabled).toBe(false);
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ supportedGenerationMethods: ["generateContent"] }))
      .mockResolvedValueOnce(Response.json({ supportedGenerationMethods: ["embedContent"] }))
      .mockResolvedValueOnce(
        Response.json(
          {
            error: { message: GEMINI_TEST_KEY, details: [{ reason: "API_KEY_INVALID" }] },
          },
          { status: 400 },
        ),
      );
    try {
      await expect(viewer.action(api.aiTest.testConnection, {})).rejects.toThrow();
      expect(fetch).not.toHaveBeenCalled();
      expect((await admin.action(api.aiTest.testConnection, {})).ok).toBe(true);
      expect(fetch.mock.calls[0]![0]).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon");
      expect(fetch.mock.calls[0]![1]).toMatchObject({
        method: "GET",
        redirect: "manual",
        headers: { "x-goog-api-key": GEMINI_TEST_KEY },
      });
      expect(fetch.mock.calls[0]![1]?.body).toBeUndefined();
      expect((await admin.action(api.aiTest.testConnection, {})).ok).toBe(false);
      expect(await admin.action(api.aiTest.testConnection, {})).toEqual({
        ok: false,
        message: "Google Gemini rejected the API key.",
      });
    } finally {
      fetch.mockRestore();
    }
  });

  test.each(["application/pdf", "image/png"])(
    "reads %s with the company's Gemini key and validates structured output",
    async (contentType) => {
      const { t, admin, companyA } = await boot();
      await admin.mutation(api.ai.save, geminiSettings);
      const invoiceId = await makeInvoice(t, companyA);
      await t.run(async (ctx) => {
        const storageId = await ctx.storage.store(new Blob(["file"], { type: contentType }));
        await ctx.db.patch(invoiceId, { storageId, contentType });
      });
      const result = {
        vendor: "Insight",
        invoiceNumber: "INV-17",
        purchaseOrderNumber: "PO-22",
        invoiceDate: null,
        currency: "USD",
        total: 29.95,
        lines: [
          {
            description: "Cable",
            kind: "stock",
            quantity: 1,
            unitPrice: 29.95,
            lineTotal: 29.95,
            manufacturer: null,
            model: null,
            partNumber: "HDMI",
            serialNumbers: [],
            categoryName: null,
            warrantyMonths: null,
            warrantyExpires: null,
          },
        ],
      };
      const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response("file"))
        .mockResolvedValueOnce(
          Response.json({
            candidates: [
              {
                finishReason: "STOP",
                content: { parts: [{ thought: true, text: "ignore" }, { text: JSON.stringify(result) }] },
              },
            ],
          }),
        );
      try {
        const { extractionId } = await admin.mutation(api.invoiceImport.start, { invoiceId });
        await t.action(internal.invoiceImportRead.read, { extractionId });
        expect(fetch).toHaveBeenCalledTimes(2);
        const [url, init] = fetch.mock.calls[1]!;
        expect(url).toBe(geminiModel + ":generateContent");
        expect(init).toMatchObject({ method: "POST", redirect: "manual", headers: { "x-goog-api-key": GEMINI_TEST_KEY } });
        expect(JSON.parse(String(init?.body))).toMatchObject({
          contents: [
            {
              role: "user",
              parts: [
                { inlineData: { mimeType: contentType, data: "ZmlsZQ==" } },
                { text: expect.stringContaining("Asset categories") },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: "application/json",
            responseJsonSchema: { type: "object", properties: { lines: { type: "array", items: { type: "object" } } } },
          },
        });
        expect((await admin.query(api.invoiceImport.latest, { invoiceId }))?.extraction).toMatchObject({
          status: "ready",
          readBy: "gemini:gemini-3.5-flash-lite",
          result: {
            vendor: "Insight",
            purchaseOrderNumber: "PO-22",
            totalMinor: 2995,
            lines: [{ kind: "stock", unitPriceMinor: 2995 }],
          },
        });
      } finally {
        fetch.mockRestore();
      }
    },
  );

  test("rejects incomplete or blocked output and never stores raw Gemini errors", async () => {
    const { t, admin, companyA } = await boot();
    await admin.mutation(api.ai.save, geminiSettings);
    const invoiceId = await makeInvoice(t, companyA);
    await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["file"], { type: "application/pdf" }));
      await ctx.db.patch(invoiceId, { storageId });
    });
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      for (const response of [
        Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"lines":[]}' }] } }] }),
        Response.json({ candidates: [{ finishReason: "MAX_TOKENS" }] }),
        Response.json({ promptFeedback: { blockReason: "SAFETY" } }),
        Response.json({ error: { message: GEMINI_TEST_KEY } }, { status: 429 }),
      ]) {
        fetch.mockResolvedValueOnce(new Response("file")).mockResolvedValueOnce(response);
        const { extractionId } = await admin.mutation(api.invoiceImport.start, { invoiceId });
        await t.action(internal.invoiceImportRead.read, { extractionId });
        const latest = await admin.query(api.invoiceImport.latest, { invoiceId });
        expect(latest?.extraction).toMatchObject({ status: "failed", result: null, error: expect.any(String) });
        expect(latest?.extraction?.error).not.toContain(GEMINI_TEST_KEY);
      }
    } finally {
      fetch.mockRestore();
    }
  });

  test("a queued read cannot switch to Gemini after the user requests it", async () => {
    const { t, admin, companyA } = await boot();
    await useKey(admin);
    const invoiceId = await makeInvoice(t, companyA);
    const { extractionId } = await admin.mutation(api.invoiceImport.start, { invoiceId });
    await admin.mutation(api.ai.save, geminiSettings);
    await t.action(internal.invoiceImportRead.read, { extractionId });
    expect((await admin.query(api.invoiceImport.latest, { invoiceId }))?.extraction).toMatchObject({
      status: "failed",
      error: expect.stringContaining("provider or model changed"),
    });
  });
});
