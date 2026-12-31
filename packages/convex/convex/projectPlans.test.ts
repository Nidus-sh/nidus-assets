/// <reference types="vite/client" />
import { afterEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies } from "../test/kit";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

const GEMINI_AI = {
  provider: "gemini",
  model: null,
  invoiceReading: false,
  projectPlanning: true,
  apiKey: "test-company-key-12345",
} as const;

type Client = Awaited<ReturnType<typeof bootTwoCompanies>>["admin"];

async function enableProjectPlanningAi(
  admin: Client,
  overrides: { provider?: "gemini" | "anthropic" | "openai"; projectPlanning?: boolean; model?: string | null } = {},
) {
  await admin.mutation(api.ai.save, {
    ...GEMINI_AI,
    provider: overrides.provider ?? "gemini",
    model: overrides.model ?? null,
    projectPlanning: overrides.projectPlanning ?? true,
  });
}

function geminiJson(payload: unknown) {
  return Response.json({
    candidates: [
      {
        finishReason: "STOP",
        content: { role: "model", parts: [{ text: JSON.stringify(payload) }] },
      },
    ],
  });
}

function anthropicJson(payload: unknown) {
  return Response.json({
    id: "msg_test_project_plan",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-4-6",
    content: [{ type: "text", text: JSON.stringify(payload) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 180, output_tokens: 240 },
  });
}

function openAiJson(payload: unknown) {
  return Response.json({
    id: "resp_test_project_plan",
    object: "response",
    status: "completed",
    model: "gpt-5.4",
    output: [
      {
        id: "msg_1",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: JSON.stringify(payload), annotations: [] }],
      },
    ],
  });
}

async function seedEnvironment(
  admin: Client,
  t: Awaited<ReturnType<typeof bootTwoCompanies>>["t"],
  tenantId: Id<"tenants">,
) {
  const { locationId: hqLoc } = await admin.mutation(api.locations.create, { name: "HQ Office", code: "HQ", kind: "office" });
  const { locationId: branchLoc } = await admin.mutation(api.locations.create, {
    name: "Secret Branch",
    code: "BR",
    kind: "office",
  });

  const { categoryId: laptopCat } = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
  await t.run(async (ctx) => {
    await ctx.db.patch(laptopCat, {
      refreshPolicy: {
        schedule: { basis: "purchase", months: 48 },
        replacement: { amountMinor: 150_000, currency: "USD" },
      },
    });
  });

  const { categoryId: monitorCat } = await admin.mutation(api.categories.create, { name: "Monitors", kind: "asset" });

  // Spare laptops: 2 at HQ, 1 at Secret Branch (plus a sensitive serial number that must NEVER reach AI!)
  await admin.mutation(api.assets.create, {
    assetTag: "LT-HQ-1",
    categoryId: laptopCat,
    name: "HQ Spare Laptop 1",
    condition: "good",
    locationId: hqLoc,
    status: "in_stock",
    serials: [{ serialRaw: "SN-SECRET-999", isPrimary: true }],
    customFields: [],
    purchaseCostMinor: 140_000,
    purchaseCurrency: "USD",
  });
  await admin.mutation(api.assets.create, {
    assetTag: "LT-HQ-2",
    categoryId: laptopCat,
    name: "HQ Spare Laptop 2",
    condition: "good",
    locationId: hqLoc,
    status: "in_stock",
    serials: [],
    customFields: [],
    purchaseCostMinor: 140_000,
    purchaseCurrency: "USD",
  });
  await admin.mutation(api.assets.create, {
    assetTag: "LT-BR-1",
    categoryId: laptopCat,
    name: "Branch Spare Laptop",
    condition: "good",
    locationId: branchLoc,
    status: "in_stock",
    serials: [],
    customFields: [],
    purchaseCostMinor: 200_000,
    purchaseCurrency: "USD",
  });

  // Monitors: 1 at HQ ($300), 1 at Branch ($900) — verifies location-scoped asset price average!
  await admin.mutation(api.assets.create, {
    assetTag: "MON-HQ-1",
    categoryId: monitorCat,
    name: "HQ Monitor",
    condition: "good",
    locationId: hqLoc,
    status: "in_stock",
    serials: [],
    customFields: [],
    purchaseCostMinor: 30_000,
    purchaseCurrency: "USD",
  });
  await admin.mutation(api.assets.create, {
    assetTag: "MON-BR-1",
    categoryId: monitorCat,
    name: "Branch Ultrawide",
    condition: "good",
    locationId: branchLoc,
    status: "in_stock",
    serials: [],
    customFields: [],
    purchaseCostMinor: 90_000,
    purchaseCurrency: "USD",
  });

  // Stock item: USB-C Dock ($180 recorded), 4 at HQ and 20 at Branch
  const { stockItemId: dockStock } = await admin.mutation(api.stock.create, {
    sku: "DOCK-USBC",
    name: "USB-C Dock",
    unit: "unit",
    unitCostMinor: 18_000,
    unitCurrency: "USD",
  });
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("stockBalances", {
      tenantId,
      stockItemId: dockStock,
      locationId: hqLoc,
      quantity: 4,
      updatedAt: now,
    });
    await ctx.db.insert("stockBalances", {
      tenantId,
      stockItemId: dockStock,
      locationId: branchLoc,
      quantity: 20,
      updatedAt: now,
    });
  });

  return { hqLoc, branchLoc, laptopCat, monitorCat, dockStock };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Draft IT project plans with AI (#222)", () => {
  test("enforces separate opt-in, projects module, role & owner checks, tenant isolation, location scope, and loadForRun re-check", async () => {
    vi.useFakeTimers();
    const { admin, other, tech, viewer, t, userId } = await bootTwoCompanies(["projects", "projectTasks", "projectCosts"]);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected network call"));
    const adminUserId = await userId("ba-admin");
    const techUserId = await userId("ba-tech");
    const tenantId = await t.run(async (ctx) => (await ctx.db.get(adminUserId))!.tenantId);
    const { hqLoc, branchLoc, dockStock, monitorCat } = await seedEnvironment(admin, t, tenantId);

    const { projectId: adminProject } = await admin.mutation(api.projects.create, {
      name: "Admin HQ Rollout",
      status: "planned",
      ownerUserId: adminUserId,
      members: [],
      locationIds: [hqLoc],
    });
    const { projectId: techProject } = await admin.mutation(api.projects.create, {
      name: "Tech HQ Refresh",
      status: "planned",
      ownerUserId: techUserId,
      members: [],
      locationIds: [hqLoc],
    });
    const { projectId: branchProject } = await admin.mutation(api.projects.create, {
      name: "Branch Move",
      status: "planned",
      ownerUserId: techUserId,
      members: [],
      locationIds: [branchLoc],
    });

    // 1. Separate opt-in required: invoiceReading=true alone does NOT enable projectPlanning!
    await admin.mutation(api.ai.save, {
      provider: "gemini",
      model: null,
      invoiceReading: true,
      projectPlanning: false,
      apiKey: "test-company-key-12345",
    });
    const offStatus = await admin.query(api.projectPlans.status, { projectId: adminProject });
    expect(offStatus.enabled).toBe(false);
    await expect(
      admin.mutation(api.projectPlans.start, {
        projectId: adminProject,
        kind: "rollout",
        brief: "Roll out 10 desks at HQ",
        generateWithAi: true,
      }),
    ).rejects.toThrow(/AI project planning is off/i);

    await enableProjectPlanningAi(admin);

    // 2. Viewer can read status (canManage: false) but cannot draft plans
    const viewerStatus = await viewer.query(api.projectPlans.status, { projectId: adminProject });
    expect(viewerStatus.canManage).toBe(false);
    await expect(
      viewer.mutation(api.projectPlans.start, {
        projectId: adminProject,
        kind: "rollout",
        brief: "Viewer attempt",
        generateWithAi: false,
      }),
    ).rejects.toThrow(/projects\.write/i);

    // 3. Non-owner tech cannot draft on a project owned by admin!
    const nonOwnerStatus = await tech.query(api.projectPlans.status, { projectId: adminProject });
    expect(nonOwnerStatus.canManage).toBe(false);
    await expect(
      tech.mutation(api.projectPlans.start, {
        projectId: adminProject,
        kind: "rollout",
        brief: "Non-owner attempt",
        generateWithAi: false,
      }),
    ).rejects.toThrow(/project owner or an admin/i);

    // 4. Cross-tenant user is blocked
    await expect(other.query(api.projectPlans.status, { projectId: adminProject })).rejects.toThrow();

    // 5. Location-scoped project owner (HQ only):
    //    - Blocked from Branch project
    //    - Snapshot on HQ project sees ONLY HQ stock (4 docks, NOT 24) and ONLY HQ monitor price ($300, NOT $600 avg with Branch)!
    await admin.mutation(api.companyUsers.setLocationScope, {
      userId: techUserId,
      locationIds: [hqLoc],
    });
    await expect(tech.query(api.projectPlans.status, { projectId: branchProject })).rejects.toThrow(/not found/i);

    const { draftId } = await tech.mutation(api.projectPlans.start, {
      projectId: techProject,
      kind: "refresh",
      brief: "Refresh 6 HQ workstations",
      generateWithAi: true,
    });
    const scopedDetail = await tech.query(api.projectPlans.get, { draftId });
    expect(scopedDetail.snapshot?.accessSummary.locationScoped).toBe(true);
    expect(scopedDetail.snapshot?.project.accessibleLocations).toEqual(["HQ Office"]);
    const dockInSnap = scopedDetail.snapshot?.stockItems.find((s) => s.stockItemId === dockStock);
    expect(dockInSnap?.availableInStock).toBe(4); // Branch's 20 units excluded!
    const monInSnap = scopedDetail.snapshot?.categories.find((c) => c.categoryId === monitorCat);
    expect(monInSnap?.spareAssetsInScope).toBe(1);
    expect(monInSnap?.recordedAssetAvgCostMinor).toBe(30_000); // Branch's $900 excluded!

    // 6. Live loadForRun re-check: turning off projectPlanning before action runs blocks provider call (0 fetch calls!)
    await enableProjectPlanningAi(admin, { projectPlanning: false });
    await t.action(internal.projectPlansAnalyze.run, { draftId });
    expect(fetchSpy).not.toHaveBeenCalled();
    const blocked = await tech.query(api.projectPlans.get, { draftId });
    expect(blocked.status).toBe("failed");
    expect(blocked.error).toMatch(/AI project planning is off/i);

    // 7. Re-enable AI, retry, then narrow tech's location scope to branchLoc before action runs -> 0 fetch calls!
    await enableProjectPlanningAi(admin, { projectPlanning: true });
    await tech.mutation(api.projectPlans.retryAi, { draftId });
    await admin.mutation(api.companyUsers.setLocationScope, {
      userId: techUserId,
      locationIds: [branchLoc],
    });
    await t.action(internal.projectPlansAnalyze.run, { draftId });
    expect(fetchSpy).not.toHaveBeenCalled();
    const scopeChanged = await admin.query(api.projectPlans.get, { draftId });
    expect(scopeChanged.status).toBe("failed");
    expect(scopeChanged.error).toMatch(/location scope/i);
  });

  test("mocked Gemini rollout draft uses recorded stock & prices, labels estimates/unknowns & assumptions, and confirms without auto-assignments, reservations, or notifications", async () => {
    vi.useFakeTimers();
    const { admin, t, userId } = await bootTwoCompanies(["projects", "projectTasks", "projectCosts"]);
    const adminUserId = await userId("ba-admin");
    const tenantId = await t.run(async (ctx) => (await ctx.db.get(adminUserId))!.tenantId);
    const { hqLoc, laptopCat, dockStock } = await seedEnvironment(admin, t, tenantId);
    await enableProjectPlanningAi(admin, { provider: "gemini" });

    const { projectId } = await admin.mutation(api.projects.create, {
      name: "Q4 HQ Refresh",
      status: "planned",
      ownerUserId: adminUserId,
      members: [],
      locationIds: [hqLoc],
    });

    let capturedBody = "";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      capturedBody = String(init?.body ?? "");
      return geminiJson({
        summary: "Phased 3-week laptop and dock refresh for 10 HQ staff.",
        startDay: "2026-11-10",
        dueDay: "2026-12-01",
        timelineAssumption: "Assumes 1 week vendor delivery plus two 1-week deployment waves.",
        phases: [
          {
            title: "Procurement & imaging",
            startDay: "2026-11-10",
            endDay: "2026-11-17",
            dateAssumption: "5 business days shipping + 2 days Autopilot pre-provisioning.",
          },
          {
            title: "User migration & decommission",
            startDay: "2026-11-18",
            endDay: "2026-12-01",
            dateAssumption: "5 users per wave across 2 weeks.",
          },
        ],
        tasks: [
          {
            title: "Submit PO for net new laptops and docks",
            notes: "Verify stock counts before placing vendor order.",
            phase: "Procurement & imaging",
            dueDay: "2026-11-11",
            dateAssumption: "Day 2 of procurement window.",
          },
          {
            title: "Image laptops and stage desks",
            notes: "Run standard Autopilot baseline.",
            phase: "Procurement & imaging",
            dueDay: "2026-11-17",
            dateAssumption: "Completed before wave 1 kickoff.",
          },
        ],
        equipment: [
          {
            name: "Standard Laptop",
            kind: "asset",
            stockItemId: null,
            categoryId: laptopCat,
            quantity: 10,
            // Hallucinated price should be overridden by recorded replacement cost ($1,500)!
            unitCostMinor: 99_999,
            currency: "USD",
            costBasis: "estimate",
            quantityAssumption: "10 users in Q4 cohort.",
            costAssumption: "Guessed",
          },
          {
            name: "USB-C Dock",
            kind: "stock",
            stockItemId: dockStock,
            categoryId: null,
            quantity: 10,
            unitCostMinor: 18_000,
            currency: "USD",
            costBasis: "recorded_stock",
            quantityAssumption: "1 dock per laptop.",
            costAssumption: "Recorded stock price",
          },
          {
            name: "Desk cable trays",
            kind: "other",
            stockItemId: null,
            categoryId: null,
            quantity: 10,
            unitCostMinor: 4_500,
            currency: "USD",
            costBasis: "estimate",
            quantityAssumption: "1 tray per desk.",
            costAssumption: "Ballpark vendor estimate.",
          },
          {
            name: "E-waste pickup & certified wipe",
            kind: "other",
            stockItemId: null,
            categoryId: null,
            quantity: 1,
            unitCostMinor: null,
            currency: null,
            costBasis: "unknown",
            quantityAssumption: "1 consolidated vendor pickup.",
            costAssumption: "Unknown cost — request e-waste vendor quote.",
          },
        ],
        assumptions: ["Existing 24 docks across HQ+Branch cover all 10 docks needed."],
        risks: ["Vendor laptop lead times may slip into December."],
      });
    });

    const { draftId } = await admin.mutation(api.projectPlans.start, {
      projectId,
      kind: "refresh",
      brief: "Refresh 10 laptops and USB-C docks at HQ over 3 weeks.",
      targetStartDay: "2026-11-10",
      targetDueDay: "2026-12-01",
      generateWithAi: true,
    });
    await t.action(internal.projectPlansAnalyze.run, { draftId });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Zero PII or serial numbers sent to provider!
    expect(capturedBody).not.toContain("ada@contoso.example");
    expect(capturedBody).not.toContain("Ada Admin");
    expect(capturedBody).not.toContain("SN-SECRET-999");

    const ready = await admin.query(api.projectPlans.get, { draftId });
    expect(ready.status).toBe("ready");
    expect(ready.editedDraft?.equipment.length).toBe(4);
    // Recorded category replacement price (150000) won over AI's 99999, with 3 spare laptops (2 HQ + 1 Branch for unscoped admin)
    const laptopRow = ready.editedDraft!.equipment[0]!;
    expect(laptopRow.costBasis).toBe("recorded_category");
    expect(laptopRow.unitCostMinor).toBe(150_000);
    expect(laptopRow.availableInStock).toBe(3);
    expect(laptopRow.toAcquireQty).toBe(7);

    // Stock docks: 24 in stock for unscoped admin -> 0 to acquire!
    const dockRow = ready.editedDraft!.equipment[1]!;
    expect(dockRow.costBasis).toBe("recorded_stock");
    expect(dockRow.availableInStock).toBe(24);
    expect(dockRow.toAcquireQty).toBe(0);

    // Cable trays labeled estimate, e-waste labeled unknown
    expect(ready.editedDraft!.equipment[2]!.costBasis).toBe("estimate");
    expect(ready.editedDraft!.equipment[3]!.costBasis).toBe("unknown");
    expect(ready.budgetSummary?.unknownCostItemCount).toBe(1);
    // Net to acquire USD: 7 * 150000 (recorded: 1,050,000) + 10 * 4500 (estimated: 45,000) = 1,095,000
    expect(ready.budgetSummary?.suggestedProjectBudget?.amountMinor).toBe(1_095_000);
    expect(ready.budgetSummary?.suggestedProjectBudget?.includesEstimates).toBe(true);
    expect(ready.budgetSummary?.suggestedProjectBudget?.excludesUnknownItems).toBe(true);

    // Before confirmation: ZERO tasks, ZERO project date/budget changes, ZERO notifications, ZERO reservations!
    const preTasks = await admin.query(api.projects.tasks, { projectId });
    expect(preTasks.tasks).toHaveLength(0);

    // Owner edits a task title and saves notes before confirming
    const editedDraft = {
      ...ready.editedDraft!,
      tasks: ready.editedDraft!.tasks.map((task, idx) =>
        idx === 0 ? { ...task, title: "Confirm PO with Finance for 7 net-new laptops" } : task,
      ),
    };
    await admin.mutation(api.projectPlans.saveDraft, {
      draftId,
      draftJson: JSON.stringify(editedDraft),
      manualNotes: "Finance approved Q4 capex envelope.",
    });

    // Explicit owner confirmation!
    const applied = await admin.mutation(api.projectPlans.applyPlan, {
      draftId,
      createTasks: true,
      applyTimeline: true,
      applyBudget: true,
    });
    expect(applied).toEqual({
      ok: true,
      tasksCreated: 2,
      timelineUpdated: true,
      budgetUpdated: true,
    });

    // Tasks created unchecked and strictly UNASSIGNED!
    const postTasks = await admin.query(api.projects.tasks, { projectId });
    expect(postTasks.tasks).toHaveLength(2);
    expect(postTasks.tasks[0]!.title).toBe("Confirm PO with Finance for 7 net-new laptops");
    expect(postTasks.tasks[0]!.assigneeName).toBeNull();
    expect(postTasks.tasks[1]!.assigneeName).toBeNull();
    expect(postTasks.tasks.every((row) => row.done === false)).toBe(true);

    // Project timeline & budget updated as explicitly confirmed
    const postProject = await admin.query(api.projects.get, { projectId });
    expect(postProject.project.startDay).toBe("2026-11-10");
    expect(postProject.project.dueDay).toBe("2026-12-01");
    expect(postProject.project.budgetMinor).toBe(1_095_000);
    expect(postProject.project.budgetCurrency).toBe("USD");

    // ZERO notifications, ZERO scheduledCheckouts, ZERO loans, ZERO stockMovements created!
    const sideEffects = await t.run(async (ctx) => ({
      notifications: await ctx.db.query("notifications").collect(),
      scheduledCheckouts: await ctx.db.query("scheduledCheckouts").collect(),
      loans: await ctx.db.query("loans").collect(),
      stockMovements: await ctx.db.query("stockMovements").collect(),
    }));
    expect(sideEffects.notifications).toHaveLength(0);
    expect(sideEffects.scheduledCheckouts).toHaveLength(0);
    expect(sideEffects.loans).toHaveLength(0);
    expect(sideEffects.stockMovements).toHaveLength(0);

    // Cannot apply twice!
    await expect(
      admin.mutation(api.projectPlans.applyPlan, {
        draftId,
        createTasks: true,
        applyTimeline: false,
        applyBudget: false,
      }),
    ).rejects.toThrow(/already applied/i);
  });

  test("mocked Anthropic draft can be discarded cleanly without creating tasks or modifying the project", async () => {
    vi.useFakeTimers();
    const { admin, t, userId } = await bootTwoCompanies(["projects", "projectTasks", "projectCosts"]);
    const adminUserId = await userId("ba-admin");
    const tenantId = await t.run(async (ctx) => (await ctx.db.get(adminUserId))!.tenantId);
    const { hqLoc } = await seedEnvironment(admin, t, tenantId);
    await enableProjectPlanningAi(admin, { provider: "anthropic" });

    const { projectId } = await admin.mutation(api.projects.create, {
      name: "Office Move Option B",
      status: "planned",
      ownerUserId: adminUserId,
      members: [],
      locationIds: [hqLoc],
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      anthropicJson({
        summary: "Weekend office move checklist.",
        startDay: "2026-11-20",
        dueDay: "2026-11-23",
        timelineAssumption: "Weekend cutover.",
        phases: [],
        tasks: [
          {
            title: "De-rack switches",
            notes: "Label all uplinks.",
            phase: null,
            dueDay: "2026-11-21",
            dateAssumption: "Saturday morning.",
          },
        ],
        equipment: [],
        assumptions: ["ISP circuit live by Friday."],
        risks: [],
      }),
    );

    const { draftId } = await admin.mutation(api.projectPlans.start, {
      projectId,
      kind: "move",
      brief: "Move 20 desks to floor 4 over a weekend.",
      generateWithAi: true,
    });
    await t.action(internal.projectPlansAnalyze.run, { draftId });

    await admin.mutation(api.projectPlans.discard, { draftId });
    const discarded = await admin.query(api.projectPlans.get, { draftId });
    expect(discarded.status).toBe("discarded");

    // Zero tasks created, project dates unchanged, cannot apply after discard
    expect((await admin.query(api.projects.tasks, { projectId })).tasks).toHaveLength(0);
    expect((await admin.query(api.projects.get, { projectId })).project.startDay).toBeNull();
    await expect(
      admin.mutation(api.projectPlans.applyPlan, {
        draftId,
        createTasks: true,
        applyTimeline: false,
        applyBudget: false,
      }),
    ).rejects.toThrow(/discarded/i);
  });

  test("preserves manual edits and notes across provider 503 failure and mocked OpenAI retry until explicitly replaced", async () => {
    vi.useFakeTimers();
    const { admin, t, userId } = await bootTwoCompanies(["projects", "projectTasks", "projectCosts"]);
    const adminUserId = await userId("ba-admin");
    const tenantId = await t.run(async (ctx) => (await ctx.db.get(adminUserId))!.tenantId);
    const { hqLoc } = await seedEnvironment(admin, t, tenantId);
    await enableProjectPlanningAi(admin, { provider: "openai" });

    const { projectId } = await admin.mutation(api.projects.create, {
      name: "Branch Wi-Fi Rollout",
      status: "planned",
      ownerUserId: adminUserId,
      members: [],
      locationIds: [hqLoc],
    });

    // 1. Start manual draft and save manual work
    const { draftId } = await admin.mutation(api.projectPlans.start, {
      projectId,
      kind: "rollout",
      brief: "Deploy 6 Wi-Fi 7 APs across HQ.",
      generateWithAi: false,
    });
    const manualDraft = {
      summary: "Manual Wi-Fi rollout plan",
      startDay: "2026-12-01",
      dueDay: "2026-12-10",
      timelineAssumption: "Manual cutover schedule",
      phases: [],
      tasks: [
        {
          id: "m-1",
          title: "Owner custom survey task",
          notes: "Keep this exact task!",
          phase: null,
          dueDay: "2026-12-02",
          dateAssumption: "Day 2",
        },
      ],
      equipment: [],
      assumptions: ["PoE+ ports already available."],
      risks: [],
    };
    await admin.mutation(api.projectPlans.saveDraft, {
      draftId,
      draftJson: JSON.stringify(manualDraft),
      manualNotes: "Do not lose these vendor contact notes.",
    });

    // 2. Retry with AI -> provider returns 503 -> manual edits & notes survive intact!
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("Service Unavailable", { status: 503 }),
    );
    await admin.mutation(api.projectPlans.retryAi, { draftId });
    await t.action(internal.projectPlansAnalyze.run, { draftId });

    const failed = await admin.query(api.projectPlans.get, { draftId });
    expect(failed.status).toBe("failed");
    expect(failed.editedByOwner).toBe(true);
    expect(failed.editedDraft?.tasks[0]?.title).toBe("Owner custom survey task");
    expect(failed.manualNotes).toBe("Do not lose these vendor contact notes.");

    // 3. Retry again -> mocked OpenAI succeeds -> manual draft STILL preserved until explicit applyAiDraft!
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      openAiJson({
        summary: "OpenAI Wi-Fi rollout draft",
        startDay: "2026-12-01",
        dueDay: "2026-12-12",
        timelineAssumption: "2-week AP installation.",
        phases: [],
        tasks: [
          {
            title: "Mount 6 Wi-Fi 7 access points",
            notes: "Verify PoE+ power draw.",
            phase: null,
            dueDay: "2026-12-05",
            dateAssumption: "After cabling check.",
          },
        ],
        equipment: [],
        assumptions: ["Existing PoE switches have spare budget."],
        risks: [],
      }),
    );
    await admin.mutation(api.projectPlans.retryAi, { draftId });
    await t.action(internal.projectPlansAnalyze.run, { draftId });

    const ready = await admin.query(api.projectPlans.get, { draftId });
    expect(ready.status).toBe("ready");
    expect(ready.editedByOwner).toBe(true);
    expect(ready.editedDraft?.tasks[0]?.title).toBe("Owner custom survey task");
    expect(ready.aiDraft?.tasks[0]?.title).toBe("Mount 6 Wi-Fi 7 access points");
    expect(ready.manualNotes).toBe("Do not lose these vendor contact notes.");

    // 4. Explicit applyAiDraft switches editedDraft to AI draft while preserving manualNotes!
    await admin.mutation(api.projectPlans.applyAiDraft, { draftId });
    const replaced = await admin.query(api.projectPlans.get, { draftId });
    expect(replaced.editedByOwner).toBe(false);
    expect(replaced.editedDraft?.tasks[0]?.title).toBe("Mount 6 Wi-Fi 7 access points");
    expect(replaced.manualNotes).toBe("Do not lose these vendor contact notes.");
  });
});
