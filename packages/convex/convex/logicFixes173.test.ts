import { resolveHostWithPreview, safeDecodeURIComponent, sha256Hex } from "@itam/shared";
import { describe, expect, test } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api, internal } from "./_generated/api";

// Regression tests for the backend logic bugs in #173.
const HOUR = 3_600_000;
const BASE = "https://acme.nidus.sh/scim/v2";

describe("#173 backend logic fixes", () => {
  test("an active loan stays visible behind more than 200 later closed loans", async () => {
    const { t, admin, tech, userId } = await bootTwoCompanies(["loaners"]);
    const assetId = await makeAsset(admin, "LOAN-OLD");
    await admin.mutation(api.loaners.addToPool, { assetId });
    const now = Date.now();
    await tech.mutation(api.loaners.checkOut, { assetId, userId: await userId("ba-tech"), endAt: now + 2 * HOUR });
    // 250 cancelled and returned loans that start later sort ahead of the open one.
    await t.run(async (ctx) => {
      const asset = (await ctx.db.get(assetId))!;
      const createdByUserId = (await ctx.db.query("users").first())!._id;
      for (let i = 0; i < 250; i += 1) {
        await ctx.db.insert("loans", {
          tenantId: asset.tenantId,
          assetId,
          borrowerName: "Old borrower",
          startAt: now + (10 + i) * HOUR,
          endAt: now + (11 + i) * HOUR,
          status: i % 2 ? "cancelled" : "returned",
          createdByUserId,
          createdAt: now,
        });
      }
    });
    await expect(admin.mutation(api.loaners.reserve, { assetId, startAt: now + HOUR, endAt: now + 3 * HOUR })).rejects.toThrow(/overlaps/);
    expect(await tech.mutation(api.loaners.checkIn, { assetId })).toMatchObject({ late: false });
  });

  test("asset search keeps the ownership filter", async () => {
    const { t, admin } = await bootTwoCompanies();
    await makeAsset(admin, "OWN-1");
    const leased = await makeAsset(admin, "OWN-2");
    await t.run(async (ctx) => {
      await ctx.db.patch(leased, { ownership: "leased" });
    });
    const search = (ownership?: "owned" | "leased") =>
      admin.query(api.assets.listPage, { paginationOpts: { numItems: 50, cursor: null }, query: "Laptop", ...(ownership ? { ownership } : {}) });
    const tags = async (ownership?: "owned" | "leased") => (await search(ownership)).page.map((row) => row.assetTag).sort();
    expect(await tags()).toEqual(["OWN-1", "OWN-2"]);
    expect(await tags("leased")).toEqual(["OWN-2"]);
    expect(await tags("owned")).toEqual(["OWN-1"]);
  });

  test("SCIM updates reject a taken externalId or group name, and lists skip non-SCIM people", async () => {
    const { t, admin } = await bootTwoCompanies(["scim"]);
    const { token } = await admin.mutation(api.scim.createToken, {});
    const auth = await t.mutation(internal.scim.authorize, { tokenHash: await sha256Hex(new TextEncoder().encode(token)) });
    if (!auth.ok) throw new Error("no auth");
    const tenantId = auth.tenantId;
    const make = (externalId: string, userName: string) =>
      t.mutation(internal.scim.createUser, { tenantId, baseUrl: BASE, body: { userName, externalId, active: true } });
    const first = (await make("ext-1", "one@contoso.example")).body as { id: string };
    await make("ext-2", "two@contoso.example");
    const clash = await t.mutation(internal.scim.replaceUser, {
      tenantId,
      baseUrl: BASE,
      id: first.id,
      body: { userName: "one@contoso.example", externalId: "ext-2", active: true },
    });
    expect(clash.status).toBe(409);
    const patched = await t.mutation(internal.scim.patchUser, {
      tenantId,
      baseUrl: BASE,
      id: first.id,
      body: { Operations: [{ op: "replace", path: "externalId", value: "ext-2" }] },
    });
    expect(patched.status).toBe(409);

    const groupA = (await t.mutation(internal.scim.createGroup, { tenantId, baseUrl: BASE, body: { displayName: "Sales" } })).body as { id: string };
    await t.mutation(internal.scim.createGroup, { tenantId, baseUrl: BASE, body: { displayName: "Support" } });
    expect((await t.mutation(internal.scim.replaceGroup, { tenantId, baseUrl: BASE, id: groupA.id, body: { displayName: "Support" } })).status).toBe(409);
    expect(
      (
        await t.mutation(internal.scim.patchGroup, {
          tenantId,
          baseUrl: BASE,
          id: groupA.id,
          body: { Operations: [{ op: "replace", path: "displayName", value: "Support" }] },
        })
      ).status,
    ).toBe(409);
    // Renaming to its own name is fine.
    expect((await t.mutation(internal.scim.replaceGroup, { tenantId, baseUrl: BASE, id: groupA.id, body: { displayName: "Sales" } })).status).toBe(200);

    // Entra-synced people sort before "scim:" rows and used to fill the read cap.
    await t.run(async (ctx) => {
      const now = Date.now();
      for (let i = 0; i < 30; i += 1) {
        await ctx.db.insert("directoryPeople", {
          tenantId,
          entraObjectId: `0000-${i}`,
          displayName: `Synced ${i}`,
          userPrincipalName: `synced${i}@contoso.example`,
          accountEnabled: true,
          userType: "Member",
          status: "active",
          excluded: false,
          lastSyncedAt: now,
          directoryValues: {},
          overrides: {},
          createdAt: now,
          updatedAt: now,
        });
      }
    });
    const list = await t.query(internal.scim.listUsers, { tenantId, baseUrl: BASE });
    expect((list.body as { totalResults: number }).totalResults).toBe(2);
  });

  test("stock on hand counts every location past 40", async () => {
    const { admin } = await bootTwoCompanies();
    const { stockItemId } = await admin.mutation(api.stock.create, { sku: "many-sites", name: "Cable" });
    for (let i = 0; i < 60; i += 1) {
      const { locationId } = await admin.mutation(api.locations.create, { name: `Room ${i}`, kind: "room" });
      await admin.mutation(api.stock.move, { stockItemId, movementType: "receipt", quantity: 1, toLocationId: locationId });
    }
    const row = (await admin.query(api.stock.list, {})).items.find((item) => item.name === "Cable");
    expect(row).toMatchObject({ onHand: 60, locationCount: 60 });
  });

  test("malformed percent-encoding decodes to null instead of throwing", () => {
    expect(safeDecodeURIComponent("a%20b")).toBe("a b");
    expect(safeDecodeURIComponent("%E0%A4%A")).toBeNull();
    expect(() => resolveHostWithPreview("localhost:43123", "?previewHost=%E0%A4%A", "nidus.sh")).not.toThrow();
    expect(() => resolveHostWithPreview("localhost:43123", "?%ZZ=1&previewHost=acme.nidus.sh", "nidus.sh")).not.toThrow();
  });
});
