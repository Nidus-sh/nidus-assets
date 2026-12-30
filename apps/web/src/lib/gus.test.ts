import assert from "node:assert/strict";
import test from "node:test";
import {
  ROLE_PERMISSIONS,
  allowedGusTools,
  extractGusRecords,
  summarizeGusToolCall,
} from "@itam/shared";

test("allowedGusTools enforces role permissions, enabled modules, location scope, and the actions toggle", () => {
  const allModules = [
    "inventory",
    "maintenance",
    "projects",
    "projectTasks",
    "contracts",
    "licenses",
    "loaners",
    "reports",
  ] as const;

  // Read-only mode (actionsEnabled = false): zero write tools even for admin, clarify always included.
  const adminReadOnly = allowedGusTools(ROLE_PERMISSIONS.admin, allModules, true, false);
  assert.equal(adminReadOnly.some((t) => t.kind === "write"), false);
  assert.equal(adminReadOnly.some((t) => t.name === "ask_clarification"), true);
  assert.equal(adminReadOnly.some((t) => t.name === "search_assets"), true);

  // Actions enabled for admin: all 16 day-to-day write tools available, zero destructive deletes/admin tools.
  const adminWithActions = allowedGusTools(ROLE_PERMISSIONS.admin, allModules, true, true);
  assert.equal(adminWithActions.filter((t) => t.kind === "write").length, 16);
  assert.equal(adminWithActions.some((t) => t.name.includes("delete") || t.name.includes("archive")), false);

  // Viewer stays strictly read-only even when company actions toggle is on!
  const viewerTools = allowedGusTools(ROLE_PERMISSIONS.viewer, allModules, true, true);
  assert.equal(viewerTools.some((t) => t.kind === "write"), false);

  // Location-scoped tech gets asset/project/repair write tools, NOT company-wide licenses or refresh forecast.
  const scopedTech = allowedGusTools(ROLE_PERMISSIONS.tech, allModules, false, true);
  assert.equal(scopedTech.some((t) => t.name === "assign_asset"), true);
  assert.equal(scopedTech.some((t) => t.name === "move_stock"), false);
  assert.equal(scopedTech.some((t) => t.name === "search_licenses"), false);
  assert.equal(scopedTech.some((t) => t.name === "create_license"), false);
  assert.equal(scopedTech.some((t) => t.name === "list_refresh_forecast"), false);

  // Disabled modules remove their corresponding tools cleanly.
  const noProjects = allowedGusTools(ROLE_PERMISSIONS.admin, ["inventory"], true, true);
  assert.equal(noProjects.some((t) => t.name === "search_projects"), false);
  assert.equal(noProjects.some((t) => t.name === "create_project"), false);
  assert.equal(noProjects.some((t) => t.name === "move_stock"), true);
});

test("summarizeGusToolCall produces crisp trace steps for reads, proposals, clarifications, and errors", () => {
  const readStep = summarizeGusToolCall(
    "step-1",
    "search_assets",
    { query: "MacBook" },
    { ok: true, data: { totalMatches: 3 } },
  );
  assert.equal(readStep.kind, "read");
  assert.equal(readStep.status, "ok");
  assert.match(readStep.detail, /MacBook/);
  assert.match(readStep.detail, /3 matches/);

  const proposeStep = summarizeGusToolCall(
    "step-2",
    "assign_asset",
    { assetTag: "LAP-1" },
    {
      ok: true,
      proposal: {
        id: "act-1",
        tool: "assign_asset",
        title: "Assign LAP-1 to Sarah Chen",
        summary: "Assign LAP-1 to Sarah Chen.",
        target: { kind: "asset", id: "a1", label: "LAP-1 · MacBook" },
        changes: [],
        warnings: [],
        args: {},
      },
    },
  );
  assert.equal(proposeStep.kind, "propose");
  assert.equal(proposeStep.label, "Drafted: Assign LAP-1 to Sarah Chen");
  assert.match(proposeStep.detail, /approval/i);

  const clarifyStep = summarizeGusToolCall(
    "step-3",
    "ask_clarification",
    { question: "Which Sarah?" },
    { ok: true },
  );
  assert.equal(clarifyStep.kind, "clarify");
  assert.equal(clarifyStep.label, "Asked for clarification");

  const errStep = summarizeGusToolCall(
    "step-4",
    "assign_asset",
    { assetTag: "LAP-1" },
    { ok: false, error: "Multiple people matched Sarah" },
  );
  assert.equal(errStep.status, "error");
  assert.match(errStep.detail, /Multiple people/);
});

test("extractGusRecords extracts grounded clickable record links across catalogs", () => {
  const assets = extractGusRecords("search_assets", {
    assets: [{ id: "a1", assetTag: "LAP-1", name: "MacBook", status: "in_stock", location: "HQ", purchaseCost: "USD 1,500.00" }],
  });
  assert.deepEqual(assets, [
    { id: "a1", kind: "asset", title: "LAP-1 · MacBook", detail: "in_stock · HQ", date: "", cost: "USD 1,500.00" },
  ]);

  const stock = extractGusRecords("search_stock", {
    stock: [{ id: "s1", sku: "USB-1", name: "USB-C Cable", onHand: 2, unit: "each", lowStock: true }],
  });
  assert.equal(stock[0]!.kind, "stock");
  assert.match(stock[0]!.detail, /Low stock/);

  const projects = extractGusRecords("search_projects", {
    projects: [{ id: "p1", code: "MOVE-1", name: "Office Move", statusLabel: "Active", owner: "Ada", dueDay: "2027-01-15" }],
  });
  assert.equal(projects[0]!.kind, "project");
  assert.equal(projects[0]!.title, "MOVE-1 · Office Move");
});
