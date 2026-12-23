import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies, IDS, makeAsset } from "../test/kit";
import { api, internal } from "./_generated/api";
import { WINDOW_MS } from "./lib/saasGraph";

const APP = "12345678-1111-4111-8888-111111111111";
const SP = "12345678-1111-4111-8888-222222222222";
const SECOND = "12345678-1111-4111-8888-333333333333";
const NOW = Date.UTC(2026, 11, 20);
const page = { paginationOpts: { numItems: 10, cursor: null } };
const signIn = (userId: string, time: number, errorCode = 0) => ({
  userId,
  appId: APP,
  status: { errorCode },
  createdDateTime: new Date(time).toISOString(),
});

function graph(failure?: "forbidden" | "redirect" | "malformed" | "empty") {
  const fetch = vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input);
    expect(init.redirect).toBe("manual");
    if (url.hostname === "login.microsoftonline.com") return Response.json({ access_token: "x".repeat(500) });
    expect(url.hostname).toBe("graph.microsoft.com");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer " + "x".repeat(500));
    if (failure === "empty") return Response.json({ value: [] });
    if (url.pathname.endsWith("/servicePrincipals"))
      return Response.json({
        value: [
          { id: SP, appId: APP, displayName: "Editor", publisherName: "Example", servicePrincipalType: "Application" },
          { id: APP, appId: SECOND, displayName: "Idle", servicePrincipalType: "Application" },
          { id: SECOND, appId: SP, displayName: "Worker", servicePrincipalType: "ManagedIdentity" },
        ],
      });
    if (url.pathname.endsWith("/oauth2PermissionGrants"))
      return Response.json({
        value: [
          { clientId: SP, consentType: "AllPrincipals", scope: "User.Read Sites.Read.All" },
          { clientId: SP, consentType: "Principal", scope: "User.Read" },
        ],
      });
    if (failure === "forbidden") return new Response("private details", { status: 403 });
    if (failure === "malformed") return Response.json({ value: [{}] });
    if (url.searchParams.has("$skiptoken"))
      return Response.json({
        value: [signIn(IDS.TECH_OID, NOW - 500), signIn(IDS.ADMIN_OID, NOW - 50)],
      });
    const filter = url.searchParams.get("$filter")!.split(" ");
    expect(Date.parse(filter[6]!) - Date.parse(filter[2]!)).toBe(WINDOW_MS);
    return Response.json({
      value: [
        signIn(IDS.TECH_OID.toUpperCase(), NOW - 100),
        signIn(IDS.VIEWER_OID, NOW, 50126),
        signIn(IDS.VIEWER_OID, NOW - WINDOW_MS - 1),
      ],
      "@odata.nextLink":
        failure === "redirect"
          ? "https://example.org/steal"
          : "https://graph.microsoft.com/v1.0/auditLogs/signIns?$skiptoken=2",
    });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

async function boot() {
  const b = await bootTwoCompanies(["licenses"]);
  const tenantId = (await b.admin.query(api.authz.getMyAccess, {})).company!.id;
  async function sync() {
    await b.admin.mutation(api.saas.setSync, { enabled: true });
    await b.t.finishAllScheduledFunctions(vi.runAllTimers);
  }
  return { ...b, tenantId, sync };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("MICROSOFT_CLIENT_ID", IDS.CLIENT_B);
  vi.stubEnv("MICROSOFT_CLIENT_SECRET", "test-only-value");
  graph();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("Entra SaaS discovery", () => {
  test("joins client IDs to app IDs, deduplicates users and retains decisions across a daily sync", async () => {
    const { admin, tech, viewer, other, t, sync } = await boot();
    expect((await admin.query(api.saas.status, {})).enabled).toBe(false);
    await sync();
    expect(await admin.query(api.saas.status, {})).toMatchObject({
      canLink: true,
      count: 2,
      error: null,
      running: false,
      asOf: expect.any(Number),
    });
    const apps = (await tech.query(api.saas.list, page)).page;
    expect(apps).toHaveLength(2);
    expect((await tech.query(api.saas.status, {})).canLink).toBe(false);
    expect(apps[0]!.canEdit).toBe(false);
    expect(apps[0]).toMatchObject({
      name: "Editor",
      users: 2,
      lastUsed: NOW - 50,
      tenantConsent: true,
      scopes: ["Sites.Read.All", "User.Read"],
      grants: 2,
    });
    expect(apps[1]).toMatchObject({ users: 0, grants: 0 });
    expect(JSON.stringify(apps)).not.toContain(IDS.TECH_OID);
    expect((await other.query(api.saas.list, page)).page).toEqual([]);
    await expect(viewer.query(api.saas.list, page)).rejects.toThrow();
    const review = { id: apps[0]!.id, decision: "unapproved" as const };
    await expect(other.mutation(api.saas.review, review)).rejects.toThrow();
    await expect(tech.mutation(api.saas.review, review)).rejects.toThrow();
    await expect(tech.mutation(api.saas.setSync, { enabled: true })).rejects.toThrow();
    await admin.mutation(api.saas.review, review);
    await t.mutation(internal.saas.daily, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const fresh = (await admin.query(api.saas.list, page)).page[0]!;
    expect(fresh.unapproved).toBe(true);
    expect(fresh.canEdit).toBe(true);
    expect(fresh.id).not.toBe(review.id);
    await expect(admin.mutation(api.saas.review, review)).rejects.toThrow();
    await admin.mutation(api.saas.review, { id: fresh.id, decision: "clear" });
    expect((await admin.query(api.saas.list, page)).page[0]!.unapproved).toBe(false);
    expect(await t.run((ctx) => ctx.db.get(review.id))).toBeNull();
  });

  test("flags only old, identifiable seats with no successful sign-in and never releases them", async () => {
    const { t, admin, tech, userId, sync, tenantId } = await boot();
    await sync();
    const { licenseId } = await admin.mutation(api.licenses.create, { name: "Editor", kind: "saas", autoRenews: false });
    const app = (await admin.query(api.saas.list, page)).page[0]!;
    await admin.mutation(api.saas.review, { id: app.id, decision: licenseId });
    const device = await makeAsset(admin, "DEVICE-1");
    const active = await userId("ba-tech");
    const idle = await userId("ba-viewer");
    await t.run(async (ctx) => {
      const base = { licenseId, tenantId, assignedAt: NOW - WINDOW_MS };
      await ctx.db.insert("licenseSeats", { ...base, holderName: "Device", assetId: device });
      await ctx.db.insert("licenseSeats", { ...base, holderName: "Tim", userId: active });
      await ctx.db.insert("licenseSeats", { ...base, holderName: "Vera", userId: idle });
      const personId = await ctx.db.insert("directoryPeople", {
        tenantId,
        entraObjectId: IDS.OTHER_OID,
        displayName: "Directory",
        accountEnabled: true,
        userType: "Member",
        status: "active",
        excluded: false,
        lastSyncedAt: NOW,
        directoryValues: {},
        overrides: {},
        createdAt: NOW,
        updatedAt: NOW,
      });
      await ctx.db.insert("licenseSeats", { ...base, holderName: "Directory", personId, assignedAt: NOW - 1 });
    });
    await expect(tech.query(api.saas.usage, { licenseId })).rejects.toThrow();
    const usage = await admin.query(api.saas.usage, { licenseId });
    expect(usage?.seats.map((s) => [s.holder, s.status, s.lastUsed])).toEqual([
      ["Device", "unknown", null],
      ["Tim", "active", NOW - 100],
      ["Vera", "unused", null],
      ["Directory", "recent", null],
    ]);
    graph("forbidden");
    await sync();
    expect((await admin.query(api.saas.status, {})).error).toContain("AuditLog.Read.All");
    expect((await admin.query(api.saas.list, page)).page[0]?.licenseId).toBe(licenseId);
    expect((await admin.query(api.saas.usage, { licenseId }))?.seats).toEqual([]);
    expect((await admin.query(api.licenses.get, { licenseId })).seats).toHaveLength(4);
    await admin.mutation(api.saas.setSync, { enabled: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await admin.query(api.saas.list, page)).page).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("saasActivity").first())).toBeNull();
  });

  test("rejects unsafe pagination, malformed responses, overlapping syncs and late writes", async () => {
    const { admin, sync, t } = await boot();
    const calls = graph("redirect");
    await sync();
    expect((await admin.query(api.saas.status, {})).error).toContain("invalid page");
    expect(calls).toHaveBeenCalledTimes(4);
    graph("malformed");
    await sync();
    expect((await admin.query(api.saas.status, {})).error).toContain("incomplete");
    graph();
    await admin.mutation(api.saas.setSync, { enabled: true });
    await expect(admin.mutation(api.saas.setSync, { enabled: true })).rejects.toThrow(/already running/);
    await admin.mutation(api.saas.setSync, { enabled: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await admin.query(api.saas.status, {})).enabled).toBe(false);
  });
});

test("company-wide discovery excludes location-scoped readers and rejects archived and foreign licenses", async () => {
  const { admin, tech, userId, t, tenantId, sync } = await boot();
  await sync();
  const location = await admin.mutation(api.locations.create, { name: "Office", kind: "office" });
  await admin.mutation(api.companyUsers.setLocationScope, {
    userId: await userId("ba-tech"),
    locationIds: [location.locationId],
  });
  await expect(tech.query(api.saas.list, page)).rejects.toThrow(/all locations/);
  const id = (await admin.query(api.saas.list, page)).page[0]!.id;
  const { licenseId } = await admin.mutation(api.licenses.create, { name: "Archive", kind: "saas", autoRenews: false });
  await admin.mutation(api.licenses.setArchived, { licenseId, archived: true });
  await expect(admin.mutation(api.saas.review, { id, decision: licenseId })).rejects.toThrow(/active license/);
  const foreign = await userId("ba-other");
  await t.run(async (ctx) => {
    const company = (await ctx.db.get(foreign))!.tenantId;
    expect(company).not.toBe(tenantId);
    await ctx.db.patch(licenseId, { tenantId: company, isArchived: false });
  });
  await expect(admin.mutation(api.saas.review, { id, decision: licenseId })).rejects.toThrow(/active license/);
  await t.run(async (ctx) => {
    await ctx.db.patch(tenantId, { ssoAddonEnabled: false });
  });
  expect((await admin.query(api.saas.list, page)).page).toEqual([]);
  await expect(admin.mutation(api.saas.setSync, { enabled: true })).rejects.toThrow(/Entra SSO/);
});

test("uses all linked apps, stops flagging after 48 hours and suppresses missing-app estimates", async () => {
  const { admin, t, sync } = await boot();
  await sync();
  const { licenseId } = await admin.mutation(api.licenses.create, { name: "Suite", kind: "saas", autoRenews: false });
  const apps = (await admin.query(api.saas.list, page)).page;
  for (const app of apps) await admin.mutation(api.saas.review, { id: app.id, decision: licenseId });
  const tenantId = (await admin.query(api.authz.getMyAccess, {})).company!.id;
  await t.run(async (ctx) => {
    const personId = await ctx.db.insert("directoryPeople", {
      tenantId,
      entraObjectId: IDS.TECH_OID,
      displayName: "Tim",
      accountEnabled: true,
      userType: "Member",
      status: "active",
      excluded: false,
      lastSyncedAt: NOW,
      directoryValues: {},
      overrides: {},
      createdAt: NOW,
      updatedAt: NOW,
    });
    await ctx.db.insert("licenseSeats", { tenantId, licenseId, personId, holderName: "Tim", assignedAt: NOW - WINDOW_MS });
  });
  expect(await admin.query(api.saas.usage, { licenseId })).toMatchObject({
    apps: ["Editor", "Idle"],
    seats: [{ status: "active" }],
  });
  vi.setSystemTime(NOW + 49 * 3_600_000);
  expect((await admin.query(api.saas.usage, { licenseId }))?.warning).toContain("Sync again");
  graph("empty");
  await sync();
  expect((await admin.query(api.saas.usage, { licenseId }))?.warning).toContain("missing");
});
