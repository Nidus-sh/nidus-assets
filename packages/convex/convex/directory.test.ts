/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { createFakeGraphFetch, fakeDirectory } from "./lib/directoryFake";
import { initialDeltaUrl, parseDeltaPage, PERMISSION_MESSAGE } from "./lib/directoryGraph";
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
const TENANT_C = "77777777-7777-4777-8777-777777777777";
const CLIENT_B = "33333333-3333-4333-8333-333333333333";
const CLIENT_C = "88888888-8888-4888-8888-888888888888";
const ADMIN_GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const OWNER_OID = "56565656-5656-4565-8565-565656565656";
const OTHER_CO_OID = "57575757-5757-4575-8575-575757575757";
const VIEWER_OID = "58585858-5858-4585-8585-585858585858";
const G = "https://graph.microsoft.com/v1.0";

type Body = Record<string, unknown>;
type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

function user(id: string, extra: Body = {}): Body {
  return { id, displayName: `Person ${id.slice(-4)}`, userPrincipalName: `p${id.slice(-4)}@nw.example`, accountEnabled: true, userType: "Member", ...extra };
}

function oid(n: number) {
  return `c0000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

/** A scripted Graph: pages keyed by URL, plus org data for $batch. */
function scriptedGraph(
  pages: Record<string, Response | (() => Response)>,
  org: Record<string, Body> = {},
  /** Answers for /users/{id}/manager; anyone missing has no manager (404). */
  managers: Record<string, string> = {},
  managerLookups: string[] = [],
) {
  const calls: string[] = [];
  const handler: Handler = (url, init) => {
    calls.push(url);
    if (url.startsWith("https://login.microsoftonline.com/")) return json({ access_token: "t" });
    if (url === `${G}/$batch`) {
      const body = JSON.parse(String(init?.body)) as { requests: Array<{ id: string; url: string }> };
      return json({
        responses: body.requests.map((r) => {
          const [id, sub] = r.url.split("/users/")[1].split("?")[0].split("/");
          if (sub === "manager") {
            managerLookups.push(id);
            const manager = managers[id];
            return manager ? { id: r.id, status: 200, body: { id: manager } } : { id: r.id, status: 404, body: {} };
          }
          return { id: r.id, status: 200, body: { id, employeeOrgData: org[id] ?? null } };
        }),
      });
    }
    const page = pages[url];
    if (!page) return json({ error: { code: "NotFound" } }, 404);
    return typeof page === "function" ? page() : page.clone();
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init)));
  return calls;
}

async function boot() {
  process.env.MICROSOFT_TENANT_ID = TENANT_A;
  process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  delete process.env.ITAM_DIRECTORY_FAKE;
  delete process.env.ITAM_LOCAL_DEV_BYPASS;
  const t = convexTest(schema, modules);
  await t.mutation(api.authz.ensureSystemRoles, {});
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-root", entraObjectId: ADMIN_OID, entraTenantId: TENANT_A, displayName: "Root", groupIds: [ADMIN_GROUP], source: "graph",
  });
  const root = t.withIdentity({ subject: "ba-root" });
  await root.mutation(internal.tenants.provision, { name: "Northwind", slug: "northwind", entraDirectoryId: TENANT_B, clientId: CLIENT_B, clientSecret: "northwind-secret-value" });
  await root.mutation(internal.tenants.provision, { name: "Contoso", slug: "contoso", entraDirectoryId: TENANT_C, clientId: CLIENT_C, clientSecret: "contoso-secret-value" });
  // First Microsoft sign-in in a company becomes its Admin.
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-owner", entraObjectId: OWNER_OID, entraTenantId: TENANT_B, displayName: "Nora Owner", groupIds: [], source: "graph",
  });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-contoso", entraObjectId: OTHER_CO_OID, entraTenantId: TENANT_C, displayName: "Cy Contoso", groupIds: [], source: "graph",
  });
  const tenantId = await t.run(async (ctx) => (await ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", "northwind")).unique())!._id);
  const contosoId = await t.run(async (ctx) => (await ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", "contoso")).unique())!._id);
  return { t, tenantId, contosoId, owner: t.withIdentity({ subject: "ba-owner" }), contoso: t.withIdentity({ subject: "ba-contoso" }) };
}

type Boot = Awaited<ReturnType<typeof boot>>;

/** Runs a sync to completion one page at a time, like the scheduler would. */
async function runSync(b: Boot, tenantId: Id<"tenants"> = b.tenantId, maxPages = 50) {
  const claimed = await b.t.mutation(internal.directory.startRun, { tenantId, trigger: "manual" });
  if (!("runId" in claimed)) return { claimed, results: [] as string[] };
  return { claimed, results: await drive(b, claimed, maxPages) };
}

async function drive(b: Boot, claimed: { runId: Id<"directorySyncRuns">; leaseId: string }, maxPages = 50) {
  const results: string[] = [];
  for (let i = 0; i < maxPages; i += 1) {
    const result = await b.t.action(internal.directory.processPage, claimed);
    results.push(result.status);
    if (result.status !== "continued" && result.status !== "resync") break;
  }
  // Sweeps scheduled by the last page.
  await b.t.mutation(internal.directory.sweepDeparted, { runId: claimed.runId, cursor: null });
  return results;
}

async function people(b: Boot, tenantId = b.tenantId) {
  return await b.t.run(async (ctx) => await ctx.db.query("directoryPeople").withIndex("by_tenant", (q) => q.eq("tenantId", tenantId)).collect());
}

async function runs(b: Boot) {
  return await b.t.run(async (ctx) => await ctx.db.query("directorySyncRuns").collect());
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const P2 = `${G}/users/delta?$skiptoken=2`;
const DELTA = `${G}/users/delta?$deltatoken=d1`;

describe("directory graph parsing", () => {
  test("reads users, removals, manager delta, and rejects off-host links", () => {
    const page = parseDeltaPage({
      value: [
        user(oid(1), { "manager@delta": [{ id: oid(2) }], mail: "A@NW.example" }),
        { id: oid(3), "@removed": { reason: "changed" } },
      ],
      "@odata.nextLink": "https://evil.example/next",
    });
    expect(page.users[0]).toMatchObject({ entraObjectId: oid(1), managerEntraId: oid(2), mail: "a@nw.example", removed: false });
    expect(page.users[1]).toEqual({ entraObjectId: oid(3), removed: true });
    expect(page.nextLink).toBeUndefined();
  });
});

describe("directory sync", () => {
  test("pages, resumes from the saved nextLink after a mid-run failure, then finishes", async () => {
    const b = await boot();
    let failSecond = true;
    const calls = scriptedGraph(
      {
        [initialDeltaUrl()]: json({ value: [user(oid(1)), user(oid(2), { "manager@delta": [{ id: oid(1) }] })], "@odata.nextLink": P2 }),
        [P2]: () => (failSecond ? json({ error: { code: "ServiceUnavailable" } }, 500) : json({ value: [user(oid(3))], "@odata.deltaLink": DELTA })),
      },
      { [oid(1)]: { costCenter: "CC-1", division: "Ops" } },
    );
    const first = await runSync(b);
    expect(first.results).toEqual(["continued", "failed"]);
    let [run] = await runs(b);
    expect(run).toMatchObject({ status: "failed", nextLink: P2, pagesDone: 1, upserted: 2, errorKind: "other" });
    expect((await people(b)).length).toBe(2);

    failSecond = false;
    const before = calls.filter((url) => url === initialDeltaUrl()).length;
    const second = await runSync(b);
    expect(second.results).toEqual(["finished"]);
    expect(calls.filter((url) => url === initialDeltaUrl()).length).toBe(before); // did not restart
    [run] = await runs(b);
    expect(run).toMatchObject({ status: "done", deltaLink: DELTA, pagesDone: 2, upserted: 3, attempts: 2 });
    const rows = await people(b);
    expect(rows.length).toBe(3);
    const ana = rows.find((p) => p.entraObjectId === oid(1))!;
    expect(ana).toMatchObject({ costCenter: "CC-1", division: "Ops" });
    const two = rows.find((p) => p.entraObjectId === oid(2))!;
    expect(two.managerPersonId).toBe(ana._id);
  });

  test("upserts are idempotent and the next run uses the deltaLink", async () => {
    const b = await boot();
    const calls = scriptedGraph({
      [initialDeltaUrl()]: json({ value: [user(oid(1)), user(oid(2))], "@odata.deltaLink": DELTA }),
      [DELTA]: json({ value: [user(oid(2), { department: "Finance" }), user(oid(4))], "@odata.deltaLink": `${G}/users/delta?$deltatoken=d2` }),
    });
    await runSync(b);
    await b.t.mutation(internal.directory.applyPage, { runId: (await runs(b))[0]._id, leaseId: "stale", users: [] });
    expect((await people(b)).length).toBe(2);
    const second = await runSync(b);
    expect(second.results).toEqual(["finished"]);
    expect(calls).toContain(DELTA);
    const all = await runs(b);
    expect(all.find((r) => r._id !== all[0]._id)?.mode).toBe("delta");
    const rows = await people(b);
    expect(rows.length).toBe(3);
    expect(rows.find((p) => p.entraObjectId === oid(2))?.department).toBe("Finance");
    // A delta run does not mark unseen people departed.
    expect(rows.every((p) => p.status === "active")).toBe(true);
  });

  test("an expired deltaLink falls back to a full resync", async () => {
    const b = await boot();
    let full = 0;
    scriptedGraph({
      [initialDeltaUrl()]: () => {
        full += 1;
        return json({ value: [user(oid(1))], "@odata.deltaLink": DELTA });
      },
      [DELTA]: json({ error: { code: "syncStateNotFound" } }, 410),
    });
    await runSync(b);
    const second = await runSync(b);
    expect(second.results).toEqual(["resync", "finished"]);
    expect(full).toBe(2);
  });

  test("removed and disabled people become departed/disabled, never deleted, with held assets flagged", async () => {
    const b = await boot();
    scriptedGraph({
      [initialDeltaUrl()]: json({ value: [user(OWNER_OID), user(oid(1)), user(oid(2))], "@odata.deltaLink": DELTA }),
      [DELTA]: json({ value: [{ id: OWNER_OID, "@removed": { reason: "deleted" } }, user(oid(1), { accountEnabled: false })], "@odata.deltaLink": DELTA }),
    });
    await runSync(b);
    const owner = (await people(b)).find((p) => p.entraObjectId === OWNER_OID)!;
    expect(owner.userId).toBeDefined(); // linked to the signed-in user
    // Give the owner an active assignment.
    await b.t.run(async (ctx) => {
      const categoryId = await ctx.db.insert("categories", { tenantId: b.tenantId, name: "Laptops", slug: "laptops", kind: "asset", isArchived: false, createdAt: 0, updatedAt: 0 } as never);
      const assetId = await ctx.db.insert("assets", { tenantId: b.tenantId, categoryId, assetTag: "A-1", name: "Laptop", condition: "good", status: "assigned", customFields: [], searchText: "a-1 laptop", isArchived: false, createdAt: 0, updatedAt: 0 } as never);
      await ctx.db.insert("custodyAssignments", { tenantId: b.tenantId, assetId, assigneeId: owner.userId!, assignedByUserId: owner.userId!, status: "active", assignedAt: 0, suggestedFromIntune: false } as never);
    });
    await runSync(b);
    const rows = await people(b);
    expect(rows.length).toBe(3);
    expect(rows.find((p) => p.entraObjectId === OWNER_OID)).toMatchObject({ status: "departed", departedWithAssets: 1 });
    expect(rows.find((p) => p.entraObjectId === oid(1))?.status).toBe("disabled");
    const audit = await b.t.run(async (ctx) => await ctx.db.query("auditEvents").collect());
    expect(audit.some((e) => e.action === "directory.person_departed")).toBe(true);
    expect(audit.some((e) => e.action === "directory.person_disabled")).toBe(true);
  });

  test("a full sync marks people no longer in the directory as departed", async () => {
    const b = await boot();
    let second = false;
    scriptedGraph({
      [initialDeltaUrl()]: () => json({ value: second ? [user(oid(1))] : [user(oid(1)), user(oid(2))], "@odata.deltaLink": DELTA }),
    });
    await runSync(b);
    second = true;
    await b.t.run(async (ctx) => {
      const settings = await ctx.db.query("directorySettings").first();
      if (settings) await ctx.db.patch(settings._id, { fullResyncRequested: true });
      else await ctx.db.insert("directorySettings", { tenantId: b.tenantId, syncEnabled: true, includeGuests: true, syncCostCenter: true, allowEditing: true, fullResyncRequested: true, updatedAt: 0 });
    });
    await runSync(b);
    expect((await people(b)).find((p) => p.entraObjectId === oid(2))?.status).toBe("departed");
  });

  test("403 fails gracefully with the actionable permission message and leaves sign-in alone", async () => {
    const b = await boot();
    vi.stubGlobal("fetch", createFakeGraphFetch({ mode: "forbidden" }));
    await b.owner.mutation(api.directory.syncNow, {});
    const [run] = await runs(b);
    const result = await b.t.action(internal.directory.processPage, { runId: run._id, leaseId: run.leaseId! });
    expect(result.status).toBe("failed");
    const status = await b.owner.query(api.directory.status, {});
    expect(status.current).toMatchObject({ status: "failed", errorKind: "permission", error: expect.stringContaining(PERMISSION_MESSAGE), resumable: true });
    // Sign-in still works.
    await b.t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-owner", entraObjectId: OWNER_OID, entraTenantId: TENANT_B, displayName: "Nora Owner", groupIds: [], source: "graph",
    });
    const access = await b.owner.query(api.authz.getMyAccess, {});
    expect(access.status).toBe("allowed");
  });

  test("429 backs off with Retry-After and keeps the lease", async () => {
    const b = await boot();
    let throttled = true;
    scriptedGraph({
      [initialDeltaUrl()]: () => (throttled ? json({}, 429, { "Retry-After": "7" }) : json({ value: [user(oid(1))], "@odata.deltaLink": DELTA })),
    });
    const claimed = await b.t.mutation(internal.directory.startRun, { tenantId: b.tenantId, trigger: "manual" });
    if (!("runId" in claimed)) throw new Error("not claimed");
    expect((await b.t.action(internal.directory.processPage, claimed)).status).toBe("throttled");
    const [run] = await runs(b);
    expect(run).toMatchObject({ status: "running", errorKind: "throttled" });
    expect(run.retryAt! - run.updatedAt).toBe(7000);
    // While leased, a second start is refused (no concurrent runs).
    const again = await b.t.mutation(internal.directory.startRun, { tenantId: b.tenantId, trigger: "cron" });
    expect(again).toEqual({ skipped: "A directory sync is already running." });
    throttled = false;
    expect((await b.t.action(internal.directory.processPage, claimed)).status).toBe("finished");
  });

  test("a lease blocks concurrent runs; a stale lease holder cannot write", async () => {
    const b = await boot();
    scriptedGraph({ [initialDeltaUrl()]: json({ value: [user(oid(1))], "@odata.nextLink": P2 }), [P2]: json({ value: [user(oid(2))], "@odata.deltaLink": DELTA }) });
    const first = await b.t.mutation(internal.directory.startRun, { tenantId: b.tenantId, trigger: "manual" });
    expect("runId" in first).toBe(true);
    expect(await b.t.mutation(internal.directory.startRun, { tenantId: b.tenantId, trigger: "cron" })).toEqual({ skipped: "A directory sync is already running." });
    if (!("runId" in first)) return;
    await b.t.action(internal.directory.processPage, first);
    // Lease expires (the action died); a new claim resumes the same run with a new lease.
    await b.t.run(async (ctx) => ctx.db.patch(first.runId, { leaseUntil: Date.now() - 1 }));
    const resumed = await b.t.mutation(internal.directory.startRun, { tenantId: b.tenantId, trigger: "cron" });
    if (!("runId" in resumed)) throw new Error("not resumed");
    expect(resumed.runId).toBe(first.runId);
    expect((await b.t.action(internal.directory.processPage, first)).status).toBe("stopped");
    expect((await b.t.action(internal.directory.processPage, resumed)).status).toBe("finished");
    expect((await people(b)).length).toBe(2);
  });
});

describe("manager fallback (#71)", () => {
  const NO_MANAGER = `${G}/users/delta?$select=${initialDeltaUrl().split("$select=")[1]!.split(",").filter((f) => f !== "manager").join(",")}`;

  test("a full pass looks up managers the delta left out; Graph's 404 means none", async () => {
    const b = await boot();
    const lookups: string[] = [];
    scriptedGraph(
      { [initialDeltaUrl()]: json({ value: [user(oid(1)), user(oid(2)), user(oid(3), { "manager@delta": [{ id: oid(1) }] })], "@odata.deltaLink": DELTA }) },
      {},
      { [oid(2)]: oid(1) },
      lookups,
    );
    await runSync(b);
    expect(lookups.sort()).toEqual([oid(1), oid(2)]); // oid(3) came with its manager
    const rows = await people(b);
    const boss = rows.find((p) => p.entraObjectId === oid(1))!;
    expect(boss.managerEntraId).toBeUndefined();
    expect(rows.find((p) => p.entraObjectId === oid(2))).toMatchObject({ managerEntraId: oid(1), managerPersonId: boss._id });
    expect(rows.find((p) => p.entraObjectId === oid(3))?.managerPersonId).toBe(boss._id);
  });

  test("when Graph refuses $select=manager, later delta runs still fill managers", async () => {
    const b = await boot();
    const lookups: string[] = [];
    const managers: Record<string, string> = { [oid(2)]: oid(1) };
    scriptedGraph(
      {
        [initialDeltaUrl()]: json({ error: { code: "BadRequest", message: "manager not supported" } }, 400),
        [NO_MANAGER]: json({ value: [user(oid(1)), user(oid(2))], "@odata.deltaLink": DELTA }),
        [DELTA]: json({ value: [user(oid(2), { department: "Ops" })], "@odata.deltaLink": DELTA }),
      },
      {},
      managers,
      lookups,
    );
    await runSync(b);
    let [run] = await runs(b);
    expect(run).toMatchObject({ status: "done", managerDropped: true });
    expect((await people(b)).find((p) => p.entraObjectId === oid(2))?.managerEntraId).toBe(oid(1));

    managers[oid(2)] = oid(3);
    lookups.length = 0;
    await runSync(b);
    expect(lookups).toEqual([oid(2)]);
    const all = await runs(b);
    run = all.sort((l, r) => r._creationTime - l._creationTime)[0]!;
    expect(run).toMatchObject({ mode: "delta", managerDropped: true });
    expect((await people(b)).find((p) => p.entraObjectId === oid(2))).toMatchObject({ managerEntraId: oid(3), department: "Ops" });
  });

  test("a delta run with manager data makes no lookups, and a failed lookup never fails the sync", async () => {
    const b = await boot();
    const lookups: string[] = [];
    let batchFails = false;
    scriptedGraph(
      {
        [initialDeltaUrl()]: json({ value: [user(oid(1), { "manager@delta": [{ id: oid(2) }] })], "@odata.deltaLink": DELTA }),
        [DELTA]: json({ value: [user(oid(1), { jobTitle: "Lead" })], "@odata.deltaLink": DELTA }),
      },
      {},
      {},
      lookups,
    );
    await runSync(b);
    expect(lookups).toEqual([]);
    await runSync(b);
    expect(lookups).toEqual([]);
    expect((await people(b))[0]).toMatchObject({ managerEntraId: oid(2), jobTitle: "Lead" });

    // A full pass where the lookup itself is refused keeps going.
    batchFails = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const isManagerBatch = String(init?.body ?? "").includes("/manager");
        if (url.startsWith("https://login.microsoftonline.com/")) return json({ access_token: "t" });
        if (url === `${G}/$batch` && batchFails && isManagerBatch) return json({ error: { code: "Authorization_RequestDenied" } }, 403);
        if (url === `${G}/$batch`) return json({ responses: [] });
        if (url === initialDeltaUrl()) return json({ value: [user(oid(5))], "@odata.deltaLink": DELTA });
        return json({ error: { code: "NotFound" } }, 404);
      }),
    );
    await b.t.run(async (ctx) => {
      const settings = await ctx.db.query("directorySettings").withIndex("by_tenant", (q) => q.eq("tenantId", b.tenantId)).unique();
      if (settings) await ctx.db.patch(settings._id, { fullResyncRequested: true });
      else throw new Error("settings row expected");
    });
    const third = await runSync(b);
    expect(third.results).toEqual(["finished"]);
    expect((await people(b)).some((p) => p.entraObjectId === oid(5))).toBe(true);
  });
});

describe("directory toggles", () => {
  test("guest toggle hides guests without deleting them and restores them", async () => {
    const b = await boot();
    scriptedGraph({ [initialDeltaUrl()]: json({ value: [user(oid(1)), user(oid(2), { userType: "Guest" })], "@odata.deltaLink": DELTA }) });
    await runSync(b);
    const page = async () => (await b.owner.query(api.directory.listPeople, { paginationOpts: { numItems: 50, cursor: null } })).page;
    expect((await page()).length).toBe(2);
    await b.owner.mutation(api.directory.updateSettings, { includeGuests: false });
    await b.t.mutation(internal.directory.sweepSettings, { tenantId: b.tenantId, cursor: null });
    expect((await page()).map((p) => p.userType)).toEqual(["Member"]);
    expect((await people(b)).length).toBe(2);
    expect((await b.owner.query(api.directory.facets, {})).excludedGuests).toBe(1);
    await b.owner.mutation(api.directory.updateSettings, { includeGuests: true });
    await b.t.mutation(internal.directory.sweepSettings, { tenantId: b.tenantId, cursor: null });
    expect((await page()).length).toBe(2);
  });

  test("cost center off: not fetched, cleared, hidden; on again requests a full resync", async () => {
    const b = await boot();
    const calls = scriptedGraph({ [initialDeltaUrl()]: json({ value: [user(oid(1))], "@odata.deltaLink": DELTA }), [DELTA]: json({ value: [user(oid(1))], "@odata.deltaLink": DELTA }) }, { [oid(1)]: { costCenter: "CC-9" } });
    await runSync(b);
    expect((await people(b))[0].costCenter).toBe("CC-9");
    await b.owner.mutation(api.directory.updateSettings, { syncCostCenter: false });
    await b.t.mutation(internal.directory.sweepSettings, { tenantId: b.tenantId, cursor: null });
    expect((await people(b))[0].costCenter).toBeUndefined();
    const batches = calls.filter((u) => u.endsWith("$batch")).length;
    await runSync(b);
    expect(calls.filter((u) => u.endsWith("$batch")).length).toBe(batches);
    const listed = await b.owner.query(api.directory.listPeople, { paginationOpts: { numItems: 10, cursor: null }, costCenter: "CC-9" });
    expect(listed.page[0].costCenter).toBeNull();
    await expect(b.owner.mutation(api.directory.editPerson, { personId: listed.page[0].id, field: "costCenter", value: "X" })).rejects.toThrow(/turned off/);
    await b.owner.mutation(api.directory.updateSettings, { syncCostCenter: true });
    await runSync(b);
    const all = await runs(b);
    expect(all.sort((l, r) => r._creationTime - l._creationTime)[0].mode).toBe("full");
    expect((await people(b))[0].costCenter).toBe("CC-9");
  });

  test("sync toggle off skips the company; settings changes are audit-logged", async () => {
    const b = await boot();
    await b.owner.mutation(api.directory.updateSettings, { syncEnabled: false });
    expect(await b.t.mutation(internal.directory.startRun, { tenantId: b.tenantId, trigger: "cron" })).toEqual({ skipped: "Directory sync is turned off for this company." });
    expect((await b.t.query(internal.directory.listSyncTargets, {})).targets).not.toContain(b.tenantId);
    const audit = await b.t.run(async (ctx) => await ctx.db.query("auditEvents").collect());
    expect(audit.some((e) => e.action === "directory.settings_changed")).toBe(true);
  });
});

describe("editing and overrides", () => {
  async function seeded() {
    const b = await boot();
    let department = "Finance";
    scriptedGraph({
      [initialDeltaUrl()]: () => json({ value: [user(oid(1), { department, jobTitle: "Analyst", "manager@delta": [{ id: oid(2) }] }), user(oid(2))], "@odata.deltaLink": DELTA }),
      [DELTA]: () => json({ value: [user(oid(1), { department, jobTitle: "Senior Analyst" })], "@odata.deltaLink": DELTA }),
    });
    await runSync(b);
    const person = (await people(b)).find((p) => p.entraObjectId === oid(1))!;
    return { ...b, person, setDepartment: (next: string) => (department = next) };
  }

  test("an edit survives later syncs, the directory value updates beside it, and reset restores it", async () => {
    const b = await seeded();
    await b.owner.mutation(api.directory.editPerson, { personId: b.person._id, field: "department", value: "Day Programs" });
    b.setDepartment("Human Resources");
    await runSync(b);
    let detail = await b.owner.query(api.directory.getPerson, { personId: b.person._id });
    expect(detail.person.department).toBe("Day Programs");
    expect(detail.person.jobTitle).toBe("Senior Analyst"); // un-edited field still follows the directory
    expect(detail.overrides.department).toMatchObject({ value: "Day Programs", directoryValue: "Human Resources", editedBy: "Nora Owner" });
    await b.owner.mutation(api.directory.resetField, { personId: b.person._id, field: "department" });
    detail = await b.owner.query(api.directory.getPerson, { personId: b.person._id });
    expect(detail.person.department).toBe("Human Resources");
    expect(detail.overrides.department).toBeUndefined();
    const audit = await b.t.run(async (ctx) => await ctx.db.query("auditEvents").collect());
    expect(audit.filter((e) => e.action.startsWith("directory.person_")).map((e) => e.action)).toEqual(["directory.person_edited", "directory.person_field_reset"]);
  });

  test("manager edit picks a person in the company", async () => {
    const b = await seeded();
    const other = (await people(b)).find((p) => p.entraObjectId === oid(2))!;
    await b.owner.mutation(api.directory.editPerson, { personId: other._id, field: "managerEntraId", value: b.person._id });
    const detail = await b.owner.query(api.directory.getPerson, { personId: other._id });
    expect(detail.person.manager?.displayName).toBe(b.person.displayName);
    await expect(b.owner.mutation(api.directory.editPerson, { personId: other._id, field: "managerEntraId", value: other._id })).rejects.toThrow(/themselves/);
  });

  test("edit toggle off makes records read-only", async () => {
    const b = await seeded();
    await b.owner.mutation(api.directory.updateSettings, { allowEditing: false });
    await expect(b.owner.mutation(api.directory.editPerson, { personId: b.person._id, field: "jobTitle", value: "X" })).rejects.toThrow(/turned off/);
    expect((await b.owner.query(api.directory.getPerson, { personId: b.person._id })).canEdit).toBe(false);
  });

  test("permissions: viewers read but cannot edit, export, or change settings", async () => {
    const b = await seeded();
    await b.t.run(async (ctx) => {
      const role = await ctx.db.query("roles").withIndex("by_key", (q) => q.eq("key", "viewer")).unique();
      const userId = await ctx.db.insert("users", { tenantId: b.tenantId, betterAuthUserId: "ba-viewer", entraObjectId: VIEWER_OID, displayName: "Vi", lifecycle: "active", accountEnabled: true, isArchived: false, lastMembershipSyncAt: 1, createdAt: 0, updatedAt: 0 });
      await ctx.db.insert("userRoleGrants", { userId, roleId: role!._id, tenantId: b.tenantId, source: "direct", locationScope: "all", grantedAt: 0 } as never);
    });
    const viewer = b.t.withIdentity({ subject: "ba-viewer" });
    const list = await viewer.query(api.directory.listPeople, { paginationOpts: { numItems: 10, cursor: null } });
    expect(list.page.length).toBe(2);
    expect((await viewer.query(api.directory.getPerson, { personId: b.person._id })).canEdit).toBe(false);
    await expect(viewer.mutation(api.directory.editPerson, { personId: b.person._id, field: "jobTitle", value: "X" })).rejects.toThrow(/people.write/);
    await expect(viewer.query(api.directory.exportPeople, {})).rejects.toThrow(/admin.access/);
    await expect(viewer.mutation(api.directory.updateSettings, { allowEditing: false })).rejects.toThrow(/admin.access/);
    await expect(viewer.mutation(api.directory.syncNow, {})).rejects.toThrow(/admin.access/);
    expect((await b.owner.query(api.directory.exportPeople, {})).rows.length).toBe(2);
  });

  test("tenant isolation: another company cannot see, edit, or reset", async () => {
    const b = await seeded();
    expect((await b.contoso.query(api.directory.listPeople, { paginationOpts: { numItems: 10, cursor: null } })).page).toEqual([]);
    await expect(b.contoso.query(api.directory.getPerson, { personId: b.person._id })).rejects.toThrow(/not found/);
    await expect(b.contoso.mutation(api.directory.editPerson, { personId: b.person._id, field: "jobTitle", value: "X" })).rejects.toThrow(/not found/);
    await expect(b.contoso.mutation(api.directory.resetField, { personId: b.person._id, field: "jobTitle" })).rejects.toThrow(/not found/);
    const other = (await people(b)).find((p) => p.entraObjectId === oid(2))!;
    await expect(b.contoso.mutation(api.directory.editPerson, { personId: other._id, field: "managerEntraId", value: b.person._id })).rejects.toThrow(/not found/);
  });
});

describe("people list", () => {
  test("paginates past 50, filters, and searches the fake directory", async () => {
    const b = await boot();
    vi.stubGlobal("fetch", createFakeGraphFetch({}));
    const sync = await runSync(b);
    expect(sync.results.at(-1)).toBe("finished");
    const expected = fakeDirectory().length;
    let cursor: string | null = null;
    let seen = 0;
    for (let i = 0; i < 20; i += 1) {
      const result: { page: unknown[]; isDone: boolean; continueCursor: string } = await b.owner.query(api.directory.listPeople, { paginationOpts: { numItems: 100, cursor }, showHidden: true });
      seen += result.page.length;
      if (result.isDone) break;
      cursor = result.continueCursor;
    }
    expect(seen).toBe(expected);
    const finance = await b.owner.query(api.directory.listPeople, { paginationOpts: { numItems: 100, cursor: null }, department: "Finance", status: "active" });
    expect(finance.page.length).toBeGreaterThan(10);
    expect(finance.page.every((p) => p.department === "Finance" && p.status === "active")).toBe(true);
    expect(finance.page.some((p) => p.manager?.displayName)).toBe(true);
    const guests = await b.owner.query(api.directory.listPeople, { paginationOpts: { numItems: 100, cursor: null }, userType: "Guest", showHidden: true });
    expect(guests.page.length).toBe(fakeDirectory().filter((p) => p.userType === "Guest").length);
    const cc = await b.owner.query(api.directory.listPeople, { paginationOpts: { numItems: 100, cursor: null }, costCenter: "CC-1200" });
    expect(cc.page.every((p) => p.costCenter === "CC-1200")).toBe(true);
    const facets = await b.owner.query(api.directory.facets, {});
    expect(facets.departments.length).toBe(8);
  });

  test("a person who signs in later is linked to their directory record", async () => {
    const b = await boot();
    const LATE = "59595959-5959-4595-8595-595959595959";
    scriptedGraph({ [initialDeltaUrl()]: json({ value: [user(LATE, { department: "IT", jobTitle: "Tech" })], "@odata.deltaLink": DELTA }) });
    await runSync(b);
    await b.t.mutation(internal.authz.applyDirectorySync, { betterAuthUserId: "ba-late", entraObjectId: LATE, entraTenantId: TENANT_B, displayName: "Late", groupIds: [], source: "graph" });
    const person = (await people(b)).find((p) => p.entraObjectId === LATE)!;
    expect(person.userId).toBeDefined();
    const linked = await b.t.run(async (ctx) => ctx.db.get(person.userId!));
    expect(linked).toMatchObject({ department: "IT", jobTitle: "Tech", displayName: "Late" });
  });

  test("search matches mail and UPN case-insensitively, and pages", async () => {
    const b = await boot();
    vi.stubGlobal("fetch", createFakeGraphFetch({}));
    await runSync(b);
    const q = (search: string, cursor: string | null = null, numItems = 100) =>
      b.owner.query(api.directory.listPeople, { paginationOpts: { numItems, cursor }, search });
    const all = fakeDirectory();
    const target = all[5];
    const byMail = await q(String(target.mail).toUpperCase());
    expect(byMail.page.map((p) => p.id).length).toBeGreaterThan(0);
    expect(byMail.page.some((p) => p.mail === target.mail)).toBe(true);
    const byUpnPrefix = await q(String(target.userPrincipalName).split("@")[0]);
    expect(byUpnPrefix.page.some((p) => p.userPrincipalName === target.userPrincipalName)).toBe(true);
    // Name search still works and pages past the first batch.
    let cursor: string | null = null;
    let seen = 0;
    for (let i = 0; i < 20; i += 1) {
      const result = await q("contoso", cursor, 40);
      seen += result.page.length;
      if (result.isDone) break;
      cursor = result.continueCursor;
    }
    expect(seen).toBeGreaterThan(40);
    const picker = await b.owner.query(api.directory.searchPeople, { search: String(target.mail) });
    expect(picker.length).toBeGreaterThan(0);
  });

  test("unlicensed people are hidden by default, shown by search or showHidden, and counted", async () => {
    const b = await boot();
    scriptedGraph({
      [initialDeltaUrl()]: json({
        value: [
          user(oid(1), { displayName: "Licensed Lee", assignedLicenses: [{ skuId: "x" }] }),
          user(oid(2), { displayName: "Shared Mailbox", mail: "frontdesk@nw.example", assignedLicenses: [] }),
          user(oid(3), { displayName: "Unknown Una" }),
        ],
        "@odata.deltaLink": DELTA,
      }),
    });
    await runSync(b);
    const list = async (extra: Record<string, unknown> = {}) =>
      (await b.owner.query(api.directory.listPeople, { paginationOpts: { numItems: 50, cursor: null }, ...extra })).page;
    // Unknown license state is treated as licensed.
    expect((await list()).map((p) => p.displayName).sort()).toEqual(["Licensed Lee", "Unknown Una"]);
    const hidden = await list({ showHidden: true });
    expect(hidden.length).toBe(3);
    expect(hidden.find((p) => p.displayName === "Shared Mailbox")?.unlicensed).toBe(true);
    expect((await list({ search: "FRONTDESK" })).map((p) => p.displayName)).toEqual(["Shared Mailbox"]);
    const facets = await b.owner.query(api.directory.facets, {});
    expect(facets.unlicensedHidden).toBe(1);
    expect((await b.owner.query(api.directory.status, {})).counts.unlicensedHidden).toBe(1);
    // Export follows the same visibility.
    expect((await b.owner.query(api.directory.exportPeople, {})).rows.length).toBe(2);
    expect((await b.owner.query(api.directory.exportPeople, { showHidden: true })).rows.length).toBe(3);
    // Setting off shows everyone and is audit-logged.
    await b.owner.mutation(api.directory.updateSettings, { hideUnlicensed: false });
    expect((await list()).length).toBe(3);
    expect((await b.owner.query(api.directory.facets, {})).unlicensedHidden).toBe(0);
    const audits = await b.t.run(async (ctx) => await ctx.db.query("auditEvents").collect());
    expect(audits.some((a) => a.action === "directory.settings_changed" && String(a.afterJson).includes('"hideUnlicensed":false'))).toBe(true);
  });

  test("a delta page without assignedLicenses keeps the stored license state", async () => {
    const b = await boot();
    scriptedGraph({
      [initialDeltaUrl()]: json({ value: [user(oid(1), { assignedLicenses: [] })], "@odata.deltaLink": DELTA }),
      [DELTA]: json({ value: [user(oid(1), { jobTitle: "New" })], "@odata.deltaLink": DELTA }),
    });
    await runSync(b);
    await runSync(b);
    const [person] = await people(b);
    expect(person.jobTitle).toBe("New");
    expect(person.hasLicense).toBe(false);
  });

  test("companies synced before licenses get one forced full resync and a searchText backfill", async () => {
    const b = await boot();
    scriptedGraph({ [initialDeltaUrl()]: json({ value: [user(oid(1), { mail: "old@nw.example" })], "@odata.deltaLink": DELTA }), [DELTA]: json({ value: [], "@odata.deltaLink": DELTA }) });
    await runSync(b);
    // Simulate data from before this change.
    await b.t.run(async (ctx) => {
      for (const row of await ctx.db.query("directoryPeople").collect()) await ctx.db.patch(row._id, { searchText: undefined, hasLicense: undefined });
      for (const row of await ctx.db.query("directorySettings").collect()) await ctx.db.patch(row._id, { dataVersion: undefined });
    });
    const claimed = await b.t.mutation(internal.directory.startRun, { tenantId: b.tenantId, trigger: "manual" });
    expect("runId" in claimed).toBe(true);
    const run = (await runs(b)).at(-1)!;
    expect(run.mode).toBe("full");
    // The sweep waits while the run is live, so it can't conflict with it.
    await b.t.mutation(internal.directory.sweepSettings, { tenantId: b.tenantId, cursor: null });
    expect((await people(b)).find((p) => p.mail === "old@nw.example")?.searchText).toBeUndefined();
    if ("runId" in claimed) await drive(b, claimed);
    await b.t.mutation(internal.directory.sweepSettings, { tenantId: b.tenantId, cursor: null });
    expect((await people(b)).find((p) => p.mail === "old@nw.example")?.searchText).toContain("old@nw.example");
    const next = await b.t.mutation(internal.directory.startRun, { tenantId: b.tenantId, trigger: "manual" });
    expect("runId" in next).toBe(true);
    expect((await runs(b)).at(-1)!.mode).toBe("delta");
  });
});
