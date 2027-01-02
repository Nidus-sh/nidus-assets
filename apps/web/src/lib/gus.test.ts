import assert from "node:assert/strict";
import test from "node:test";
import {
  ROLE_PERMISSIONS,
  allowedGusTools,
  extractGusRecords,
  formatGusMoney,
  humanizeGusStatus,
  parseGusMarkdown,
  stripGusMarkdown,
  summarizeGusToolCall,
} from "@itam/shared";

test("allowedGusTools enforces role permissions, enabled modules, location scope, and the actions toggle", () => {
  const allModules = [
    "inventory",
    "invoices",
    "discovery",
    "support",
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
  assert.equal(adminReadOnly.some((t) => t.name === "list_vendors"), true);
  assert.equal(adminReadOnly.some((t) => t.name === "list_audit_campaigns"), true);
  assert.equal(adminReadOnly.some((t) => t.name === "list_ai_tools"), true);
  assert.equal(adminReadOnly.some((t) => t.name === "stock_forecast_summary"), true);

  // Actions enabled for admin: all 18 day-to-day write tools available, zero destructive deletes/admin tools.
  const adminWithActions = allowedGusTools(ROLE_PERMISSIONS.admin, allModules, true, true);
  assert.equal(adminWithActions.filter((t) => t.kind === "write").length, 18);
  assert.equal(adminWithActions.some((t) => t.name === "schedule_checkout"), true);
  assert.equal(adminWithActions.some((t) => t.name === "reserve_loaner"), true);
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

test("extractGusRecords extracts grounded clickable record links with deduplicated titles, readable statuses, labeled dates, and formatted costs", () => {
  const assets = extractGusRecords("search_assets", {
    assets: [
      {
        id: "a1",
        assetTag: "LAP-1",
        name: "MacBook",
        status: "in_stock",
        location: "HQ",
        warrantyExpires: "2027-02-02",
        purchaseCost: "USD 1399.00",
      },
      // Duplicate tag == name falls back to make/model instead of "LT-1 · LT-1"
      {
        id: "a2",
        assetTag: "LT-0PX007436476",
        name: "LT-0PX007436476",
        make: "ASUS",
        model: "Zenbook 14",
        status: "assigned",
        holder: "Ja'Vare De Grace",
        location: "4 South Main Street",
        warrantyExpires: "2027-02-02",
        purchaseCost: "USD 1399.00",
      },
    ],
  });
  assert.deepEqual(assets, [
    {
      id: "a1",
      kind: "asset",
      title: "LAP-1 · MacBook",
      detail: "In stock · HQ",
      date: "Warranty 2027-02-02",
      cost: "$1,399.00",
    },
    {
      id: "a2",
      kind: "asset",
      title: "LT-0PX007436476 · ASUS Zenbook 14",
      detail: "Assigned · Ja'Vare De Grace · 4 South Main Street",
      date: "Warranty 2027-02-02",
      cost: "$1,399.00",
    },
  ]);

  const stock = extractGusRecords("search_stock", {
    stock: [{ id: "s1", sku: "USB-1", name: "USB-1", onHand: 2, unit: "each", lowStock: true }],
  });
  assert.equal(stock[0]!.kind, "stock");
  assert.equal(stock[0]!.title, "USB-1");
  assert.match(stock[0]!.detail, /Low stock/);

  const projects = extractGusRecords("search_projects", {
    projects: [{ id: "p1", code: "MOVE-1", name: "Office Move", statusLabel: "Active", owner: "Ada", dueDay: "2027-01-15" }],
  });
  assert.equal(projects[0]!.kind, "project");
  assert.equal(projects[0]!.title, "MOVE-1 · Office Move");
  assert.equal(projects[0]!.date, "Due 2027-01-15");
});

test("parseGusMarkdown and stripGusMarkdown cleanly render real GUS markdown and block unsafe links", () => {
  const sample = [
    "Ja'Vare De Grace (`jdegrace@peopleincfr.org`) currently has 1 assigned asset:",
    "",
    "- **LT-0PX007436476** — ASUS Zenbook 14",
    "  (`UX3405CA_UX3405CA`, Laptop)",
    "- **Status:** Assigned (in_stock_test stays literal)",
    "- [Open asset](/assets/123) and [bad](javascript:alert(1))",
  ].join("\n");

  const blocks = parseGusMarkdown(sample);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0]!.type, "paragraph");
  assert.equal(blocks[1]!.type, "list");
  if (blocks[1]!.type === "list") {
    assert.equal(blocks[1]!.ordered, false);
    assert.equal(blocks[1]!.items.length, 3);
    // Underscores inside identifiers must never become italic nodes.
    const statusItem = blocks[1]!.items[1]!;
    assert.equal(statusItem.inlines.some((n) => n.type === "italic"), false);
    // Safe internal link is parsed; javascript: link stays inert plain text.
    const linkItem = blocks[1]!.items[2]!;
    const links = linkItem.inlines.filter((n) => n.type === "link");
    assert.equal(links.length, 1);
    assert.equal(links[0]!.type === "link" && links[0]!.href, "/assets/123");
  }

  const plain = stripGusMarkdown(sample);
  assert.equal(plain.includes("**"), false);
  assert.equal(plain.includes("`"), false);
  assert.match(plain, /• LT-0PX007436476 — ASUS Zenbook 14/);
  assert.match(plain, /• Status: Assigned/);
});

test("parseGusMarkdown supports headings, tables, ordered lists, and fenced code", () => {
  const md = [
    "### Summary",
    "",
    "| Tag | Status |",
    "| --- | --- |",
    "| `LAP-1` | **Assigned** |",
    "",
    "1. First step",
    "2. Second step",
    "",
    "```",
    "LT-0PX007436476",
    "```",
  ].join("\n");

  const blocks = parseGusMarkdown(md);
  assert.deepEqual(
    blocks.map((b) => b.type),
    ["heading", "table", "list", "code"],
  );
  if (blocks[1]!.type === "table") {
    assert.equal(blocks[1]!.headers.length, 2);
    assert.equal(blocks[1]!.rows.length, 1);
  }
});

test("formatGusMoney and humanizeGusStatus format currency and backend enums cleanly", () => {
  assert.equal(formatGusMoney("USD 1399.00"), "$1,399.00");
  assert.equal(formatGusMoney("USD 1,500.50"), "$1,500.50");
  assert.equal(formatGusMoney("EUR 990.00"), "€990.00");
  assert.equal(formatGusMoney(""), "");
  assert.equal(humanizeGusStatus("assigned"), "Assigned");
  assert.equal(humanizeGusStatus("in_stock"), "In stock");
  assert.equal(humanizeGusStatus("in_repair"), "In repair");
  assert.equal(humanizeGusStatus("decide_soon"), "Decide soon");
});
