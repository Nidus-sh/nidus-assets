/// <reference types="vite/client" />
import { DEFAULT_FEATURES, type CompanyFeature } from "@itam/shared";
import { convexTest } from "convex-test";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";

/**
 * Shared setup for feature tests: two companies (Contoso with an admin, a
 * tech and a viewer; Northwind with one user), optional modules switched on.
 */
export const IDS = {
  TENANT_A: "11111111-1111-4111-8111-111111111111",
  TENANT_B: "22222222-2222-4222-8222-222222222222",
  CLIENT_B: "33333333-3333-4333-8333-333333333333",
  ADMIN_GROUP: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  TECH_GROUP: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  VIEWER_GROUP: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  ADMIN_OID: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  TECH_OID: "ffffffff-ffff-4fff-8fff-ffffffffffff",
  VIEWER_OID: "12121212-1212-4212-8212-121212121212",
  OTHER_OID: "56565656-5656-4565-8565-565656565656",
};

export const modules = import.meta.glob([
  "../convex/**/*.ts",
  "!../convex/**/*.test.ts",
  "!../convex/auth.ts",
  "!../convex/auth.config.ts",
  "!../convex/convex.config.ts",
  "!../convex/http.ts",
  "!../convex/entra.ts",
]);

export async function bootTwoCompanies(features: CompanyFeature[] = []) {
  process.env.MICROSOFT_TENANT_ID = IDS.TENANT_A;
  process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = IDS.ADMIN_GROUP;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  const t = convexTest(schema, modules);
  await t.mutation(api.authz.ensureSystemRoles, {});
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-admin",
    entraObjectId: IDS.ADMIN_OID,
    entraTenantId: IDS.TENANT_A,
    displayName: "Ada Admin",
    email: "ada@contoso.example",
    groupIds: [IDS.ADMIN_GROUP],
    source: "graph",
  });
  const admin = t.withIdentity({ subject: "ba-admin" });
  await admin.mutation(api.authz.upsertGroupMapping, { entraGroupObjectId: IDS.TECH_GROUP, roleKey: "tech" });
  await admin.mutation(api.authz.upsertGroupMapping, { entraGroupObjectId: IDS.VIEWER_GROUP, roleKey: "viewer" });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-tech",
    entraObjectId: IDS.TECH_OID,
    entraTenantId: IDS.TENANT_A,
    displayName: "Tim Tech",
    email: "tim@contoso.example",
    groupIds: [IDS.TECH_GROUP],
    source: "graph",
  });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-viewer",
    entraObjectId: IDS.VIEWER_OID,
    entraTenantId: IDS.TENANT_A,
    displayName: "Vera Viewer",
    email: "vera@contoso.example",
    groupIds: [IDS.VIEWER_GROUP],
    source: "graph",
  });
  await t.mutation(internal.tenants.provision, {
    name: "Northwind",
    slug: "northwind",
    entraDirectoryId: IDS.TENANT_B,
    clientId: IDS.CLIENT_B,
    clientSecret: "northwind-secret",
  });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-other",
    entraObjectId: IDS.OTHER_OID,
    entraTenantId: IDS.TENANT_B,
    displayName: "Bea North",
    groupIds: [],
    source: "graph",
  });
  if (features.length > 0) {
    await admin.mutation(api.companyModules.save, {
      enabled: [...DEFAULT_FEATURES, ...features],
      distanceUnit: "mi",
      entriesNeedProject: false,
      laborRateMinor: null,
      laborCurrency: null,
    });
  }
  const userId = async (subject: string) =>
    (await t.run(async (ctx) =>
      ctx.db
        .query("users")
        .withIndex("by_better_auth_user_id", (q) => q.eq("betterAuthUserId", subject))
        .unique(),
    ))!._id;
  return {
    t,
    admin,
    tech: t.withIdentity({ subject: "ba-tech" }),
    viewer: t.withIdentity({ subject: "ba-viewer" }),
    other: t.withIdentity({ subject: "ba-other" }),
    userId,
  };
}

export async function makeAsset(client: { mutation: Function }, tag: string): Promise<Id<"assets">> {
  const category = await client.mutation(api.categories.create, { name: `Cat ${tag}`, kind: "asset" });
  const created = await client.mutation(api.assets.create, {
    assetTag: tag,
    categoryId: category.categoryId,
    name: `Laptop ${tag}`,
    condition: "good",
    status: "in_stock",
    serials: [],
    customFields: [],
  });
  return created.assetId;
}
