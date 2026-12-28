/// <reference types="vite/client" />
import type { RawSaasSavingsAnalysis } from "@itam/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies, IDS, makeAsset } from "../test/kit";
import { api, internal } from "./_generated/api";
import { WINDOW_MS } from "./lib/saasGraph";

const ZOOM_APP = "12345678-1111-4111-8888-111111111111";
const ZOOM_SP = "12345678-1111-4111-8888-222222222222";
const WEBEX_APP = "12345678-1111-4111-8888-333333333333";
const WEBEX_SP = "12345678-1111-4111-8888-444444444444";
const MIRO_APP = "12345678-1111-4111-8888-555555555555";
const MIRO_SP = "12345678-1111-4111-8888-666666666666";

const NOW = Date.UTC(2026, 11, 28, 12, 0, 0);
const ANTHROPIC_KEY = "sk-ant-saas-savings-00001234";
const OPENAI_KEY = "sk-openai-saas-savings-05678";
const GEMINI_KEY = "test-gemini-saas-savings-9876";
const MANAGER_GROUP = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const MANAGER_OID = "99999999-9999-4999-8999-999999999999";

function stubGraphFetch() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === "login.microsoftonline.com") return Response.json({ access_token: "t".repeat(500) });
    if (url.hostname !== "graph.microsoft.com") throw new Error(`Unexpected fetch ${url.href}`);
    if (url.pathname.endsWith("/servicePrincipals")) {
      return Response.json({
        value: [
          { id: ZOOM_SP, appId: ZOOM_APP, displayName: "Zoom Workplace", publisherName: "Zoom", servicePrincipalType: "Application" },
          { id: WEBEX_SP, appId: WEBEX_APP, displayName: "Webex", publisherName: "Cisco", servicePrincipalType: "Application" },
          { id: MIRO_SP, appId: MIRO_APP, displayName: "Miro", publisherName: "Miro", servicePrincipalType: "Application" },
        ],
      });
    }
    if (url.pathname.endsWith("/oauth2PermissionGrants")) {
      return Response.json({
        value: [
          { clientId: ZOOM_SP, consentType: "AllPrincipals", scope: "User.Read" },
          { clientId: MIRO_SP, consentType: "Principal", scope: "User.Read" },
        ],
      });
    }
    return Response.json({
      value: [
        { userId: IDS.ADMIN_OID, appId: ZOOM_APP, status: { errorCode: 0 }, createdDateTime: new Date(NOW - 3_600_000).toISOString() },
        { userId: IDS.TECH_OID, appId: ZOOM_APP, status: { errorCode: 0 }, createdDateTime: new Date(NOW - 7_200_000).toISOString() },
        { userId: IDS.ADMIN_OID, appId: WEBEX_APP, status: { errorCode: 0 }, createdDateTime: new Date(NOW - 7_200_000).toISOString() },
        { userId: IDS.TECH_OID, appId: MIRO_APP, status: { errorCode: 0 }, createdDateTime: new Date(NOW - 10_000).toISOString() },
      ],
    });
  });
}

async function seedOverlappingSaas() {
  const env = await bootTwoCompanies(["licenses"]);
  const { t, admin, userId } = env;
  const tenantId = (await admin.query(api.authz.getMyAccess, {})).company!.id;

  // Add a Manager role user to test location-scoped managers too.
  await admin.mutation(api.authz.upsertGroupMapping, { entraGroupObjectId: MANAGER_GROUP, roleKey: "manager" });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-manager",
    entraObjectId: MANAGER_OID,
    entraTenantId: IDS.TENANT_A,
    displayName: "Mina Manager",
    email: "mina@contoso.example",
    groupIds: [MANAGER_GROUP],
    source: "graph",
  });
  const manager = t.withIdentity({ subject: "ba-manager" });

  // Sync Entra SaaS discovery (#150).
  vi.stubEnv("MICROSOFT_CLIENT_ID", IDS.CLIENT_B);
  vi.stubEnv("MICROSOFT_CLIENT_SECRET", "test-only-secret");
  const graphSpy = stubGraphFetch();
  await admin.mutation(api.saas.setSync, { enabled: true });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  graphSpy.mockRestore();

  const apps = (await admin.query(api.saas.list, { paginationOpts: { numItems: 20, cursor: null } })).page;
  const zoomApp = apps.find((a) => a.appId === ZOOM_APP)!;
  const webexApp = apps.find((a) => a.appId === WEBEX_APP)!;

  const { licenseId: zoomId } = await admin.mutation(api.licenses.create, {
    name: "Zoom Workplace",
    vendor: "Zoom",
    kind: "saas",
    seats: 10,
    costMinor: 20_000, // $200.00 / month
    currency: "USD",
    billing: "monthly",
    renewalDay: "2027-01-15",
    autoRenews: true,
  });
  const { licenseId: webexId } = await admin.mutation(api.licenses.create, {
    name: "Webex Suite",
    vendor: "Cisco",
    kind: "saas",
    seats: 10,
    costMinor: 240_000, // €2,400.00 / year
    currency: "EUR",
    billing: "yearly",
    renewalDay: "2027-01-20",
    autoRenews: true,
  });
  const { licenseId: unlinkedId } = await admin.mutation(api.licenses.create, {
    name: "Figma Organization",
    vendor: "Figma",
    kind: "saas",
    seats: 5,
    costMinor: 150_000,
    currency: "USD",
    billing: "yearly",
    renewalDay: "2027-06-01",
    autoRenews: false,
  });

  await admin.mutation(api.saas.review, { id: zoomApp.id, decision: zoomId });
  await admin.mutation(api.saas.review, { id: webexApp.id, decision: webexId });

  const adminUid = await userId("ba-admin");
  const techUid = await userId("ba-tech");
  const viewerUid = await userId("ba-viewer");
  const deviceId = await makeAsset(admin, "LAPTOP-9");

  await t.run(async (ctx) => {
    const oldAssigned = NOW - WINDOW_MS - 86_400_000;
    // Zoom: Ada (active), Tim (active), Vera (unused — held >30d, no sign-in).
    await ctx.db.insert("licenseSeats", { tenantId, licenseId: zoomId, userId: adminUid, holderName: "Ada Admin", assignedAt: oldAssigned });
    await ctx.db.insert("licenseSeats", { tenantId, licenseId: zoomId, userId: techUid, holderName: "Tim Tech", assignedAt: oldAssigned });
    await ctx.db.insert("licenseSeats", { tenantId, licenseId: zoomId, userId: viewerUid, holderName: "Vera Viewer", assignedAt: oldAssigned });
    // Webex: Ada (active, shared with Zoom), Tim (unused — held >30d, no Webex sign-in, shared with Zoom), Device (unknown).
    await ctx.db.insert("licenseSeats", { tenantId, licenseId: webexId, userId: adminUid, holderName: "Ada Admin", assignedAt: oldAssigned });
    await ctx.db.insert("licenseSeats", { tenantId, licenseId: webexId, userId: techUid, holderName: "Tim Tech", assignedAt: oldAssigned });
    await ctx.db.insert("licenseSeats", { tenantId, licenseId: webexId, assetId: deviceId, holderName: "LAPTOP-9", assignedAt: oldAssigned });
    // Unlinked Figma: Ada (no linked Entra app => activity missing, never inactive).
    await ctx.db.insert("licenseSeats", { tenantId, licenseId: unlinkedId, userId: adminUid, holderName: "Ada Admin", assignedAt: oldAssigned });
    await ctx.db.patch(zoomId, { seatsUsed: 3, seatCountVerified: true });
    await ctx.db.patch(webexId, { seatsUsed: 3, seatCountVerified: true });
    await ctx.db.patch(unlinkedId, { seatsUsed: 1, seatCountVerified: true });
  });

  return { ...env, manager, tenantId, zoomId, webexId, unlinkedId };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("AI SaaS overlap and potential savings review (#215)", () => {
  test("uses a separate opt-in setting independent of invoice reading, contract reading, and GUS", async () => {
    const { admin } = await bootTwoCompanies(["licenses", "contracts"]);
    await admin.mutation(api.ai.save, {
      invoiceReading: true,
      contractReading: true,
      askNidus: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });
    expect(await admin.query(api.ai.settings, {})).toMatchObject({
      invoiceReading: true,
      contractReading: true,
      askNidus: true,
      saasSavings: false,
    });
    expect(await admin.query(api.saasSavings.status, {})).toMatchObject({
      canView: true,
      canRun: false,
      aiConfigured: false,
      disabledReason: expect.stringContaining("SaaS overlap and savings review is off"),
    });
    await expect(admin.mutation(api.saasSavings.start, {})).rejects.toThrow(/SaaS overlap and savings review is off/);

    // Enabling saasSavings without a key fails.
    await admin.mutation(api.ai.removeKey, {});
    await expect(
      admin.mutation(api.ai.save, {
        invoiceReading: false,
        saasSavings: true,
        provider: "openai",
        model: null,
      }),
    ).rejects.toThrow(/API key/);

    // Enabling saasSavings with a key turns only saasSavings on; removeKey turns it back off.
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      saasSavings: true,
      provider: "openai",
      model: null,
      apiKey: OPENAI_KEY,
    });
    expect(await admin.query(api.ai.settings, {})).toMatchObject({
      invoiceReading: false,
      contractReading: false,
      askNidus: false,
      saasSavings: true,
      enabled: true,
    });
    expect(await admin.query(api.saasSavings.status, {})).toMatchObject({
      canView: true,
      canRun: true,
      aiConfigured: true,
    });

    await admin.mutation(api.ai.removeKey, {});
    expect(await admin.query(api.ai.settings, {})).toMatchObject({ saasSavings: false, enabled: false });
  });

  test("enforces company, module, role, and location restrictions before sharing any data with AI", async () => {
    const { t, admin, manager, tech, viewer, other, userId } = await seedOverlappingSaas();
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      saasSavings: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });

    // Viewer lacks discovery.approve and assets.write.
    expect(await viewer.query(api.saasSavings.status, {})).toMatchObject({ canView: false, canRun: false });
    await expect(viewer.mutation(api.saasSavings.start, {})).rejects.toThrow(/assets.write|discovery approval/);

    // Tech has assets.write + discovery.read, but lacks discovery.approve (must not access seat sign-in data!).
    expect(await tech.query(api.saasSavings.status, {})).toMatchObject({
      canView: false,
      canRun: false,
      disabledReason: expect.stringContaining("discovery approval"),
    });
    await expect(tech.mutation(api.saasSavings.start, {})).rejects.toThrow(/discovery approval/);

    // Location-scoped manager is blocked before calling AI.
    const { locationId } = await admin.mutation(api.locations.create, { name: "HQ", kind: "office" });
    const managerId = await userId("ba-manager");
    await admin.mutation(api.companyUsers.setLocationScope, { userId: managerId, locationIds: [locationId] });
    expect(await manager.query(api.saasSavings.status, {})).toMatchObject({
      canView: false,
      canRun: false,
      disabledReason: expect.stringContaining("all locations"),
    });
    await expect(manager.mutation(api.saasSavings.start, {})).rejects.toThrow(/all locations/);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Unscope manager, start a run, then scope manager BEFORE the background action runs:
    // loadForRun must re-verify and refuse without calling fetch!
    await admin.mutation(api.companyUsers.setLocationScope, { userId: managerId, locationIds: [] });
    const { runId } = await manager.mutation(api.saasSavings.start, {});
    await admin.mutation(api.companyUsers.setLocationScope, { userId: managerId, locationIds: [locationId] });
    await t.action(internal.saasSavingsAnalyze.run, { runId });
    expect(fetchSpy).not.toHaveBeenCalled();

    const failed = await admin.query(api.saasSavings.get, { runId });
    expect(failed?.run).toMatchObject({
      status: "failed",
      error: expect.stringContaining("all locations"),
    });
    await expect(manager.query(api.saasSavings.get, { runId })).rejects.toThrow(/all locations/);
    await expect(tech.query(api.saasSavings.get, { runId })).rejects.toThrow(/discovery approval/);

    // Foreign company (Company B) cannot access Company A's run even after enabling licenses.
    await expect(other.query(api.saasSavings.get, { runId })).rejects.toThrow(/turned off|Missing permission/);
  });

  test("analyzes overlapping SaaS via Anthropic without sending PII, separates currencies/billing, and never mutates licenses or seats", async () => {
    const { t, admin, zoomId, webexId, unlinkedId } = await seedOverlappingSaas();
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      saasSavings: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });

    const rawAnalysis: RawSaasSavingsAnalysis = {
      overview: "Zoom Workplace and Webex Suite overlap for video conferencing, and both have potentially unused or unassigned seats.",
      caveats: [],
      suggestions: [
        {
          kind: "overlap",
          title: "Overlapping video tools: Zoom Workplace and Webex Suite",
          summary: "2 people hold seats in both Zoom Workplace and Webex Suite.",
          rationale: "Consolidating onto Zoom could save the recurring Webex Suite renewal.",
          licenseIds: [zoomId, webexId],
          retireLicenseIds: [webexId],
          appIds: [ZOOM_APP, WEBEX_APP],
          evidence: ["Zoom has 2 active Entra users; Webex has 1 active Entra user."],
          recommendedAction: "Confirm with Webex owners before the January 20 renewal.",
        },
        {
          kind: "unused_seats",
          title: "Potentially unused seats on Zoom Workplace",
          summary: "1 seat on Zoom Workplace has no observed sign-in over 30 days.",
          rationale: "Reclaiming unused seats lowers monthly spend.",
          licenseIds: [zoomId, unlinkedId],
          retireLicenseIds: [],
          appIds: [],
          evidence: ["1 of 3 assigned seats on Zoom had no Entra sign-in in 30 days."],
          recommendedAction: "Confirm with the seat holder before releasing the seat.",
        },
        {
          kind: "unlinked_app",
          title: "Unlinked active app: Miro",
          summary: "Miro has active Entra sign-ins without a linked software license.",
          rationale: "Track spend and renewal dates by linking Miro to a license.",
          licenseIds: [],
          retireLicenseIds: [],
          appIds: [MIRO_APP],
          evidence: ["1 active user signed in during the last 30 days."],
          recommendedAction: "Review Miro in Discovery → SaaS apps.",
        },
      ],
    };

    const capturedBodies: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("api.anthropic.com")) {
        capturedBodies.push(String(init?.body ?? ""));
        return Response.json({
          id: "msg_saas_1",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: JSON.stringify(rawAnalysis) }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 200, output_tokens: 180 },
        });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { runId } = await admin.mutation(api.saasSavings.start, {});
    await t.action(internal.saasSavingsAnalyze.run, { runId });

    // Verify anonymized payload sent to provider contains zero employee PII.
    expect(capturedBodies).toHaveLength(1);
    const payload = capturedBodies[0]!;
    expect(payload).not.toContain("Ada Admin");
    expect(payload).not.toContain("Tim Tech");
    expect(payload).not.toContain("Vera Viewer");
    expect(payload).not.toContain("ada@contoso.example");
    expect(payload).not.toContain(IDS.ADMIN_OID);
    expect(payload).not.toContain(IDS.TECH_OID);
    expect(payload).not.toContain(IDS.VIEWER_OID);

    const view = await admin.query(api.saasSavings.get, { runId });
    expect(view?.run.status).toBe("ready");
    const result = view!.run.result!;
    expect(result.suggestions).toHaveLength(3);

    // Overlap suggestion: links to Zoom & Webex licenses + apps, EUR yearly savings (€2,400/yr), shared holders = 2.
    const overlap = result.suggestions[0]!;
    expect(overlap.licenseIds).toEqual([zoomId, webexId]);
    expect(overlap.appIds).toEqual([ZOOM_APP, WEBEX_APP]);
    expect(overlap.savings).toEqual([
      expect.objectContaining({ currency: "EUR", billing: "yearly", amountMinor: 240_000 }),
    ]);
    expect(overlap.sharedHolderNotes).toEqual([expect.stringContaining("2 people hold seats")]);

    // Unused seats suggestion: strips unlinked Figma (activity missing!), keeps Zoom ($20/mo pro-rata for 1/10 seats).
    const unused = result.suggestions[1]!;
    expect(unused.licenseIds).toEqual([zoomId]);
    expect(unused.appIds).toEqual([ZOOM_APP]);
    expect(unused.savings).toEqual([
      expect.objectContaining({ currency: "USD", billing: "monthly", amountMinor: 2_000 }),
    ]);

    // Total savings keeps EUR yearly and USD monthly completely separate!
    expect(result.totalPossibleSavings).toEqual([
      expect.objectContaining({ currency: "EUR", billing: "yearly", amountMinor: 240_000 }),
      expect.objectContaining({ currency: "USD", billing: "monthly", amountMinor: 2_000 }),
    ]);

    // Verify zero automatic mutation to licenses or seats.
    expect((await admin.query(api.licenses.get, { licenseId: zoomId })).seats).toHaveLength(3);
    expect((await admin.query(api.licenses.get, { licenseId: webexId })).seats).toHaveLength(3);
    expect((await admin.query(api.licenses.get, { licenseId: webexId })).license.isArchived).toBe(false);
  });

  test("distinguishes stale Entra activity from inactivity and supports OpenAI and Gemini", async () => {
    const { t, admin, zoomId, webexId } = await seedOverlappingSaas();

    // Advance time 49 hours so Entra sign-in snapshot is STALE (>48h).
    vi.setSystemTime(NOW + 49 * 3_600_000);
    expect(await admin.query(api.saasSavings.status, {})).toMatchObject({
      activityStatus: "stale",
      activityReason: expect.stringContaining("48 hours"),
    });

    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      saasSavings: true,
      provider: "gemini",
      model: "gemini-2.5-flash",
      apiKey: GEMINI_KEY,
    });

    const rawWithBogusUnused: RawSaasSavingsAnalysis = {
      overview: "Compared video tools while Entra activity is stale.",
      caveats: [],
      suggestions: [
        {
          kind: "unused_seats",
          title: "Should be stripped because sync is stale",
          summary: "Zoom seats.",
          rationale: "Stale activity.",
          licenseIds: [zoomId],
          retireLicenseIds: [],
          appIds: [ZOOM_APP],
          evidence: [],
          recommendedAction: "Sync first.",
        },
        {
          kind: "overlap",
          title: "Zoom and Webex overlap",
          summary: "Two video tools recorded.",
          rationale: "Compare renewals.",
          licenseIds: [zoomId, webexId],
          retireLicenseIds: [zoomId],
          appIds: [ZOOM_APP, WEBEX_APP],
          evidence: [],
          recommendedAction: "Sync Entra and confirm with owners.",
        },
      ],
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("generativelanguage.googleapis.com")) {
        return Response.json({
          candidates: [
            {
              finishReason: "STOP",
              content: { parts: [{ text: JSON.stringify(rawWithBogusUnused) }] },
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { runId } = await admin.mutation(api.saasSavings.start, {});
    await t.action(internal.saasSavingsAnalyze.run, { runId });

    const view = await admin.query(api.saasSavings.get, { runId });
    expect(view?.run.status).toBe("ready");
    expect(view?.run.snapshot?.activityStatus).toBe("stale");
    // The unused_seats suggestion MUST be stripped; the overlap suggestion MUST carry activityStatus "stale".
    expect(view?.run.result?.suggestions).toHaveLength(1);
    expect(view?.run.result?.suggestions[0]).toMatchObject({
      kind: "overlap",
      activityStatus: "stale",
    });
  });

  test("handles OpenAI provider failures without losing manual notes, prior reviews, or SaaS links, and preserves notes on retry", async () => {
    const { t, admin, zoomId, webexId } = await seedOverlappingSaas();
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      saasSavings: true,
      provider: "openai",
      model: "gpt-4.1-mini",
      apiKey: OPENAI_KEY,
    });

    const okAnalysis: RawSaasSavingsAnalysis = {
      overview: "Zoom and Webex overlap.",
      caveats: [],
      suggestions: [
        {
          kind: "overlap",
          title: "Zoom and Webex overlap",
          summary: "Compare Zoom and Webex.",
          rationale: "Both provide video meetings.",
          licenseIds: [zoomId, webexId],
          retireLicenseIds: [webexId],
          appIds: [ZOOM_APP, WEBEX_APP],
          evidence: ["2 shared holders."],
          recommendedAction: "Review before renewal.",
        },
      ],
    };

    let shouldFail = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("api.openai.com")) {
        if (shouldFail) {
          return Response.json({ error: { message: `Rate limit exceeded for ${OPENAI_KEY}` } }, { status: 429 });
        }
        return Response.json({
          id: "resp_saas_1",
          object: "response",
          status: "completed",
          model: "gpt-4.1-mini",
          output: [
            {
              id: "msg_1",
              type: "message",
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text: JSON.stringify(okAnalysis), annotations: [] }],
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    // Run 1 succeeds and manager saves manual review disposition + manual notes.
    const { runId: run1 } = await admin.mutation(api.saasSavings.start, {});
    await t.action(internal.saasSavingsAnalyze.run, { runId: run1 });
    const view1 = await admin.query(api.saasSavings.get, { runId: run1 });
    const suggestionId = view1!.run.result!.suggestions[0]!.id;

    await admin.mutation(api.saasSavings.updateSuggestionReview, {
      runId: run1,
      suggestionId,
      status: "planned",
      note: "Finance approved dropping Webex at January renewal.",
    });
    await admin.mutation(api.saasSavings.updateManualNotes, {
      runId: run1,
      manualNotes: "Check executive assistants before finalizing.",
    });

    // Run 2 fails with HTTP 429; manual notes on Run 2 and all manual work on Run 1 remain intact.
    shouldFail = true;
    const { runId: run2 } = await admin.mutation(api.saasSavings.start, {
      manualNotes: "Q1 check-in notes before retry",
    });
    await t.action(internal.saasSavingsAnalyze.run, { runId: run2 });

    const failedView = await admin.query(api.saasSavings.get, { runId: run2 });
    expect(failedView?.run).toMatchObject({
      status: "failed",
      error: expect.stringContaining("rate limiting"),
      manualNotes: "Q1 check-in notes before retry",
    });
    expect(failedView?.run.error).not.toContain(OPENAI_KEY);
    expect(failedView?.run.deterministicSummary?.licenseCount).toBe(3);

    // Run 1 + its manual suggestion review + manual notes + SaaS links are completely untouched.
    const preserved1 = await admin.query(api.saasSavings.get, { runId: run1 });
    expect(preserved1?.run.status).toBe("ready");
    expect(preserved1?.run.manualNotes).toBe("Check executive assistants before finalizing.");
    expect(preserved1?.run.reviews[suggestionId]).toMatchObject({
      status: "planned",
      note: "Finance approved dropping Webex at January renewal.",
    });
    const statusSummary = await admin.query(api.saasSavings.status, {});
    expect(statusSummary.latestRun?.id).toBe(run2);
    expect(statusSummary.latestReadyRun?.id).toBe(run1);

    // Retry Run 2 once provider recovers; Run 2 succeeds while keeping its manualNotes.
    shouldFail = false;
    await admin.mutation(api.saasSavings.retry, { runId: run2 });
    await t.action(internal.saasSavingsAnalyze.run, { runId: run2 });
    const retried = await admin.query(api.saasSavings.get, { runId: run2 });
    expect(retried?.run).toMatchObject({
      status: "ready",
      error: null,
      manualNotes: "Q1 check-in notes before retry",
    });
    expect(retried?.run.result?.suggestions).toHaveLength(1);
  });
});
