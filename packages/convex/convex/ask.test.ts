import { afterEach, expect, test, vi } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api } from "./_generated/api";
import { matchAskField, normalizeAskText } from "./lib/askMatch";

const config = {
  provider: "gemini",
  model: null,
  invoiceReading: false,
  askNidus: true,
  apiKey: "test-company-key-12345",
} as const;
const plan = {
  source: "assets",
  chatKind: "",
  term: "",
  relatedTerms: [] as string[],
  location: "",
  holder: "",
  project: "",
  group: "none",
  status: "",
  from: "",
  through: "",
};
const question = "Which laptops do we have?";
type Client = Awaited<ReturnType<typeof bootTwoCompanies>>["admin"];
async function setup(admin: Client) {
  await admin.mutation(api.ai.save, config);
  return { question, version: (await admin.query(api.askData.status, {})).version };
}
function response(p: Partial<typeof plan>) {
  return Response.json({
    candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ ...plan, ...p }) }] } }],
    usageMetadata: { promptTokenCount: 15, totalTokenCount: 34 },
  });
}
afterEach(() => {
  vi.restoreAllMocks();
});

test("Ask is separate from invoice reading and fails closed on stale setup, removal and other companies", async () => {
  const { admin, other, tech } = await bootTwoCompanies();
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected"));
  await admin.mutation(api.ai.save, { ...config, invoiceReading: true, askNidus: false });
  await expect(admin.action(api.ask.ask, { question, version: 0 })).rejects.toThrow(/enable GUS/);
  await expect(tech.mutation(api.ai.save, config)).rejects.toThrow();
  const args = await setup(admin);
  expect(await admin.query(api.invoiceImport.enabled, {})).toBe(false);
  await expect(other.action(api.ask.ask, args)).rejects.toThrow();
  await expect(admin.action(api.ask.ask, { ...args, version: 0 })).rejects.toThrow(/changed/);
  await expect(admin.action(api.ask.ask, { ...args, question: "x".repeat(601) })).rejects.toThrow(/600/);
  await admin.mutation(api.ai.removeKey, {});
  expect((await admin.query(api.askData.status, {})).enabled).toBe(false);
  await expect(admin.action(api.ask.ask, args)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

test("only the question goes to Gemini, filters respect locations, tenant, dates and currency", async () => {
  const { admin, other, t, tech, userId } = await bootTwoCompanies(["licenses"]);
  const args = await setup(admin);
  const { locationId } = await admin.mutation(api.locations.create, { name: "North", kind: "office" });
  const a = await makeAsset(admin, "SECRET-1"),
    b = await makeAsset(admin, "SECRET-2");
  await makeAsset(other, "FOREIGN");
  const tim = await userId("ba-tech");
  await t.run(async (ctx) => {
    await ctx.db.patch(a, {
      locationId,
      assigneeId: tim,
      status: "assigned",
      purchaseCostMinor: 3050,
      purchaseCurrency: "USD",
      warrantyExpiresAt: Date.UTC(2027, 0, 15),
    });
    await ctx.db.patch(b, { purchaseCostMinor: 9900, purchaseCurrency: "EUR", warrantyExpiresAt: Date.UTC(2027, 0, 16) });
  });
  await admin.mutation(api.companyUsers.setLocationScope, { userId: tim, locationIds: [locationId] });
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(response({ term: "laptop", group: "location" }))
    .mockResolvedValueOnce(response({ source: "warranties", from: "2027-01-15", through: "2027-01-15" }))
    .mockResolvedValueOnce(response({}))
    .mockResolvedValueOnce(response({ holder: "tim's", status: "assigned" }))
    .mockResolvedValueOnce(response({ source: "licenses" }));
  const result = await admin.action(api.ask.ask, args);
  expect(result.kind).toBe("results");
  expect(result.reply).toContain("2 assets");
  expect(result.count).toBe(2);
  expect(result.notes.join(" ")).toContain("USD 30.50");
  expect(result.notes.join(" ")).toContain("EUR 99.00");
  expect(result.groups).toContainEqual({ label: "North", count: 1 });
  expect(fetch).toHaveBeenCalledTimes(1);
  const sent = String(fetch.mock.calls[0]![1]?.body);
  expect(sent).toContain(question);
  expect(sent).not.toMatch(/SECRET|FOREIGN|Tim Tech|test-company-key/);
  for (const client of [admin, tech, admin]) {
    expect((await client.action(api.ask.ask, args)).rows.map((r) => r.id)).toEqual([a]);
  }
  await expect(tech.action(api.ask.ask, args)).rejects.toThrow(/permissions/);
  const settings = await admin.query(api.ai.settings, {});
  expect(settings.askUsage).toEqual({ requests: 5, metered: 5, input: 75, output: 95 });
  expect(JSON.stringify(settings)).not.toContain(question);
});

test("unsupported plans, invalid dates, denied modules and provider errors produce no invented answers", async () => {
  const { admin } = await bootTwoCompanies();
  const args = await setup(admin);
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(response({ source: "delete" as typeof plan.source }))
    .mockResolvedValueOnce(response({ source: "warranties", through: "2026-02-31" }))
    .mockResolvedValueOnce(response({ source: "licenses" }))
    .mockRejectedValueOnce(new Error(config.apiKey));
  await expect(admin.action(api.ask.ask, args)).rejects.toThrow(/read-only/);
  await expect(admin.action(api.ask.ask, args)).rejects.toThrow(/read-only/);
  await expect(admin.action(api.ask.ask, args)).rejects.toThrow(/turned off/);
  await expect(admin.action(api.ask.ask, args)).rejects.toThrow(/could not interpret/);
});

test("stock quantities, annual license costs and unassessed seats come from the catalog", async () => {
  const { admin } = await bootTwoCompanies(["licenses"]);
  const args = await setup(admin);
  await admin.mutation(api.stock.create, { name: "Cable", sku: "HDMI" });
  await admin.mutation(api.licenses.create, {
    name: "Editor",
    kind: "saas",
    billing: "monthly",
    costMinor: 500,
    currency: "USD",
    autoRenews: true,
    renewalDay: "2027-01-03",
  });
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(response({ source: "lowStock" }))
    .mockResolvedValueOnce(response({ source: "licenses" }))
    .mockResolvedValueOnce(response({ source: "unused" }));
  expect((await admin.action(api.ask.ask, args)).rows[0]).toMatchObject({ kind: "stock", title: "HDMI · Cable" });
  expect((await admin.action(api.ask.ask, args)).rows[0]).toMatchObject({
    kind: "license",
    date: "2027-01-03",
    cost: "USD 60.00",
  });
  expect((await admin.action(api.ask.ask, args)).notes.join(" ")).toContain("0 assessed");
});

test.each(["anthropic", "openai"] as const)("interprets structured %s answers and meters usage", async (provider) => {
  const { admin } = await bootTwoCompanies();
  await admin.mutation(api.ai.save, { ...config, provider });
  const version = (await admin.query(api.askData.status, {})).version;
  const usage = { input_tokens: 10, output_tokens: 12, total_tokens: 22 };
  const text = JSON.stringify(plan);
  const body =
    provider === "anthropic"
      ? {
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "text", text }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage,
        }
      : {
          id: "resp_1",
          object: "response",
          created_at: 0,
          status: "completed",
          model: "gpt-5.5",
          output: [
            {
              type: "message",
              id: "msg_1",
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text, annotations: [] }],
            },
          ],
          usage,
        };
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(body));
  const result = await admin.action(api.ask.ask, { question, version });
  expect(result.count).toBe(0);
  expect(String(fetch.mock.calls[0]![0])).toContain("api." + provider + ".com");
  expect((await admin.query(api.ai.settings, {})).askUsage).toMatchObject({ input: 10, output: 12 });
});

test("counts every page, skips archived rows and caps the displayed records", async () => {
  const { admin, t } = await bootTwoCompanies();
  const args = await setup(admin);
  const assetId = await makeAsset(admin, "SEED");
  await t.run(async (ctx) => {
    const original = (await ctx.db.get(assetId))!;
    const { _id, _creationTime, ...copy } = original;
    await ctx.db.patch(assetId, { isArchived: true });
    for (let i = 0; i < 155; i++) await ctx.db.insert("assets", { ...copy, name: "Unit " + i, assetTag: "T-" + i });
  });
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(response({ group: "status" }));
  const result = await admin.action(api.ask.ask, args);
  expect(result.count).toBe(155);
  expect(result.groups).toEqual([{ label: "in stock", count: 155 }]);
  expect(result.rows).toHaveLength(50);
  expect(result.rows.some((r) => r.id === assetId)).toBe(false);
});

test("replacement estimates follow the policy and repair counts use the current location", async () => {
  const { admin, t } = await bootTwoCompanies(["maintenance"]);
  const args = await setup(admin);
  const assetId = await makeAsset(admin, "REPAIR");
  const { locationId } = await admin.mutation(api.locations.create, { name: "HQ", kind: "office" });
  const categoryId = await t.run(async (ctx) => {
    await ctx.db.patch(assetId, { locationId, purchaseDate: Date.UTC(2024, 2, 1) });
    return (await ctx.db.get(assetId))!.categoryId;
  });
  await admin.mutation(api.fiscal.setRefreshPolicy, {
    categoryId,
    policy: { schedule: { basis: "purchase", months: 36 }, replacement: { amountMinor: 100000, currency: "USD" } },
  });
  await admin.mutation(api.maintenance.open, { assetId, kind: "repair", title: "Screen", markInRepair: false });
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(response({ source: "refresh", from: "2027-01-01", through: "2027-12-31" }))
    .mockResolvedValueOnce(response({ source: "repairs", group: "location" }));
  expect((await admin.action(api.ask.ask, args)).rows[0]).toMatchObject({
    id: assetId,
    date: "2027-03-01",
    cost: "USD 1000.00",
  });
  expect((await admin.action(api.ask.ask, args)).groups).toEqual([{ label: "HQ", count: 1 }]);
});

test("the per-person limit blocks a request before it reaches the provider", async () => {
  const { admin } = await bootTwoCompanies();
  const args = await setup(admin);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => response({ source: "unsupported" }));
  vi.spyOn(Date, "now").mockReturnValue(args.version + 1);
  for (let i = 0; i < 10; i++) await expect(admin.action(api.ask.ask, args)).rejects.toThrow(/read-only/);
  await expect(admin.action(api.ask.ask, args)).rejects.toThrow(/Too many questions/);
  expect(fetch).toHaveBeenCalledTimes(10);
});

test("forgiving text matcher handles possessives, apostrophes, partial names, plurals, filler words and typos", () => {
  expect(normalizeAskText("St. Mary’s Office Move")).toBe("st mary office move");
  expect(normalizeAskText("Jon's Laptop")).toBe("jon laptop");
  expect(matchAskField("St. Mary's Office Move", "Mary's", "projects")).toBeGreaterThan(0);
  expect(matchAskField("St. Mary's Office Move", "Mary’s", "projects")).toBeGreaterThan(0);
  expect(matchAskField("St. Mary's Office Move", "St Marys", "projects")).toBeGreaterThan(0);
  expect(matchAskField("St Marys Office Move", "St. Mary's", "projects")).toBeGreaterThan(0);
  expect(matchAskField("2026 HQ Building A Network Refresh", "HQ refresh", "projects")).toBeGreaterThan(0);
  expect(matchAskField("St. Mary's Office Move", "Mary's Move project", "projects")).toBeGreaterThan(0);
  expect(matchAskField("2026 HQ Network Refresh", "refesh", "projects")).toBeGreaterThan(0);
  expect(matchAskField(["ThinkPad X1", "Lenovo", "Laptop"], "Lenovo laptops", "assets")).toBeGreaterThan(0);
  expect(matchAskField("Jon Colon", "Jon's", "holder")).toBeGreaterThan(0);
  expect(matchAskField("North", "North office", "location")).toBeGreaterThan(0);
  expect(matchAskField("East", "West", "location")).toBe(0);
});

test("projects, linked project assets, contracts, and stock locations work with fuzzy possessive matching", async () => {
  const { admin } = await bootTwoCompanies(["projects", "projectTasks", "contracts"]);
  const args = await setup(admin);
  const { locationId } = await admin.mutation(api.locations.create, { name: "North", kind: "office" });
  const { projectId } = await admin.mutation(api.projects.create, {
    name: "St. Mary's Office Move",
    code: "MARY-2026",
    status: "active",
    members: [],
    locationIds: [locationId],
    budgetMinor: 1500000,
    budgetCurrency: "USD",
  });
  const assetId = await makeAsset(admin, "PRJ-LAPTOP-1");
  await admin.mutation(api.projects.link, { projectId, kind: "asset", targetId: assetId, assetRole: "deployed" });
  await admin.mutation(api.contracts.create, {
    name: "Dell ProSupport",
    vendor: "Dell",
    kind: "support",
    billing: "yearly",
    costMinor: 250000,
    currency: "USD",
    autoRenews: true,
    endDay: "2027-06-30",
  });
  const { stockItemId } = await admin.mutation(api.stock.create, { name: "USB-C Dock", sku: "DOCK-1" });
  await admin.mutation(api.stock.move, {
    stockItemId,
    movementType: "receipt",
    quantity: 5,
    toLocationId: locationId,
  });

  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(response({ source: "projects", term: "Mary's move project" }))
    .mockResolvedValueOnce(response({ source: "projects", term: "St Marys", status: "open" }))
    .mockResolvedValueOnce(response({ source: "assets", project: "Mary's" }))
    .mockResolvedValueOnce(response({ source: "contracts", term: "Dell" }))
    .mockResolvedValueOnce(response({ source: "stock", location: "North office" }));

  const p1 = await admin.action(api.ask.ask, { ...args, question: "Find Mary's move project" });
  expect(p1.count).toBe(1);
  expect(p1.rows[0]).toMatchObject({ kind: "project", id: projectId, cost: "USD 15000.00" });
  expect(p1.reply).toContain("Found it");
  expect(p1.suggestions).toContain("What assets are in that project?");

  const p2 = await admin.action(api.ask.ask, { ...args, question: "Open St Marys projects" });
  expect(p2.count).toBe(1);
  expect(p2.rows[0]!.id).toBe(projectId);

  const linked = await admin.action(api.ask.ask, { ...args, question: "What assets are in Mary's project?" });
  expect(linked.count).toBe(1);
  expect(linked.rows[0]).toMatchObject({ kind: "asset", id: assetId });

  const contractRes = await admin.action(api.ask.ask, { ...args, question: "Show Dell contracts" });
  expect(contractRes.count).toBe(1);
  expect(contractRes.rows[0]).toMatchObject({ kind: "contract", cost: "USD 2500.00" });

  const stockRes = await admin.action(api.ask.ask, { ...args, question: "Stock at North office" });
  expect(stockRes.count).toBe(1);
  expect(stockRes.rows[0]).toMatchObject({ kind: "stock", id: stockItemId });
});

test("multi-turn chat history passes only sanitized plans and chat intents reply with personality", async () => {
  const { admin } = await bootTwoCompanies(["projects"]);
  const args = await setup(admin);
  await makeAsset(admin, "SECRET-ASSET-99");
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(response({ source: "chat", chatKind: "greeting" }))
    .mockResolvedValueOnce(response({ source: "chat", chatKind: "write_request" }))
    .mockResolvedValueOnce(response({ source: "assets", term: "laptop", status: "available" }));

  const greeting = await admin.action(api.ask.ask, { ...args, question: "Hey GUS!" });
  expect(greeting.kind).toBe("chat");
  expect(greeting.reply).toContain("GUS");
  expect(greeting.suggestions.length).toBeGreaterThan(0);

  const writeAttempt = await admin.action(api.ask.ask, { ...args, question: "Delete laptop 1" });
  expect(writeAttempt.kind).toBe("chat");
  expect(writeAttempt.reply).toContain("read-only");

  const priorPlan = JSON.stringify({ ...plan, source: "assets", term: "laptop" });
  const followUp = await admin.action(api.ask.ask, {
    ...args,
    question: "Only the available ones",
    history: [
      { question: "Show laptops", plan: priorPlan },
      { question: "Bad history", plan: "not-json" },
    ],
  });
  expect(followUp.kind).toBe("results");
  expect(followUp.filters).toContain("In stock");
  const sentBody = String(fetch.mock.calls[2]![1]?.body);
  expect(sentBody).toContain("Show laptops");
  expect(sentBody).not.toContain("SECRET-ASSET-99");
  expect(sentBody).not.toContain("not-json");
});

test("inferred brand/product relatedTerms suggest close matches like Magic Eraser -> Mr. Clean", async () => {
  const { admin } = await bootTwoCompanies(["projects"]);
  const args = await setup(admin);
  const { locationId } = await admin.mutation(api.locations.create, { name: "Supply Closet", kind: "room" });
  const { stockItemId } = await admin.mutation(api.stock.create, { name: "Mr. Clean", sku: "CLEAN-1" });
  await admin.mutation(api.stock.move, {
    stockItemId,
    movementType: "receipt",
    quantity: 4,
    toLocationId: locationId,
  });
  await admin.mutation(api.projects.create, {
    name: "St. Mary's Move",
    status: "active",
    members: [],
    locationIds: [locationId],
  });

  vi.spyOn(globalThis, "fetch")
    // Asking about Magic Eraser in stock infers "mr clean"
    .mockResolvedValueOnce(
      response({
        source: "stock",
        term: "magic eraser",
        relatedTerms: ["mr clean", "melamine sponge", "sponge"],
      }),
    )
    // Even if LLM guesses "assets", cross-source fallback finds Mr. Clean in stock!
    .mockResolvedValueOnce(
      response({
        source: "assets",
        term: "magic eraser",
        relatedTerms: ["mr clean", "melamine sponge"],
      }),
    )
    // Partial multi-word fallback when one extra word isn't in the project name
    .mockResolvedValueOnce(
      response({
        source: "projects",
        term: "St. Mary's Building",
        relatedTerms: [],
      }),
    );

  const res1 = await admin.action(api.ask.ask, { ...args, question: "Do we have any magic eraser?" });
  expect(res1.count).toBe(1);
  expect(res1.rows[0]).toMatchObject({ kind: "stock", id: stockItemId, title: "CLEAN-1 · Mr. Clean" });
  expect(res1.reply).toContain("doesn't show");
  expect(res1.reply).toContain("did you mean Mr. Clean?");
  expect(res1.filters).toContain("No exact match for “magic eraser”");
  expect(res1.suggestions).toContain("Show Mr. Clean");

  const res2 = await admin.action(api.ask.ask, { ...args, question: "Any magic eraser?" });
  expect(res2.count).toBe(1);
  expect(res2.rows[0]).toMatchObject({ kind: "stock", id: stockItemId });
  expect(res2.reply).toContain("did you mean Mr. Clean?");

  const res3 = await admin.action(api.ask.ask, { ...args, question: "Find St. Mary's Building project" });
  expect(res3.count).toBe(1);
  expect(res3.rows[0]?.kind).toBe("project");
  expect(res3.reply).toContain("did you mean St. Mary's Move?");
});
