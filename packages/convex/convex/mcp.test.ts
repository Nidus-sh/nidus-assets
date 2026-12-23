import { API_SCOPES } from "@itam/shared";
import { expect, test } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api } from "./_generated/api";
import { handleMcpHttp, type McpRunner } from "./lib/mcpHttp";

type TestCtx = Awaited<ReturnType<typeof bootTwoCompanies>>["t"];

function runnerFor(t: TestCtx): McpRunner {
  return {
    runQuery: ((ref: Parameters<TestCtx["query"]>[0], args: Parameters<TestCtx["query"]>[1]) =>
      t.query(ref, args)) as McpRunner["runQuery"],
    runMutation: ((ref: Parameters<TestCtx["mutation"]>[0], args: Parameters<TestCtx["mutation"]>[1]) =>
      t.mutation(ref, args)) as McpRunner["runMutation"],
  };
}

type RpcRes = {
  jsonrpc: "2.0";
  id: unknown;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

async function mcpPost(t: TestCtx, key: string | null, body: unknown) {
  const res = await handleMcpHttp(
    runnerFor(t),
    new Request("https://acme.nidus.sh/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
  return {
    status: res.status,
    headers: res.headers,
    json: res.status === 202 || res.status === 204 ? null : ((await res.json()) as RpcRes),
  };
}

test("MCP transport enforces Bearer auth, CORS, stateless HTTP methods, and notifications", async () => {
  const { t, admin } = await bootTwoCompanies(["api"]);
  const { key, keyId } = await admin.mutation(api.publicApi.createKey, { name: "ChatGPT", scopes: ["assets.read"] });

  const unauth = await mcpPost(t, null, { jsonrpc: "2.0", id: 1, method: "ping" });
  expect(unauth.status).toBe(401);

  const preflight = await handleMcpHttp(runnerFor(t), new Request("https://acme.nidus.sh/api/mcp", { method: "OPTIONS" }));
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("access-control-allow-origin")).toBe("*");

  const getRes = await handleMcpHttp(runnerFor(t), new Request("https://acme.nidus.sh/api/mcp", { method: "GET" }));
  expect(getRes.status).toBe(405);

  const delRes = await handleMcpHttp(runnerFor(t), new Request("https://acme.nidus.sh/api/mcp", { method: "DELETE" }));
  expect(delRes.status).toBe(204);

  const init = await mcpPost(t, key, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", clientInfo: { name: "chatgpt", version: "1.0" }, capabilities: {} },
  });
  expect(init.status).toBe(200);
  expect(init.headers.get("mcp-protocol-version")).toBe("2025-06-18");
  expect(init.json?.result).toMatchObject({
    protocolVersion: "2025-06-18",
    serverInfo: { name: "nidus-mcp" },
  });

  const notif = await mcpPost(t, key, { jsonrpc: "2.0", method: "notifications/initialized" });
  expect(notif.status).toBe(202);

  await admin.mutation(api.publicApi.revokeKey, { keyId });
  const revoked = await mcpPost(t, key, { jsonrpc: "2.0", id: 2, method: "ping" });
  expect(revoked.status).toBe(401);
});

test("tools/list dynamically filters by scopes and enabled modules, and blocks unauthorized writes", async () => {
  const { t, admin } = await bootTwoCompanies(["api"]);
  const { key } = await admin.mutation(api.publicApi.createKey, { name: "Reader", scopes: ["assets.read"] });

  const list = await mcpPost(t, key, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const names = ((list.json?.result?.tools ?? []) as Array<{ name: string }>).map((tool) => tool.name);
  expect(names).toContain("nidus_overview");
  expect(names).toContain("search_assets");
  expect(names).not.toContain("create_asset");
  expect(names).not.toContain("search_projects");

  const deniedWrite = await mcpPost(t, key, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "create_asset", arguments: { assetTag: "DENY-1", name: "Laptop" } },
  });
  expect(deniedWrite.status).toBe(200);
  expect(deniedWrite.json?.result?.isError).toBe(true);
  const deniedContent = (deniedWrite.json?.result?.content ?? []) as Array<{ text: string }>;
  expect(String(deniedContent[0]?.text)).toMatch(/assets\.write/);
});

test("full-scope MCP agent can create, search, assign, return assets, manage projects/tasks, stock, repairs, and contracts", async () => {
  const { t, admin, other } = await bootTwoCompanies([
    "api",
    "projects",
    "projectTasks",
    "maintenance",
    "contracts",
    "licenses",
  ]);
  const { key } = await admin.mutation(api.publicApi.createKey, { name: "Full Agent", scopes: [...API_SCOPES] });
  await admin.mutation(api.locations.create, { name: "North HQ", kind: "office" });
  await admin.mutation(api.categories.create, { name: "Laptop", kind: "asset" });
  await admin.mutation(api.stock.create, { name: "USB-C Cable", sku: "USBC-1" });
  await makeAsset(other, "OTHER-CO-1");

  async function call(name: string, args: Record<string, unknown> = {}) {
    const res = await mcpPost(t, key, {
      jsonrpc: "2.0",
      id: name,
      method: "tools/call",
      params: { name, arguments: args },
    });
    expect(res.status).toBe(200);
    expect(res.json?.result?.isError).toBeUndefined();
    return res.json?.result?.structuredContent as Record<string, unknown>;
  }

  // Create, assign, fuzzy-search, and return an asset
  const created = await call("create_asset", {
    assetTag: "MCP-LAP-1",
    name: "MacBook Pro 14",
    category: "Laptop",
    location: "North HQ",
    make: "Apple",
    model: "M4 Pro",
    serials: ["SN-MCP-1"],
  });
  expect(created.assetTag).toBe("MCP-LAP-1");

  const assigned = await call("assign_asset", { assetTag: "MCP-LAP-1", assignee: "Tim Tech" });
  expect(assigned.assignedTo).toBe("Tim Tech");

  const foundAssets = await call("search_assets", { holder: "Tim's", query: "macbook" });
  expect(foundAssets.totalMatches).toBe(1);
  expect((foundAssets.assets as Array<{ assetTag: string }>)[0]?.assetTag).toBe("MCP-LAP-1");
  // Tenant isolation: OTHER-CO-1 must never appear
  const allAssets = await call("search_assets", {});
  expect((allAssets.assets as Array<{ assetTag: string }>).some((a) => a.assetTag === "OTHER-CO-1")).toBe(false);

  const returned = await call("return_asset", { assetTag: "MCP-LAP-1", location: "North HQ", returnCondition: "good" });
  expect(returned.status).toBe("in_stock");

  // Create project with possessive name, fuzzy search it, add/complete task, link asset
  const project = await call("create_project", {
    name: "St. Mary's Office Move",
    code: "MARY-2026",
    status: "active",
    locations: ["North HQ"],
    budgetMinor: 500000,
    budgetCurrency: "USD",
  });
  expect(project.code).toBe("MARY-2026");

  const foundProjects = await call("search_projects", { query: "St Marys move", status: "open" });
  expect(foundProjects.totalMatches).toBe(1);

  const task = await call("add_project_task", { project: "Mary's", title: "Rack core switches" });
  const doneTask = await call("complete_project_task", { taskId: String(task.taskId), done: true });
  expect(doneTask.done).toBe(true);

  const link = await call("link_asset_to_project", { project: "Mary's", assetTag: "MCP-LAP-1", role: "deployed" });
  expect(link.assetTag).toBe("MCP-LAP-1");

  const projectDetail = await call("get_project", { name: "Mary's" });
  expect((projectDetail.tasks as Array<{ done: boolean }>)[0]?.done).toBe(true);
  expect((projectDetail.assets as Array<{ assetTag: string }>)[0]?.assetTag).toBe("MCP-LAP-1");

  // Stock movement & lookup
  await call("move_stock", { sku: "USBC-1", movementType: "receipt", quantity: 10, toLocation: "North HQ" });
  const stock = await call("search_stock", { query: "usb", location: "North" });
  expect((stock.stock as Array<{ onHand: number }>)[0]?.onHand).toBe(10);

  // Repairs open -> list -> close
  const repair = await call("open_repair", { assetTag: "MCP-LAP-1", title: "Replace battery", markInRepair: true });
  const repairs = await call("list_repairs", { status: "open" });
  expect(repairs.totalMatches).toBe(1);
  const closed = await call("close_repair", {
    recordId: String(repair.recordId),
    outcome: "done",
    resolution: "New battery installed",
    costMinor: 19900,
    currency: "USD",
  });
  expect(closed.status).toBe("done");

  // Contracts create -> search
  await call("create_contract", {
    name: "AppleCare Enterprise",
    vendor: "Apple",
    kind: "support",
    billing: "yearly",
    costMinor: 120000,
    currency: "USD",
    autoRenews: true,
    endDay: "2027-12-31",
  });
  const contracts = await call("search_contracts", { query: "applecare" });
  expect(contracts.totalMatches).toBe(1);

  // Resources & prompts
  const overviewResource = await mcpPost(t, key, {
    jsonrpc: "2.0",
    id: "res",
    method: "resources/read",
    params: { uri: "nidus://overview" },
  });
  expect(overviewResource.status).toBe(200);
  const overviewContents = (overviewResource.json?.result?.contents ?? []) as Array<{ text: string }>;
  expect(String(overviewContents[0]?.text)).toContain("North HQ");

  const prompt = await mcpPost(t, key, {
    jsonrpc: "2.0",
    id: "prompt",
    method: "prompts/get",
    params: { name: "project-brief", arguments: { project: "Mary's" } },
  });
  expect(prompt.status).toBe(200);
  expect(JSON.stringify(prompt.json?.result)).toContain("Mary's");
});

test("MCP exposes inline Apps SDK widgets via tool _meta and ui:// resources", async () => {
  const { t, admin } = await bootTwoCompanies(["api", "projects"]);
  const { key } = await admin.mutation(api.publicApi.createKey, {
    name: "ChatGPT App",
    scopes: ["assets.read", "projects.read"],
  });

  const list = await mcpPost(t, key, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const tools = (list.json?.result?.tools ?? []) as Array<{ name: string; _meta?: Record<string, unknown> }>;
  const getAsset = tools.find((tool) => tool.name === "get_asset");
  const searchAssets = tools.find((tool) => tool.name === "search_assets");
  const getProject = tools.find((tool) => tool.name === "get_project");
  expect(getAsset?._meta).toMatchObject({
    ui: { resourceUri: "ui://nidus/asset-card.html" },
    "openai/outputTemplate": "ui://nidus/asset-card.html",
  });
  expect(searchAssets?._meta).toMatchObject({
    ui: { resourceUri: "ui://nidus/asset-list.html" },
    "openai/outputTemplate": "ui://nidus/asset-list.html",
  });
  expect(getProject?._meta).toMatchObject({
    ui: { resourceUri: "ui://nidus/project-card.html" },
    "openai/outputTemplate": "ui://nidus/project-card.html",
  });

  const resources = await mcpPost(t, key, { jsonrpc: "2.0", id: 2, method: "resources/list" });
  const resList = (resources.json?.result?.resources ?? []) as Array<{ uri: string; mimeType: string }>;
  expect(resList.find((r) => r.uri === "ui://nidus/asset-card.html")?.mimeType).toBe("text/html;profile=mcp-app");
  expect(resList.find((r) => r.uri === "ui://nidus/asset-list.html")?.mimeType).toBe("text/html;profile=mcp-app");
  expect(resList.find((r) => r.uri === "ui://nidus/project-card.html")?.mimeType).toBe("text/html;profile=mcp-app");

  for (const uri of ["ui://nidus/asset-card.html", "ui://nidus/asset-list.html", "ui://nidus/project-card.html"]) {
    const read = await mcpPost(t, key, { jsonrpc: "2.0", id: uri, method: "resources/read", params: { uri } });
    expect(read.status).toBe(200);
    const contents = (read.json?.result?.contents ?? []) as Array<{
      uri: string;
      mimeType: string;
      text: string;
      _meta?: Record<string, unknown>;
    }>;
    expect(contents[0]?.mimeType).toBe("text/html;profile=mcp-app");
    expect(contents[0]?.text).toContain("<!doctype html>");
    expect(contents[0]?.text).toContain("ui/notifications/initialized");
    expect(contents[0]?.text).toContain("ui/notifications/tool-result");
    expect(contents[0]?.text).toContain("window.openai");
    expect(contents[0]?._meta).toMatchObject({
      "openai/widgetCSP": { connect_domains: [], resource_domains: [] },
    });
  }

  const templates = await mcpPost(t, key, { jsonrpc: "2.0", id: "tpl", method: "resources/templates/list" });
  expect(templates.status).toBe(200);
  expect(templates.json?.result).toEqual({ resourceTemplates: [] });
});
