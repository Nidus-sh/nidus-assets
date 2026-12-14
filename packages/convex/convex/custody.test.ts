/// <reference types="vite/client" />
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
const VIEWER_GROUP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const VIEWER_OID = "12121212-1212-4212-8212-121212121212";
const OTHER_OID = "56565656-5656-4565-8565-565656565656";

async function boot() {
  process.env.MICROSOFT_TENANT_ID = TENANT_A;
  process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  delete process.env.ITAM_EMAIL_API_KEY;
  delete process.env.ITAM_EMAIL_FROM;
  delete process.env.ITAM_EMAIL_API_URL;
  const t = convexTest(schema, modules);
  await t.mutation(api.authz.ensureSystemRoles, {});
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-admin",
    entraObjectId: ADMIN_OID,
    entraTenantId: TENANT_A,
    displayName: "Ada Admin",
    email: "ada@contoso.example",
    userPrincipalName: "ada@contoso.example",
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
    email: "bea@northwind.example",
    groupIds: [],
    source: "graph",
  });
  return {
    t,
    admin: t.withIdentity({ subject: "ba-admin" }),
    other: t.withIdentity({ subject: "ba-other" }),
  };
}

async function syncViewer(
  t: Awaited<ReturnType<typeof boot>>["t"],
  admin: Awaited<ReturnType<typeof boot>>["admin"],
) {
  await admin.mutation(api.authz.upsertGroupMapping, {
    entraGroupObjectId: VIEWER_GROUP,
    roleKey: "viewer",
  });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-viewer",
    entraObjectId: VIEWER_OID,
    entraTenantId: TENANT_A,
    displayName: "Vera",
    email: "vera@contoso.example",
    userPrincipalName: "vera@contoso.example",
    groupIds: [VIEWER_GROUP],
    source: "graph",
  });
  return t.withIdentity({ subject: "ba-viewer" });
}

async function createLaptop(admin: Awaited<ReturnType<typeof boot>>["admin"], tag: string) {
  const category = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
  return await admin.mutation(api.assets.create, {
    assetTag: tag,
    categoryId: category.categoryId,
    name: "Spare laptop",
    condition: "good",
    status: "in_stock",
    serials: [],
    customFields: [],
  });
}

describe("custody handoff", () => {
  test("does not assign from an Intune primary user until IT confirms that person", async () => {
    const { t, admin, other } = await boot();
    const viewer = await syncViewer(t, admin);
    const created = await createLaptop(admin, "LAPTOP-1");
    const people = await admin.query(api.people.list, {});
    const vera = people.people.find((person) => person.displayName === "Vera");
    const ada = people.people.find((person) => person.displayName === "Ada Admin");
    expect(vera?.userPrincipalName).toBe("vera@contoso.example");
    const beforeUsers = await t.run(async (ctx) => (await ctx.db.query("users").collect()).length);

    await t.run(async (ctx) => {
      const asset = await ctx.db.get(created.assetId);
      if (!asset) {
        throw new Error("missing asset");
      }
      await ctx.db.insert("assetSourceRecords", {
        tenantId: asset.tenantId,
        assetId: asset._id,
        source: "datto",
        externalId: "datto-1",
        payloadJson: JSON.stringify({ userPrincipalName: "vera@contoso.example" }),
        lastSeenAt: Date.now(),
      });
      await ctx.db.insert("assetSourceRecords", {
        tenantId: asset.tenantId,
        assetId: asset._id,
        source: "intune",
        externalId: "intune-1",
        payloadJson: JSON.stringify({
          recordKind: "external_source",
          source: "intune",
          userPrincipalName: "Vera@Contoso.example",
        }),
        lastSeenAt: Date.now(),
      });
    });

    const untouched = await admin.query(api.assets.get, { assetId: created.assetId });
    expect(untouched.assigneeId).toBeNull();
    expect(untouched.status).toBe("in_stock");
    expect(await t.run(async (ctx) => (await ctx.db.query("custodyAssignments").collect()).length)).toBe(0);
    expect(await t.run(async (ctx) => (await ctx.db.query("users").collect()).length)).toBe(beforeUsers);

    const suggestion = await admin.query(api.custody.intuneSuggestion, { assetId: created.assetId });
    expect(suggestion.suggestion).toMatchObject({
      userId: vera!.id,
      displayName: "Vera",
      matched: true,
      userPrincipalName: "Vera@Contoso.example",
    });
    await expect(other.query(api.custody.intuneSuggestion, { assetId: created.assetId })).rejects.toThrow(
      /not found/i,
    );

    await expect(
      admin.mutation(api.custody.assign, {
        assetId: created.assetId,
        assigneeId: ada!.id,
        acceptIntuneSuggestion: true,
      }),
    ).rejects.toThrow(/did not suggest/i);
    expect((await admin.query(api.assets.get, { assetId: created.assetId })).status).toBe("in_stock");

    const manual = await admin.mutation(api.custody.assign, {
      assetId: created.assetId,
      assigneeId: vera!.id,
      acceptIntuneSuggestion: false,
    });
    expect(manual.handoffComplete).toBe(false);
    const manualHistory = await admin.query(api.custody.assignmentsForAsset, { assetId: created.assetId });
    expect(manualHistory.assignments[0]).toMatchObject({
      suggestedFromIntune: false,
      handoffComplete: false,
      acknowledgmentStatus: "pending",
    });
    await admin.mutation(api.custody.returnToStock, { assetId: created.assetId, returnCondition: "good" });

    const confirmed = await admin.mutation(api.custody.assign, {
      assetId: created.assetId,
      assigneeId: vera!.id,
      acceptIntuneSuggestion: true,
    });
    expect(confirmed.handoffComplete).toBe(false);
    const confirmedHistory = await admin.query(api.custody.assignmentsForAsset, { assetId: created.assetId });
    expect(confirmedHistory.assignments).toHaveLength(2);
    expect(confirmedHistory.assignments.find((row) => row.status === "active")).toMatchObject({
      suggestedFromIntune: true,
      handoffComplete: false,
    });
    expect(confirmedHistory.assignments.find((row) => row.status === "returned")).toMatchObject({
      suggestedFromIntune: false,
    });

    await expect(
      admin.mutation(api.custody.signAcknowledgment, {
        acknowledgmentId: confirmed.acknowledgmentId!,
        signerName: "Ada Admin",
      }),
    ).rejects.toThrow(/not found/i);
    const pending = await viewer.query(api.custody.pendingAcknowledgments, {});
    expect(pending.acknowledgments.map((row) => row.acknowledgmentId)).toEqual([confirmed.acknowledgmentId]);
    expect((await viewer.query(api.custody.myAssignments, {})).assignments[0]?.handoffComplete).toBe(false);

    await expect(
      viewer.mutation(api.custody.assign, {
        assetId: created.assetId,
        assigneeId: vera!.id,
      }),
    ).rejects.toThrow(/Missing permission assets.assign/i);
  });

  test("completes a handoff only after the signature and keeps return history", async () => {
    const { t, admin, other } = await boot();
    const viewer = await syncViewer(t, admin);
    const created = await createLaptop(admin, "LAPTOP-2");
    const people = await admin.query(api.people.list, {});
    const vera = people.people.find((person) => person.displayName === "Vera")!;
    const assigned = await admin.mutation(api.custody.assign, {
      assetId: created.assetId,
      assigneeId: vera.id,
    });
    expect(assigned.emailDelivery).toBe("queued");
    expect(assigned.handoffComplete).toBe(false);
    const holding = await admin.query(api.assets.get, { assetId: created.assetId });
    expect(holding.status).toBe("assigned");
    expect(holding.assigneeId).toBe(vera.id);
    expect(holding.isArchived).toBe(false);

    vi.useFakeTimers();
    await t.finishAllScheduledFunctions(() => {
      vi.runAllTimers();
    });
    vi.useRealTimers();
    const ack = await t.run(async (ctx) => ctx.db.get(assigned.acknowledgmentId!));
    expect(ack?.emailDelivery).toBe("not_configured");
    expect(ack?.emailMessageId).toBeUndefined();
    expect(ack?.status).toBe("pending");

    await expect(other.query(api.custody.assignmentsForAsset, { assetId: created.assetId })).rejects.toThrow(
      /not found/i,
    );
    await expect(
      other.mutation(api.custody.returnToStock, { assetId: created.assetId }),
    ).rejects.toThrow(/not found/i);
    await expect(other.query(api.people.get, { userId: vera.id })).rejects.toThrow(/not found/i);

    const declined = await viewer.mutation(api.custody.declineAcknowledgment, {
      acknowledgmentId: assigned.acknowledgmentId!,
    });
    expect(declined.handoffComplete).toBe(false);
    expect((await admin.query(api.assets.get, { assetId: created.assetId })).status).toBe("assigned");
    expect((await admin.query(api.assets.get, { assetId: created.assetId })).isArchived).toBe(false);

    const again = await createLaptop(admin, "LAPTOP-3");
    const second = await admin.mutation(api.custody.assign, {
      assetId: again.assetId,
      assigneeId: vera.id,
    });
    const signed = await viewer.mutation(api.custody.signAcknowledgment, {
      acknowledgmentId: second.acknowledgmentId!,
      signerName: "Vera Lopez",
      strokesJson: JSON.stringify([{ points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.6 }] }]),
    });
    expect(signed.handoffComplete).toBe(true);
    const signedRow = await t.run(async (ctx) => ctx.db.get(second.acknowledgmentId!));
    expect(signedRow).toMatchObject({
      status: "signed",
      signatureFormat: "drawn_stroke_v1",
    });
    expect(signedRow?.signedAt).toEqual(expect.any(Number));
    expect(signedRow?.signaturePayload).toContain("Vera Lopez");
    const profile = await admin.query(api.people.get, { userId: vera.id });
    expect(profile.currentAssets.map((row) => row.assetTag).sort()).toEqual(["LAPTOP-2", "LAPTOP-3"]);
    expect(profile.history.find((row) => row.assetTag === "LAPTOP-3")?.handoffComplete).toBe(true);
    expect(profile.history.find((row) => row.assetTag === "LAPTOP-2")?.handoffComplete).toBe(false);

    const offboarding = await admin.mutation(api.people.setLifecycle, {
      userId: vera.id,
      lifecycle: "offboarding",
    });
    expect(offboarding.returnRequested).toBe(2);
    const flagged = await admin.query(api.people.get, { userId: vera.id });
    expect(flagged.person.lifecycle).toBe("offboarding");
    expect(flagged.currentAssets.every((row) => row.returnRequestedAt)).toBe(true);
    const stillAssigned = await admin.query(api.assets.get, { assetId: again.assetId });
    expect(stillAssigned.status).toBe("assigned");
    expect(stillAssigned.isArchived).toBe(false);

    await admin.mutation(api.custody.returnToStock, {
      assetId: again.assetId,
      returnCondition: "fair",
      notes: "Returned at the desk",
    });
    await admin.mutation(api.custody.returnToStock, { assetId: created.assetId });
    const returned = await admin.query(api.assets.get, { assetId: again.assetId });
    expect(returned.status).toBe("in_stock");
    expect(returned.assigneeId).toBeNull();
    expect(returned.isArchived).toBe(false);
    const history = await admin.query(api.custody.assignmentsForAsset, { assetId: again.assetId });
    expect(history.assignments).toHaveLength(1);
    expect(history.assignments[0]).toMatchObject({
      status: "returned",
      returnCondition: "fair",
      handoffComplete: true,
      acknowledgmentStatus: "signed",
    });
    const kept = await t.run(async (ctx) => ctx.db.query("custodyAssignments").collect());
    expect(kept.filter((row) => row.assetId === again.assetId)).toHaveLength(1);
    expect(kept.some((row) => row.status === "returned" && row.assetId === created.assetId)).toBe(true);

    await admin.mutation(api.assets.archive, { assetId: again.assetId });
    const archived = await admin.query(api.assets.get, { assetId: again.assetId });
    expect(archived.isArchived).toBe(true);
    expect(await admin.query(api.custody.assignmentsForAsset, { assetId: again.assetId })).toMatchObject({
      assignments: [{ status: "returned", handoffComplete: true }],
    });
    const personHistory = await admin.query(api.people.get, { userId: vera.id });
    expect(personHistory.history.filter((row) => row.status === "returned").length).toBeGreaterThanOrEqual(2);
    expect(personHistory.currentAssets).toEqual([]);
  });

  test("assigns an asset to a location, moves it there, and returns it", async () => {
    const { admin, other } = await boot();
    const created = await createLaptop(admin, "DISPLAY-1");
    const { locationId: roomId } = await admin.mutation(api.locations.create, {
      name: "Board room",
      kind: "room",
      code: "BOARD",
    });

    await expect(
      other.mutation(api.custody.assignToLocation, { assetId: created.assetId, locationId: roomId }),
    ).rejects.toThrow();

    const result = await admin.mutation(api.custody.assignToLocation, {
      assetId: created.assetId,
      locationId: roomId,
      notes: "Wall display",
    });
    expect(result.locationName).toBe("Board room");
    const held = await admin.query(api.assets.get, { assetId: created.assetId });
    expect(held).toMatchObject({
      status: "assigned",
      assigneeId: null,
      assigneePersonId: null,
      assigneeLocationId: roomId,
      assigneeKind: "location",
      assigneeName: "Board room",
      locationId: roomId,
    });
    const history = await admin.query(api.custody.assignmentsForAsset, { assetId: created.assetId });
    expect(history.assignments[0]).toMatchObject({
      status: "active",
      assigneeKind: "location",
      assigneeName: "Board room",
      handoffComplete: true,
    });

    await expect(
      admin.mutation(api.custody.assignToLocation, { assetId: created.assetId, locationId: roomId }),
    ).rejects.toThrow(/return the asset/i);

    await admin.mutation(api.custody.returnToStock, { assetId: created.assetId });
    const back = await admin.query(api.assets.get, { assetId: created.assetId });
    expect(back).toMatchObject({ status: "in_stock", assigneeLocationId: null, assigneeName: null });
  });
});
