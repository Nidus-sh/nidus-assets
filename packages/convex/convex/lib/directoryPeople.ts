import { localDevBypassEnabled } from "./localDevBypass";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { adoptDirectoryCustody } from "./assignees";
import { writeAudit } from "./audit";
import type { DirectoryUser } from "./directoryGraph";
import { loadEntraAuthMaterialForCompany } from "./entraSettings";
import { ssoAddonEnabled, ssoConfigured } from "./sso";
import { startFromDirectory } from "./lifecycle";

type Reader = QueryCtx | MutationCtx;

export const EDITABLE_FIELDS = [
  "displayName",
  "jobTitle",
  "department",
  "officeLocation",
  "costCenter",
  "managerEntraId",
] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];

export function isEditableField(value: string): value is EditableField {
  return (EDITABLE_FIELDS as readonly string[]).includes(value);
}

export type DirectorySettingsValue = {
  syncEnabled: boolean;
  includeGuests: boolean;
  syncCostCenter: boolean;
  allowEditing: boolean;
  hideUnlicensed: boolean;
};

export const DEFAULT_DIRECTORY_SETTINGS: DirectorySettingsValue = {
  syncEnabled: true,
  includeGuests: true,
  syncCostCenter: true,
  allowEditing: true,
  hideUnlicensed: true,
};

/** Version 2 reads assignedLicenses and fills searchText; older companies get one full resync. */
export const DIRECTORY_DATA_VERSION = 2;

/** Name, mail and UPN, lowercased, with email local parts also split into words. */
export function peopleSearchText(person: { displayName?: string; mail?: string; userPrincipalName?: string }) {
  const parts = new Set<string>();
  for (const value of [person.displayName, person.mail, person.userPrincipalName]) {
    if (!value) continue;
    const lower = value.toLowerCase();
    parts.add(lower);
    parts.add(lower.replace(/[^\p{L}\p{N}]+/gu, " ").trim());
  }
  return [...parts].filter(Boolean).join(" ").slice(0, 1000);
}

/** Unknown license state counts as licensed until a sync reads it. */
export function isUnlicensed(person: { hasLicense?: boolean }) {
  return person.hasLicense === false;
}

export async function directorySettingsRow(ctx: Reader, tenantId: Id<"tenants">) {
  return await ctx.db
    .query("directorySettings")
    .withIndex("by_tenant", (q) => q.eq("tenantId", tenantId))
    .unique();
}

export async function loadDirectorySettings(ctx: Reader, tenantId: Id<"tenants">): Promise<DirectorySettingsValue> {
  const row = await directorySettingsRow(ctx, tenantId);
  if (!row) return { ...DEFAULT_DIRECTORY_SETTINGS };
  return {
    syncEnabled: row.syncEnabled,
    includeGuests: row.includeGuests,
    syncCostCenter: row.syncCostCenter,
    allowEditing: row.allowEditing,
    hideUnlicensed: row.hideUnlicensed ?? true,
  };
}

/** Why a company cannot sync right now, or null when it can. */
export async function directorySyncBlocker(ctx: Reader, company: Doc<"tenants">) {
  if (company.status !== "active") return "This company is not active.";
  // Local preview: the fake directory stands in for Graph, so no Entra setup is needed.
  if (localDevBypassEnabled()) {
    return (await loadDirectorySettings(ctx, company._id)).syncEnabled ? null : "Directory sync is turned off for this company.";
  }
  if (!ssoAddonEnabled(company) || !ssoConfigured(company)) {
    return "Directory sync needs Microsoft sign-in (Entra SSO) configured for this company.";
  }
  const settings = await loadDirectorySettings(ctx, company._id);
  if (!settings.syncEnabled) return "Directory sync is turned off for this company.";
  const material = await loadEntraAuthMaterialForCompany(ctx, company.slug);
  if (material.status !== "ready") {
    return "Save a valid Entra client ID and client secret on this page before syncing.";
  }
  return null;
}

/** Active custody held by the person's account and by their directory id (#65), counted once. */
async function activeAssignmentCount(ctx: MutationCtx, person: Doc<"directoryPeople">) {
  const held = new Set<string>();
  if (person.userId) {
    const userId = person.userId;
    const rows = await ctx.db
      .query("custodyAssignments")
      .withIndex("by_company_and_assignee", (q) => q.eq("tenantId", person.tenantId).eq("assigneeId", userId))
      .take(200);
    for (const row of rows) if (row.status === "active") held.add(row._id);
  }
  const byPerson = await ctx.db
    .query("custodyAssignments")
    .withIndex("by_company_and_assignee_person", (q) =>
      q.eq("tenantId", person.tenantId).eq("assigneePersonId", person._id),
    )
    .take(200);
  for (const row of byPerson) if (row.status === "active") held.add(row._id);
  return held.size;
}

/** Disabled or departed: never deleted; flags assets the person still holds. */
async function recordExit(
  ctx: MutationCtx,
  person: Doc<"directoryPeople">,
  status: "disabled" | "departed",
  now: number,
) {
  const held = await activeAssignmentCount(ctx, person);
  await ctx.db.patch(person._id, {
    status,
    ...(status === "departed" ? { departedAt: now } : {}),
    departedWithAssets: held > 0 ? held : undefined,
    updatedAt: now,
  });
  await writeAudit(ctx, {
    tenantId: person.tenantId,
    action: status === "departed" ? "directory.person_departed" : "directory.person_disabled",
    entityTable: "directoryPeople",
    entityId: person._id,
    beforeJson: JSON.stringify({ status: person.status }),
    afterJson: JSON.stringify({ status, activeAssignments: held }),
  });
  // Offboarding checklist, when the company has an auto-start template.
  await startFromDirectory(ctx, person, "offboarding", now);
}

/** Disabled (account off) but still in the directory. Used by SCIM `active: false`. */
export async function markDisabled(ctx: MutationCtx, person: Doc<"directoryPeople">, now: number) {
  if (person.status !== "active") return false;
  await recordExit(ctx, person, "disabled", now);
  return true;
}

export async function markDeparted(ctx: MutationCtx, person: Doc<"directoryPeople">, now: number) {
  if (person.status === "departed") return false;
  await recordExit(ctx, person, "departed", now);
  return true;
}

function effective(
  field: EditableField,
  directoryValues: Doc<"directoryPeople">["directoryValues"],
  overrides: Doc<"directoryPeople">["overrides"],
) {
  return overrides[field]?.value ?? directoryValues[field];
}

export async function upsertDirectoryPerson(
  ctx: MutationCtx,
  args: {
    tenantId: Id<"tenants">;
    settings: DirectorySettingsValue;
    user: DirectoryUser;
    runId: Id<"directorySyncRuns">;
    now: number;
  },
): Promise<"upserted" | "departed" | "skipped"> {
  const { tenantId, settings, user, runId, now } = args;
  const existing = await ctx.db
    .query("directoryPeople")
    .withIndex("by_tenant_and_object", (q) => q.eq("tenantId", tenantId).eq("entraObjectId", user.entraObjectId))
    .unique();
  if (user.removed) {
    if (!existing) return "skipped";
    await ctx.db.patch(existing._id, { lastSeenRunId: runId, lastSyncedAt: now });
    return (await markDeparted(ctx, existing, now)) ? "departed" : "skipped";
  }
  // Delta pages may omit unchanged properties: keep the stored value then.
  const keep = <T,>(next: T | undefined, prior: T | undefined) => (next !== undefined ? next : prior);
  const prior = existing?.directoryValues ?? {};
  const directoryValues: Doc<"directoryPeople">["directoryValues"] = {
    displayName: keep(user.displayName, prior.displayName),
    jobTitle: keep(user.jobTitle, prior.jobTitle),
    department: keep(user.department, prior.department),
    officeLocation: keep(user.officeLocation, prior.officeLocation),
    costCenter: settings.syncCostCenter ? keep(user.costCenter, prior.costCenter) : undefined,
    managerEntraId:
      user.managerEntraId === null ? undefined : keep(user.managerEntraId ?? undefined, prior.managerEntraId),
  };
  const overrides = { ...existing?.overrides };
  if (!settings.syncCostCenter) delete overrides.costCenter;
  const managerEntraId = effective("managerEntraId", directoryValues, overrides);
  let managerPersonId: Id<"directoryPeople"> | undefined;
  if (managerEntraId) {
    const manager = await ctx.db
      .query("directoryPeople")
      .withIndex("by_tenant_and_object", (q) => q.eq("tenantId", tenantId).eq("entraObjectId", managerEntraId))
      .unique();
    managerPersonId = manager?._id;
  }
  let userId = existing?.userId;
  if (!userId) {
    const linked = await ctx.db
      .query("users")
      .withIndex("by_entra_object_id", (q) => q.eq("entraObjectId", user.entraObjectId))
      .unique();
    if (linked && linked.tenantId === tenantId) userId = linked._id;
  }
  const userType = user.userType ?? existing?.userType ?? "Member";
  const accountEnabled = user.accountEnabled ?? existing?.accountEnabled ?? true;
  const status: Doc<"directoryPeople">["status"] = accountEnabled ? "active" : "disabled";
  const fields = {
    tenantId,
    entraObjectId: user.entraObjectId,
    displayName:
      effective("displayName", directoryValues, overrides) ??
      user.userPrincipalName ??
      existing?.displayName ??
      "Directory user",
    mail: keep(user.mail, existing?.mail),
    userPrincipalName: keep(user.userPrincipalName, existing?.userPrincipalName),
    jobTitle: effective("jobTitle", directoryValues, overrides),
    department: effective("department", directoryValues, overrides),
    officeLocation: effective("officeLocation", directoryValues, overrides),
    companyName: keep(user.companyName, existing?.companyName),
    employeeId: keep(user.employeeId, existing?.employeeId),
    costCenter: settings.syncCostCenter ? effective("costCenter", directoryValues, overrides) : undefined,
    division: settings.syncCostCenter ? keep(user.division, existing?.division) : undefined,
    managerEntraId,
    managerPersonId,
    accountEnabled,
    usageLocation: keep(user.usageLocation, existing?.usageLocation),
    city: keep(user.city, existing?.city),
    country: keep(user.country, existing?.country),
    userType,
    excluded: userType === "Guest" && !settings.includeGuests,
    hasLicense: keep(user.hasLicense, existing?.hasLicense),
    lastSyncedAt: now,
    lastSeenRunId: runId,
    userId,
    directoryValues,
    overrides,
    updatedAt: now,
  };
  const searchText = peopleSearchText(fields);
  let personId: Id<"directoryPeople">;
  if (existing) {
    const wasExited = existing.status !== "active";
    await ctx.db.patch(existing._id, {
      ...fields,
      searchText,
      ...(status === "active" && wasExited
        ? { status: "active" as const, departedAt: undefined, departedWithAssets: undefined }
        : {}),
    });
    personId = existing._id;
    if (status === "disabled" && existing.status === "active") {
      const fresh = await ctx.db.get(existing._id);
      if (fresh) await recordExit(ctx, fresh, "disabled", now);
    }
  } else {
    personId = await ctx.db.insert("directoryPeople", { ...fields, searchText, status, createdAt: now });
    // Someone new after the first full sync (a delta run) is a joiner, not part of the initial import.
    const run = await ctx.db.get(runId);
    const created = status === "active" && run?.mode === "delta" ? await ctx.db.get(personId) : null;
    if (created) await startFromDirectory(ctx, created, "onboarding", now);
  }
  // Direct reports synced before their manager get linked now.
  const reports = await ctx.db
    .query("directoryPeople")
    .withIndex("by_tenant_and_manager", (q) => q.eq("tenantId", tenantId).eq("managerEntraId", user.entraObjectId))
    .filter((q) => q.eq(q.field("managerPersonId"), undefined))
    .take(50);
  for (const report of reports) {
    await ctx.db.patch(report._id, { managerPersonId: personId });
  }
  if (userId) await mirrorToUser(ctx, userId, fields.department, fields.jobTitle);
  if (existing && !existing.userId && userId) {
    // Linked by this sync instead of at sign-in: custody given to the directory row moves too.
    const [person, account] = [await ctx.db.get(personId), await ctx.db.get(userId)];
    if (person && account) await adoptDirectoryCustody(ctx, person, account);
  }
  return "upserted";
}

/** The sign-in `users` row shows the person's effective department and title. */
export async function mirrorToUser(
  ctx: MutationCtx,
  userId: Id<"users">,
  department: string | undefined,
  jobTitle: string | undefined,
) {
  const user = await ctx.db.get(userId);
  if (!user) return;
  if (user.department !== department || user.jobTitle !== jobTitle) {
    await ctx.db.patch(userId, { department, jobTitle });
  }
}

/** Called after a Microsoft sign-in creates or updates a `users` row. */
export async function linkDirectoryPersonToUser(ctx: MutationCtx, user: Doc<"users">) {
  if (!user.entraObjectId) return;
  const person = await ctx.db
    .query("directoryPeople")
    .withIndex("by_tenant_and_object", (q) => q.eq("tenantId", user.tenantId).eq("entraObjectId", user.entraObjectId!))
    .unique();
  if (!person || person.userId === user._id) return;
  await ctx.db.patch(person._id, { userId: user._id });
  await mirrorToUser(ctx, user._id, person.department, person.jobTitle);
  await adoptDirectoryCustody(ctx, person, user);
}
