/**
 * Rows for the optional modules (licenses, contracts, repairs, loaners,
 * onboarding, receipts, projects, mileage, time, vehicles, budgets, scheduled
 * reports, stock counts), so every page in the demo has something in it.
 * Called at the end of `seedCompanyData` (lib/demoSeed.ts), after the people,
 * locations and assets exist.
 */
import {
  RECEIPT_TEXT_VERSION,
  effectiveFiscalStartMonth,
  fiscalYearOf,
  fiscalYearRange,
  nextReportRun,
  costCenterKey,
  vendorNameKey,
  type VendorKind,
} from "@itam/shared";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { startChecklist } from "./lifecycle";
import { projectSearchText } from "./projects";
import { buildLines, receiptContentHash, receiptSignatureHash, signerKey } from "./receipts";
import { buildSignature } from "./signatureEvidence";

const DAY = 24 * 60 * 60 * 1000;

export type SeedPerson = {
  userId: Id<"users">;
  name: string;
  email: string;
  dept: string;
  lifecycle: "active" | "offboarding" | "offboarded";
};

export type SeedAsset = { id: Id<"assets">; tag: string; slug: string; status: string; assigneeId?: Id<"users"> };

export type ModuleSeedInput = {
  tenantId: Id<"tenants">;
  admin: Doc<"users">;
  people: SeedPerson[];
  techs: SeedPerson[];
  assets: SeedAsset[];
  places: {
    hq: Id<"locations">;
    austin: Id<"locations">;
    denver: Id<"locations">;
    shelfA: Id<"locations">;
  };
  rand: () => number;
  now: number;
  bump: (key: string, by?: number) => void;
};

function day(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}

export async function seedModuleData(ctx: MutationCtx, input: ModuleSeedInput) {
  const { tenantId, admin, people, techs, assets, places, rand, now, bump } = input;
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
  const int = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));
  const ago = (days: number) => now - Math.floor(days * DAY);
  const ahead = (days: number) => now + Math.floor(days * DAY);
  const active = people.filter((person) => person.lifecycle === "active");
  const crew = techs.length > 0 ? techs : active.slice(0, 3);
  const assetDoc = async (id: Id<"assets">) => (await ctx.db.get(id))!;
  const of = (slug: string, status?: string) =>
    assets.filter((asset) => asset.slug === slug && (status === undefined || asset.status === status));

  // --- First-class Vendors --------------------------------------------------
  const vendorSpecs: Array<{
    name: string;
    kind: VendorKind;
    aliases?: string[];
    website?: string;
    supportUrl?: string;
    accountNumber?: string;
    contactName?: string;
    contactEmail?: string;
    supportPhone?: string;
    paymentTerms?: string;
    rmaPortalUrl?: string;
    rmaInstructions?: string;
  }> = [
    {
      name: "Dell",
      kind: "hardware",
      aliases: ["Dell depot", "Dell Technologies"],
      website: "https://www.dell.com",
      supportUrl: "https://www.dell.com/support",
      accountNumber: "DELL-ACME-4412",
      contactName: "Rachel Kim",
      contactEmail: "rachel.kim@dell.example",
      supportPhone: "+1 (800) 555-0140",
      paymentTerms: "Net 30",
      rmaPortalUrl: "https://www.dell.com/support/incidents-online",
      rmaInstructions: "Use ProSupport Plus service tag dispatch. Include original power adapter only if failing.",
    },
    {
      name: "Apple",
      kind: "hardware",
      aliases: ["Apple Store, Michigan Ave"],
      website: "https://www.apple.com",
      supportUrl: "https://support.apple.com",
      accountNumber: "APL-ENT-9901",
      supportPhone: "+1 (800) 555-0192",
      paymentTerms: "Net 30",
      rmaPortalUrl: "https://getsupport.apple.com",
      rmaInstructions: "Disable Find My and unassign from ABM/Jamf if swapping the device.",
    },
    {
      name: "CDW",
      kind: "reseller",
      aliases: ["CDW Financial"],
      website: "https://www.cdw.com",
      accountNumber: "CDW-882014",
      contactName: "Marcus Bell",
      contactEmail: "marcus.bell@cdw.example",
      paymentTerms: "Net 30",
      rmaPortalUrl: "https://www.cdw.com/content/cdw/en/returns.html",
      rmaInstructions: "Request RMA within 30 days of delivery for DOA returns; include PO number.",
    },
    {
      name: "Cisco",
      kind: "hardware",
      website: "https://www.cisco.com",
      supportUrl: "https://mycase.cloudapps.cisco.com",
      accountNumber: "CSCO-77219",
      paymentTerms: "Net 45",
      rmaPortalUrl: "https://mycase.cloudapps.cisco.com",
      rmaInstructions: "Open TAC case under Smart Net contract SNT-88213 for NBD advance replacement.",
    },
    {
      name: "Microsoft",
      kind: "software",
      website: "https://www.microsoft.com",
      supportUrl: "https://admin.microsoft.com",
      accountNumber: "MS-EA-60114",
      paymentTerms: "Net 30",
    },
    {
      name: "Fortinet",
      kind: "hardware",
      website: "https://www.fortinet.com",
      supportUrl: "https://support.fortinet.com",
      rmaPortalUrl: "https://support.fortinet.com",
      paymentTerms: "Net 30",
    },
    {
      name: "ERI Recycling",
      kind: "recycling",
      website: "https://eridirect.com",
      paymentTerms: "Net 30",
      rmaInstructions: "Requires R2v3 certificate of destruction and NIST 800-88 wipe manifest.",
    },
  ];
  const vendorIds = new Map<string, Id<"vendors">>();
  for (const spec of vendorSpecs) {
    const vendorId = await ctx.db.insert("vendors", {
      tenantId,
      name: spec.name,
      nameKey: vendorNameKey(spec.name),
      ...(spec.aliases ? { aliases: spec.aliases } : {}),
      kind: spec.kind,
      ...(spec.website ? { website: spec.website } : {}),
      ...(spec.supportUrl ? { supportUrl: spec.supportUrl } : {}),
      ...(spec.accountNumber ? { accountNumber: spec.accountNumber } : {}),
      ...(spec.contactName ? { contactName: spec.contactName } : {}),
      ...(spec.contactEmail ? { contactEmail: spec.contactEmail } : {}),
      ...(spec.supportPhone ? { supportPhone: spec.supportPhone } : {}),
      ...(spec.paymentTerms ? { paymentTerms: spec.paymentTerms } : {}),
      ...(spec.rmaPortalUrl ? { rmaPortalUrl: spec.rmaPortalUrl } : {}),
      ...(spec.rmaInstructions ? { rmaInstructions: spec.rmaInstructions } : {}),
      isArchived: false,
      createdByUserId: admin._id,
      createdAt: ago(420),
      updatedAt: ago(10),
    });
    vendorIds.set(spec.name, vendorId);
    bump("vendors");
  }

  // --- Software licenses with seats (cost is the whole license per billing period) ---
  const licenseSpecs: Array<{
    name: string; vendor: string; kind: "subscription" | "perpetual" | "saas"; seats?: number; costMinor: number;
    billing: "monthly" | "yearly" | "one_time"; renewIn?: number; autoRenews: boolean; holders: number; devices?: string; notes?: string;
  }> = [
    { name: "Microsoft 365 E3", vendor: "Microsoft", kind: "subscription", seats: 70, costMinor: 252000, billing: "monthly", renewIn: 41, autoRenews: true, holders: 58 },
    { name: "Adobe Acrobat Pro", vendor: "Adobe", kind: "subscription", seats: 15, costMinor: 359820, billing: "yearly", renewIn: 18, autoRenews: false, holders: 14, notes: "Finance and HR only." },
    { name: "Zoom Workplace Business", vendor: "Zoom", kind: "saas", seats: 25, costMinor: 54975, billing: "monthly", renewIn: 120, autoRenews: true, holders: 25 },
    { name: "1Password Business", vendor: "1Password", kind: "saas", seats: 70, costMinor: 672000, billing: "yearly", renewIn: 210, autoRenews: true, holders: 61 },
    { name: "Jamf Pro", vendor: "Jamf", kind: "subscription", seats: 40, costMinor: 384000, billing: "yearly", renewIn: 9, autoRenews: false, holders: 0, devices: "laptops" },
    { name: "Atlassian Jira Software", vendor: "Atlassian", kind: "saas", seats: 20, costMinor: 17500, billing: "monthly", renewIn: 75, autoRenews: true, holders: 12 },
    { name: "AutoCAD LT", vendor: "Autodesk", kind: "subscription", seats: 3, costMinor: 177000, billing: "yearly", renewIn: 160, autoRenews: true, holders: 3, notes: "Facilities floor plans." },
    { name: "Windows Server 2022 Datacenter", vendor: "Microsoft", kind: "perpetual", seats: 2, costMinor: 615500, billing: "one_time", autoRenews: false, holders: 0 },
  ];
  for (const spec of licenseSpecs) {
    const createdAt = ago(int(120, 600));
    const licenseId = await ctx.db.insert("softwareLicenses", {
      tenantId,
      name: spec.name,
      vendor: spec.vendor,
      kind: spec.kind,
      costMinor: spec.costMinor,
      currency: "USD",
      billing: spec.billing,
      autoRenews: spec.autoRenews,
      ownerUserId: admin._id,
      isArchived: false,
      createdAt,
      updatedAt: ago(int(1, 60)),
      ...(spec.seats !== undefined ? { seats: spec.seats } : {}),
      ...(spec.renewIn !== undefined ? { renewalDay: day(ahead(spec.renewIn)) } : {}),
      ...(spec.notes ? { notes: spec.notes } : {}),
    });
    bump("softwareLicenses");
    const holders = [...active].sort(() => rand() - 0.5).slice(0, spec.holders);
    for (const holder of holders) {
      await ctx.db.insert("licenseSeats", {
        tenantId, licenseId, userId: holder.userId, holderName: holder.name, assignedAt: ago(int(5, 400)), assignedByUserId: pick([admin._id, ...crew.map((tech) => tech.userId)]),
      });
      bump("licenseSeats");
    }
    if (spec.devices) {
      const macs = [];
      for (const asset of of(spec.devices).filter((row) => row.status !== "retired")) {
        const doc = await assetDoc(asset.id);
        if (doc.make === "Apple") macs.push(doc);
      }
      for (const mac of macs.slice(0, 34)) {
        await ctx.db.insert("licenseSeats", {
          tenantId, licenseId, assetId: mac._id, holderName: `${mac.assetTag} · ${mac.name}`, assignedAt: ago(int(5, 300)), assignedByUserId: admin._id,
        });
        bump("licenseSeats");
      }
    }
  }

  // --- Contracts covering assets -------------------------------------------
  const network = of("network");
  const laptops = of("laptops");
  const dellLaptops: Id<"assets">[] = [];
  for (const asset of laptops.filter((row) => row.status !== "retired")) {
    if ((await assetDoc(asset.id)).make === "Dell") dellLaptops.push(asset.id);
  }
  const contractSpecs: Array<{
    name: string; vendor: string; kind: "support" | "maintenance" | "lease" | "warranty" | "service" | "other"; reference: string;
    startAgo: number; endIn: number; noticeDays?: number; autoRenews: boolean; costMinor: number; billing: "monthly" | "yearly" | "one_time";
    covers: Id<"assets">[]; notes?: string;
  }> = [
    { name: "Dell ProSupport Plus", vendor: "Dell", kind: "warranty", reference: "DPS-4471920", startAgo: 300, endIn: 65, noticeDays: 45, autoRenews: false, costMinor: 1240000, billing: "yearly", covers: dellLaptops.slice(0, 30), notes: "Next business day onsite, accidental damage included." },
    { name: "Cisco Smart Net Total Care", vendor: "Cisco", kind: "support", reference: "SNT-88213", startAgo: 200, endIn: 165, noticeDays: 60, autoRenews: true, costMinor: 482000, billing: "yearly", covers: network.slice(0, 8).map((row) => row.id) },
    { name: "FortiCare Premium", vendor: "Fortinet", kind: "support", reference: "FC-60F-2231", startAgo: 340, endIn: 25, noticeDays: 30, autoRenews: false, costMinor: 129900, billing: "yearly", covers: network.slice(8, 12).map((row) => row.id) },
    { name: "Managed print service", vendor: "Xerox", kind: "service", reference: "MPS-CHI-019", startAgo: 500, endIn: 230, noticeDays: 90, autoRenews: true, costMinor: 89000, billing: "monthly", covers: of("printers").map((row) => row.id) },
    { name: "Conference room display lease", vendor: "CDW Financial", kind: "lease", reference: "LSE-77810", startAgo: 700, endIn: 395, noticeDays: 90, autoRenews: false, costMinor: 64000, billing: "monthly", covers: of("av").map((row) => row.id) },
    { name: "Comcast Business fiber, Chicago", vendor: "Comcast", kind: "service", reference: "CB-312-555-0147", startAgo: 900, endIn: 12, noticeDays: 30, autoRenews: true, costMinor: 149900, billing: "monthly", covers: [] },
  ];
  for (const spec of contractSpecs) {
    const contractId = await ctx.db.insert("contracts", {
      tenantId,
      name: spec.name,
      vendor: spec.vendor,
      kind: spec.kind,
      reference: spec.reference,
      startDay: day(ago(spec.startAgo)),
      endDay: day(ahead(spec.endIn)),
      autoRenews: spec.autoRenews,
      costMinor: spec.costMinor,
      currency: "USD",
      billing: spec.billing,
      ownerUserId: admin._id,
      isArchived: false,
      createdAt: ago(spec.startAgo),
      updatedAt: ago(int(1, 40)),
      ...(spec.noticeDays !== undefined ? { noticeDays: spec.noticeDays } : {}),
      ...(spec.notes ? { notes: spec.notes } : {}),
    });
    bump("contracts");
    for (const assetId of spec.covers) {
      await ctx.db.insert("contractAssets", { tenantId, contractId, assetId, addedAt: ago(spec.startAgo) });
      bump("contractAssets");
    }
  }

  // --- Repairs, upgrades and disposals -------------------------------------
  const repairVendors = ["Dell depot", "Apple Store, Michigan Ave", "uBreakiFix", "In house"];
  for (const asset of assets.filter((row) => row.status === "in_repair")) {
    await ctx.db.insert("maintenanceRecords", {
      tenantId,
      assetId: asset.id,
      kind: "repair",
      status: "open",
      title: pick(["Screen replacement", "Battery swelling", "Keyboard replacement", "Will not power on", "Hinge cracked"]),
      vendor: pick(repairVendors),
      reference: `RMA-${int(80000, 99999)}`,
      currency: "USD",
      previousStatus: asset.assigneeId ? "assigned" : "in_stock",
      openedAt: ago(int(2, 20)),
      openedByUserId: pick(crew).userId,
    });
    bump("maintenanceRecords");
  }
  const serviced = [...laptops, ...of("desktops"), ...of("printers")].filter((row) => row.status === "assigned" || row.status === "in_stock");
  const closedJobs: Array<{ kind: "repair" | "maintenance" | "upgrade" | "inspection"; title: string; costMinor?: number; resolution: string }> = [
    { kind: "repair", title: "Battery replacement", costMinor: 12900, resolution: "New battery fitted, health 100%." },
    { kind: "upgrade", title: "RAM to 32 GB", costMinor: 8900, resolution: "Installed 2x16 GB DDR5." },
    { kind: "upgrade", title: "SSD to 1 TB", costMinor: 9900, resolution: "Cloned and swapped, old drive wiped." },
    { kind: "maintenance", title: "Fuser and roller kit", costMinor: 18900, resolution: "Kit replaced, test page clean." },
    { kind: "inspection", title: "Annual safety inspection", resolution: "Passed." },
    { kind: "repair", title: "Cracked screen", costMinor: 34900, resolution: "Display assembly replaced under ProSupport." },
  ];
  for (let i = 0; i < 14; i += 1) {
    const job = pick(closedJobs);
    const openedAt = ago(int(15, 300));
    await ctx.db.insert("maintenanceRecords", {
      tenantId,
      assetId: pick(serviced).id,
      kind: job.kind,
      status: "done",
      title: job.title,
      vendor: pick(repairVendors),
      currency: "USD",
      resolution: job.resolution,
      openedAt,
      openedByUserId: pick(crew).userId,
      closedAt: openedAt + int(1, 10) * DAY,
      closedByUserId: pick(crew).userId,
      ...(job.costMinor !== undefined ? { costMinor: job.costMinor } : {}),
    });
    bump("maintenanceRecords");
  }

  // --- Hardware RMA claims -------------------------------------------------
  const dellVendorId = vendorIds.get("Dell");
  const ciscoVendorId = vendorIds.get("Cisco");
  const appleVendorId = vendorIds.get("Apple");
  const rmaOpener = crew[0]?.userId ?? admin._id;
  const inRepairAssets = assets.filter((row) => row.status === "in_repair");
  const rmaCandidates = [...inRepairAssets, ...serviced].slice(0, 4);
  if (rmaCandidates[0]) {
    await ctx.db.insert("rmaClaims", {
      tenantId,
      assetId: rmaCandidates[0].id,
      ...(dellVendorId ? { vendorId: dellVendorId } : {}),
      vendorName: "Dell",
      rmaNumber: "RMA-DELL-44821",
      status: "shipped",
      kind: "warranty_repair",
      reason: "Motherboard failure — no POST",
      issueNotes: "Diagnostics LED blinked amber/white; Dell ProSupport approved depot motherboard replacement.",
      warrantyCovered: true,
      outboundCarrier: "UPS",
      outboundTracking: "1Z999AA10123456784",
      shippedDay: day(ago(5)),
      expectedReturnDay: day(ahead(4)),
      openedAt: ago(7),
      openedByUserId: rmaOpener,
      approvedAt: ago(6),
      shippedAt: ago(5),
      updatedAt: ago(2),
    });
    bump("rmaClaims");
  }
  if (rmaCandidates[1]) {
    await ctx.db.insert("rmaClaims", {
      tenantId,
      assetId: rmaCandidates[1].id,
      ...(ciscoVendorId ? { vendorId: ciscoVendorId } : {}),
      vendorName: "Cisco",
      rmaNumber: "TAC-809412",
      status: "return_shipped",
      kind: "advance_replacement",
      reason: "PoE power supply fault on switch",
      issueNotes: "Advance replacement shipped under Smart Net; old unit boxes back after cutover.",
      warrantyCovered: true,
      returnCarrier: "FedEx",
      returnTracking: "794644790138",
      expectedReturnDay: day(ago(1)),
      openedAt: ago(9),
      openedByUserId: rmaOpener,
      approvedAt: ago(8),
      returnShippedAt: ago(3),
      updatedAt: ago(1),
    });
    bump("rmaClaims");
  }
  if (rmaCandidates[2]) {
    await ctx.db.insert("rmaClaims", {
      tenantId,
      assetId: rmaCandidates[2].id,
      ...(appleVendorId ? { vendorId: appleVendorId } : {}),
      vendorName: "Apple",
      rmaNumber: "APL-RMA-77102",
      status: "closed",
      kind: "replacement",
      reason: "USB-C charging board failure",
      warrantyCovered: true,
      originalSerial: "C02OLD001234",
      replacementSerial: "C02NEW009876",
      replacementSerialApplied: true,
      shippedDay: day(ago(28)),
      receivedBackDay: day(ago(21)),
      resolution: "Apple swapped logic board / chassis under AppleCare for Enterprise.",
      openedAt: ago(31),
      openedByUserId: rmaOpener,
      approvedAt: ago(30),
      shippedAt: ago(28),
      vendorReceivedAt: ago(26),
      returnShippedAt: ago(23),
      closedAt: ago(21),
      closedByUserId: rmaOpener,
      updatedAt: ago(21),
    });
    bump("rmaClaims");
  }

  for (const [index, asset] of assets.filter((row) => row.status === "retired").slice(0, 18).entries()) {
    const method = index % 6 === 0 ? "resold" : index % 9 === 0 ? "donated" : "recycled";
    const disposedAt = ago(int(5, 250));
    await ctx.db.insert("assetDisposals", {
      tenantId,
      assetId: asset.id,
      method,
      disposedDay: day(disposedAt),
      vendor: method === "resold" ? "Apto Solutions" : method === "donated" ? "PCs for People" : "ERI Recycling",
      wipeMethod: asset.slug === "network" ? "nist_clear" : "nist_purge",
      wipeCertificateRef: `WIPE-${int(100000, 999999)}`,
      currency: "USD",
      previousStatus: "retired",
      createdByUserId: pick(crew).userId,
      createdAt: disposedAt,
      ...(method === "recycled" ? { ewasteCertificateRef: `R2-${int(10000, 99999)}` } : {}),
      ...(method === "resold" ? { proceedsMinor: int(80, 260) * 100 } : {}),
    });
    bump("assetDisposals");
  }

  // --- Loaner pool and loans -----------------------------------------------
  const spare = [...laptops, ...of("tablets")].filter((row) => row.status === "in_stock").slice(0, 8);
  for (const asset of spare) {
    await ctx.db.insert("loanerAssets", { tenantId, assetId: asset.id, addedAt: ago(int(60, 300)), notes: "Wiped between loans." });
    bump("loanerAssets");
  }
  const purposes = ["Laptop in for repair", "Conference travel", "New hire, laptop on backorder", "Board meeting presentation", "Field visit", "Training week"];
  for (const [index, asset] of spare.entries()) {
    // Two returned loans each, then one current or upcoming one on most.
    for (let past = 0; past < 2; past += 1) {
      const borrower = pick(active);
      const start = ago(int(20, 160));
      const end = start + int(2, 10) * DAY;
      await ctx.db.insert("loans", {
        tenantId, assetId: asset.id, userId: borrower.userId, borrowerName: borrower.name, startAt: start, endAt: end, status: "returned",
        purpose: pick(purposes), createdByUserId: pick(crew).userId, createdAt: start - DAY, checkedOutAt: start, checkedOutByUserId: pick(crew).userId,
        returnedAt: end, returnedByUserId: pick(crew).userId,
      });
      bump("loans");
    }
    if (index > 5) continue;
    const borrower = pick(active);
    const state = index < 3 ? "checked_out" : "reserved";
    // The first loan is two days overdue, so the overdue alert has something to show.
    const start = state === "checked_out" ? ago(index === 0 ? 9 : int(1, 4)) : ahead(int(2, 14));
    const end = state === "checked_out" ? (index === 0 ? ago(2) : ahead(int(2, 7))) : start + int(2, 7) * DAY;
    await ctx.db.insert("loans", {
      tenantId, assetId: asset.id, userId: borrower.userId, borrowerName: borrower.name, startAt: start, endAt: end, status: state,
      purpose: pick(purposes), createdByUserId: pick(crew).userId, createdAt: Math.min(start, now) - DAY,
      ...(state === "checked_out" ? { checkedOutAt: start, checkedOutByUserId: pick(crew).userId } : {}),
    });
    bump("loans");
  }

  // --- Onboarding and offboarding ------------------------------------------
  const onboardingTemplateId = await ctx.db.insert("lifecycleTemplates", {
    tenantId,
    kind: "onboarding",
    name: "Standard new hire",
    steps: [
      { title: "Create Microsoft 365 account and license", description: "E3, add to department groups." },
      { title: "Image laptop and enroll in Intune" },
      { title: "Assign laptop, dock and monitor" },
      { title: "Add to 1Password and Zoom" },
      { title: "Have them sign the equipment receipt" },
      { title: "First-day welcome and MFA setup" },
    ],
    autoStart: true,
    isArchived: false,
    createdAt: ago(400),
    updatedAt: ago(60),
  });
  const offboardingTemplateId = await ctx.db.insert("lifecycleTemplates", {
    tenantId,
    kind: "offboarding",
    name: "Standard leaver",
    steps: [
      { title: "Block sign-in and reset MFA" },
      { title: "Convert mailbox to shared, forward to manager" },
      { title: "Transfer OneDrive files to manager" },
      { title: "Remove from distribution lists and Teams" },
    ],
    autoStart: true,
    isArchived: false,
    createdAt: ago(400),
    updatedAt: ago(60),
  });
  bump("lifecycleTemplates", 2);
  const personFor = async (userId: Id<"users">) =>
    await ctx.db.query("directoryPeople").withIndex("by_user", (q) => q.eq("userId", userId)).first();
  const templates = {
    onboarding: await ctx.db.get(onboardingTemplateId),
    offboarding: await ctx.db.get(offboardingTemplateId),
  };
  const runs: Array<{ person: SeedPerson; kind: "onboarding" | "offboarding"; startedAgo: number; doneSteps: number; close?: boolean }> = [
    ...people.filter((person) => person.lifecycle === "offboarding").map((person, i) => ({ person, kind: "offboarding" as const, startedAgo: 2 + i * 3, doneSteps: 1 + i })),
    ...people.filter((person) => person.lifecycle === "offboarded").slice(0, 2).map((person) => ({ person, kind: "offboarding" as const, startedAgo: int(20, 60), doneSteps: 99, close: true })),
    ...active.slice(-3).map((person, i) => ({ person, kind: "onboarding" as const, startedAgo: 1 + i * 4, doneSteps: i * 2, close: i === 2 })),
  ];
  for (const run of runs) {
    const person = await personFor(run.person.userId);
    // Dev's acme syncs its directory after the seed, so it has no rows yet.
    if (!person) continue;
    const startedAt = ago(run.startedAgo);
    const checklistId = await startChecklist(ctx, {
      person,
      kind: run.kind,
      template: templates[run.kind],
      trigger: "directory",
      ownerUserId: pick(crew).userId,
      dueDay: day(startedAt + 7 * DAY),
      now: startedAt,
    });
    bump("lifecycleChecklists");
    const tasks = await ctx.db.query("lifecycleTasks").withIndex("by_checklist", (q) => q.eq("checklistId", checklistId)).take(100);
    for (const task of tasks.sort((a, b) => a.order - b.order).slice(0, run.doneSteps)) {
      await ctx.db.patch(task._id, { doneAt: startedAt + int(1, 48) * 60 * 60 * 1000, doneByUserId: pick(crew).userId });
    }
    if (run.close) await ctx.db.patch(checklistId, { status: "done", closedAt: startedAt + 5 * DAY });
  }

  // --- Staff receipts --------------------------------------------------------
  const holders = active.filter((person) => assets.some((asset) => asset.assigneeId === person.userId)).slice(0, 9);
  for (const [index, holder] of holders.entries()) {
    const assignments = await ctx.db
      .query("custodyAssignments")
      .withIndex("by_company_and_assignee", (q) => q.eq("tenantId", tenantId).eq("assigneeId", holder.userId))
      .take(20);
    const current = assignments.filter((row) => row.status === "active");
    if (current.length === 0) continue;
    const lines = await buildLines(
      ctx,
      tenantId,
      { userId: holder.userId },
      { assignmentIds: current.map((row) => row._id), stockMovementIds: [] },
      { permissions: ["assets.assign", "inventory.write"], scope: { all: true } },
    );
    const requestedAt = ago(int(3, 120));
    const base = {
      tenantId,
      recipientUserId: holder.userId,
      recipientName: holder.name,
      recipientEmail: holder.email,
      linesJson: JSON.stringify(lines),
      textVersion: RECEIPT_TEXT_VERSION,
      requestedByUserId: admin._id,
      requestedAt,
    };
    const contentHash = await receiptContentHash({ ...base, note: undefined, recipientPersonId: undefined, supersedesReceiptId: undefined });
    const pending = index >= 6;
    if (pending) {
      await ctx.db.insert("staffReceipts", { ...base, status: "pending", lineCount: lines.length, contentHash, inPersonRequested: true });
    } else {
      const signedAt = requestedAt + int(1, 30) * 60 * 1000;
      const signature = buildSignature(holder.name, undefined, signedAt, RECEIPT_TEXT_VERSION);
      const signatureHash = await receiptSignatureHash({
        contentHash,
        signer: signerKey("in_person", { userId: holder.userId, witnessUserId: admin._id }),
        signedAt,
        signatureFormat: signature.format,
        signaturePayload: signature.payload,
      });
      await ctx.db.insert("staffReceipts", {
        ...base,
        status: "signed",
        lineCount: lines.length,
        contentHash,
        inPersonRequested: true,
        signedAt,
        signedVia: "in_person",
        witnessedByUserId: admin._id,
        signatureFormat: signature.format,
        signaturePayload: signature.payload,
        signatureHash,
      });
    }
    bump("staffReceipts");
  }

  // --- Vehicles, projects, mileage and time ----------------------------------
  const vanId = await ctx.db.insert("vehicles", {
    tenantId, name: "IT van", plate: "IL 4821 KT", make: "Ford", model: "Transit Connect", year: 2023, ownership: "company",
    driverUserId: crew[0]!.userId, odometer: 18422, unit: "mi", serviceIntervalDistance: 7500, serviceIntervalMonths: 6,
    lastServiceOdometer: 11200, lastServiceDay: day(ago(170)), isArchived: false, createdAt: ago(600), updatedAt: ago(2),
    notes: "Ladder rack. Keys in the IT stockroom lockbox.",
  });
  const suvId = await ctx.db.insert("vehicles", {
    tenantId, name: "Pool car", plate: "IL 7730 PL", make: "Toyota", model: "RAV4 Hybrid", year: 2024, ownership: "company",
    odometer: 9310, unit: "mi", serviceIntervalDistance: 10000, serviceIntervalMonths: 12, lastServiceOdometer: 5000, lastServiceDay: day(ago(120)),
    isArchived: false, createdAt: ago(300), updatedAt: ago(5),
  });
  const personalId = await ctx.db.insert("vehicles", {
    tenantId, name: "My Civic", make: "Honda", model: "Civic", year: 2021, ownership: "personal", driverUserId: admin._id,
    unit: "mi", isArchived: false, createdAt: ago(200), updatedAt: ago(10),
  });
  bump("vehicles", 3);

  const projectSpecs: Array<{
    name: string; code: string; description: string; status: "planned" | "active" | "on_hold" | "done" | "cancelled";
    startAgo: number; dueIn: number; budgetMinor: number; costCenter: string; locations: Id<"locations">[];
    tasks: Array<[string, boolean]>; assets: SeedAsset[]; role: "deployed" | "replaced";
  }> = [
    {
      name: "Laptop refresh 2026", code: "PRJ-101", description: "Replace laptops older than four years and move everyone to Windows 11.",
      status: "active", startAgo: 70, dueIn: 45, budgetMinor: 18000000, costCenter: "CC-1100", locations: [places.hq, places.austin, places.denver],
      tasks: [["Pull list of laptops past refresh age", true], ["Get quotes from CDW and SHI", true], ["Approve purchase order", true], ["Image and enroll first wave (Chicago)", true], ["Deploy Austin wave", false], ["Deploy Denver wave", false], ["Wipe and recycle old units", false], ["Collect signed receipts", false]],
      assets: laptops.filter((row) => row.status === "assigned").slice(0, 14), role: "deployed",
    },
    {
      name: "Austin network upgrade", code: "PRJ-102", description: "New switch stack and Wi-Fi 6 access points for the Austin office.",
      status: "active", startAgo: 30, dueIn: 20, budgetMinor: 4500000, costCenter: "CC-1100", locations: [places.austin],
      tasks: [["Site survey", true], ["Order switches and APs", true], ["Schedule after-hours cutover", false], ["Cut over and test", false], ["Update network diagram", false]],
      assets: network.slice(0, 6), role: "deployed",
    },
    {
      name: "Denver office move", code: "PRJ-103", description: "Move the Denver team to the new floor: desks, printers, rack and conference room.",
      status: "planned", startAgo: -20, dueIn: 80, budgetMinor: 6000000, costCenter: "CC-3100", locations: [places.denver],
      tasks: [["Walk the new space with facilities", false], ["Order structured cabling", false], ["Plan rack move weekend", false]],
      assets: [], role: "deployed",
    },
    {
      name: "Boardroom AV refresh", code: "PRJ-098", description: "Replace the boardroom display and camera with a Rally Bar setup.",
      status: "done", startAgo: 150, dueIn: -90, budgetMinor: 1500000, costCenter: "CC-1100", locations: [places.hq],
      tasks: [["Pick hardware", true], ["Install display and Rally Bar", true], ["Train the exec assistants", true]],
      assets: of("av").slice(0, 3), role: "replaced",
    },
    {
      name: "Mobile carrier migration", code: "PRJ-104", description: "Move company phones from T-Mobile to Verizon. Paused until the contract ends.",
      status: "on_hold", startAgo: 45, dueIn: 120, budgetMinor: 900000, costCenter: "CC-1200", locations: [places.hq],
      tasks: [["Compare plans", true], ["Port numbers", false]],
      assets: of("phones").slice(0, 4), role: "replaced",
    },
  ];
  const tickets = await ctx.db.query("tickets").withIndex("by_company_and_opened", (q) => q.eq("tenantId", tenantId)).take(60);
  const projectIds: Array<{ id: Id<"projects">; status: string; taskIds: Id<"projectTasks">[] }> = [];
  for (const spec of projectSpecs) {
    const members = crew.slice(0, 3).map((tech) => ({ userId: tech.userId }));
    const projectId = await ctx.db.insert("projects", {
      tenantId,
      name: spec.name,
      code: spec.code,
      description: spec.description,
      status: spec.status,
      ownerUserId: admin._id,
      members: [{ userId: admin._id }, ...members],
      startDay: day(ago(spec.startAgo)),
      dueDay: day(ahead(spec.dueIn)),
      costCenter: spec.costCenter,
      locationIds: spec.locations,
      budgetMinor: spec.budgetMinor,
      budgetCurrency: "USD",
      searchText: projectSearchText(spec),
      isArchived: false,
      createdByUserId: admin._id,
      createdAt: ago(Math.max(spec.startAgo, 0) + 10),
      updatedAt: ago(int(0, 5)),
      ...(spec.status === "done" ? { completedAt: ago(-spec.dueIn) } : {}),
    });
    bump("projects");
    const taskIds: Id<"projectTasks">[] = [];
    for (const [order, [title, done]] of spec.tasks.entries()) {
      const assignee = pick([admin._id, ...members.map((member) => member.userId)]);
      const doneAt = done ? ago(int(1, Math.max(2, spec.startAgo))) : undefined;
      taskIds.push(
        await ctx.db.insert("projectTasks", {
          tenantId, projectId, title, assigneeUserId: assignee, done, sortKey: (order + 1) * 1000,
          dueDay: day(ago(spec.startAgo) + ((order + 1) / spec.tasks.length) * (spec.startAgo + spec.dueIn) * DAY),
          createdByUserId: admin._id, createdAt: ago(Math.max(spec.startAgo, 0) + 5), updatedAt: doneAt ?? ago(int(1, 20)),
          ...(doneAt ? { doneAt, doneByUserId: assignee } : {}),
        }),
      );
      bump("projectTasks");
    }
    for (const asset of spec.assets) {
      await ctx.db.insert("projectLinks", {
        tenantId, projectId, kind: "asset", targetId: asset.id, assetRole: spec.role, createdByUserId: admin._id, createdAt: ago(int(1, 60)),
      });
      bump("projectLinks");
    }
    if (spec.code === "PRJ-101") {
      for (const ticket of tickets.slice(0, 4)) {
        await ctx.db.insert("projectLinks", { tenantId, projectId, kind: "ticket", targetId: ticket._id, createdByUserId: admin._id, createdAt: ago(int(1, 30)) });
        bump("projectLinks");
      }
    }
    projectIds.push({ id: projectId, status: spec.status, taskIds });
  }
  const workProjects = projectIds.filter((project) => project.status === "active");

  // Mileage at the IRS 2026 rate, with every approval state represented.
  const rateMinor = 70;
  await ctx.db.insert("mileageRates", { tenantId, unit: "mi", currency: "USD", rateMinor, effectiveFrom: day(ago(330)), createdByUserId: admin._id, createdAt: ago(330) });
  bump("mileageRates");
  const runsTo: Array<[string, number]> = [
    ["CDW will-call, Vernon Hills", 31], ["Micro Center, Westmont", 24], ["ERI Recycling drop-off", 18], ["Client site, Evanston", 14],
    ["Data center, Elk Grove Village", 22], ["Apple Store, Michigan Ave", 4], ["Comcast business office", 9],
  ];
  const statuses = ["approved", "paid", "paid", "submitted", "submitted", "rejected", "draft", "approved"] as const;
  // Mileage and Time open on the visitor's own entries for this month and this
  // week, so the demo user's entries fall inside them.
  const sinceMonthStart = new Date(now).getUTCDate() - 1;
  const sinceWeekStart = (new Date(now).getUTCDay() + 6) % 7;
  const drivers = [{ userId: admin._id, name: admin.displayName }, ...crew.map((tech) => ({ userId: tech.userId, name: tech.name }))];
  for (let i = 0; i < 28; i += 1) {
    const driver = drivers[i % drivers.length]!;
    const [destination, oneWay] = pick(runsTo);
    const roundTrip = rand() < 0.8;
    const distance = roundTrip ? oneWay * 2 : oneWay;
    const tripDay = ago(driver.userId === admin._id ? int(0, sinceMonthStart) : int(0, 75));
    const status = driver.userId === admin._id && i < 4 ? "draft" : pick(statuses);
    const project = rand() < 0.6 ? pick(workProjects) : undefined;
    const vehicle = driver.userId === admin._id ? personalId : pick([vanId, vanId, suvId]);
    const expenseMinor = rand() < 0.3 ? int(2, 18) * 100 : undefined;
    await ctx.db.insert("mileageTrips", {
      tenantId, day: day(tripDay), driverUserId: driver.userId, driverName: driver.name, vehicleId: vehicle,
      fromLocationId: places.hq, toText: destination, roundTrip, distance, unit: "mi",
      purpose: pick(["Pick up laptop order", "Drop off e-waste", "On-site network work", "Deliver loaner", "Vendor meeting", "Buy parts"]),
      rateMinor, currency: "USD", reimbursementMinor: Math.round(distance * rateMinor), status,
      createdByUserId: driver.userId, createdAt: tripDay, updatedAt: tripDay + DAY,
      ...(project ? { projectId: project.id } : {}),
      ...(expenseMinor ? { expenseMinor } : {}),
      ...(status !== "draft" ? { submittedAt: tripDay + 2 * 60 * 60 * 1000 } : {}),
      ...(status === "approved" || status === "paid" || status === "rejected" ? { decidedAt: tripDay + DAY, decidedByUserId: admin._id } : {}),
      ...(status === "rejected" ? { rejectReason: "Personal stop on the way. Log only the work part, please." } : {}),
      ...(status === "paid" ? { paidAt: tripDay + 10 * DAY } : {}),
    });
    bump("mileageTrips");
  }

  // Time against projects and tasks.
  const workers = [{ userId: admin._id, name: admin.displayName }, ...crew.map((tech) => ({ userId: tech.userId, name: tech.name }))];
  for (let i = 0; i < 48; i += 1) {
    const worker = workers[i % workers.length]!;
    const project = rand() < 0.85 ? pick(workProjects) : undefined;
    const task = project && project.taskIds.length > 0 && rand() < 0.6 ? pick(project.taskIds) : undefined;
    const entryDay = ago(worker.userId === admin._id ? int(0, sinceWeekStart) : int(0, 40));
    const status = worker.userId === admin._id && i < 5 ? "draft" : pick(statuses);
    const minutes = pick([30, 45, 60, 90, 120, 180, 240, 300, 480]);
    const hourlyMinor = 5500;
    await ctx.db.insert("timeEntries", {
      tenantId, day: day(entryDay), userId: worker.userId, personName: worker.name, minutes, billable: false,
      notes: pick(["Imaging laptops", "Cutover prep", "User deployments", "Vendor call", "Cabling", "Documentation", "Wiping returned devices"]),
      rateMinor: hourlyMinor, currency: "USD", costMinor: Math.round((minutes / 60) * hourlyMinor), status,
      createdByUserId: worker.userId, createdAt: entryDay, updatedAt: entryDay + DAY,
      ...(project ? { projectId: project.id } : {}),
      ...(task ? { taskId: task } : {}),
      ...(status !== "draft" ? { submittedAt: entryDay + 8 * 60 * 60 * 1000 } : {}),
      ...(status === "approved" || status === "paid" || status === "rejected" ? { decidedAt: entryDay + DAY, decidedByUserId: admin._id } : {}),
      ...(status === "rejected" ? { rejectReason: "Please split this across the two projects." } : {}),
      ...(status === "paid" ? { paidAt: entryDay + 14 * DAY } : {}),
    });
    bump("timeEntries");
  }

  // --- Cost center budgets for this fiscal year -----------------------------
  const company = await ctx.db.get(tenantId);
  const startMonth = effectiveFiscalStartMonth(company?.fiscalYearStartMonth);
  const fiscalYear = fiscalYearOf(now, startMonth);
  const range = fiscalYearRange(fiscalYear, startMonth);
  const spend = new Map<string, number>();
  const allTimeSpend = new Map<string, number>();
  for (const asset of assets) {
    const doc = await assetDoc(asset.id);
    if (!doc.costCenter) continue;
    allTimeSpend.set(doc.costCenter, (allTimeSpend.get(doc.costCenter) ?? 0) + (doc.purchaseCostMinor ?? 0));
    if (doc.purchaseDate === undefined || doc.purchaseDate < range.start || doc.purchaseDate >= range.end) continue;
    spend.set(doc.costCenter, (spend.get(doc.costCenter) ?? 0) + (doc.purchaseCostMinor ?? 0));
  }
  const budgetCenters = spend.size > 0 ? spend : allTimeSpend;
  for (const [index, [costCenter, actual]] of [...budgetCenters.entries()].sort().entries()) {
    // Most centers have headroom; one runs over, so the page shows both.
    const factor = index === 1 ? 0.85 : 1.1 + rand() * 0.4;
    await ctx.db.insert("costCenterBudgets", {
      tenantId, costCenter, costCenterKey: costCenterKey(costCenter), fiscalYear, currency: "USD",
      amountMinor: Math.max(500000, Math.round((actual * factor) / 100000) * 100000), updatedByUserId: admin._id,
      createdAt: ago(60), updatedAt: ago(int(1, 30)), ...(index === 1 ? { notes: "Over after the unplanned laptop replacements." } : {}),
    });
    bump("costCenterBudgets");
  }

  // --- Scheduled reports ------------------------------------------------------
  const timeZone = company?.timeZone ?? "UTC";
  const schedules: Array<{ name: string; kind: "assets" | "month_end" | "tickets"; format: "csv" | "xlsx" | "pdf"; frequency: "weekly" | "monthly"; dayOfWeek?: number; dayOfMonth?: number; hour: number }> = [
    { name: "Monday asset list", kind: "assets", format: "xlsx", frequency: "weekly", dayOfWeek: 1, hour: 7 },
    { name: "Month-end for finance", kind: "month_end", format: "xlsx", frequency: "monthly", dayOfMonth: 2, hour: 8 },
    { name: "Weekly hardware tickets", kind: "tickets", format: "csv", frequency: "weekly", dayOfWeek: 5, hour: 16 },
  ];
  for (const schedule of schedules) {
    const cadence = {
      frequency: schedule.frequency, hourUtc: schedule.hour,
      ...(schedule.dayOfWeek !== undefined ? { dayOfWeek: schedule.dayOfWeek } : {}),
      ...(schedule.dayOfMonth !== undefined ? { dayOfMonth: schedule.dayOfMonth } : {}),
    };
    await ctx.db.insert("reportSchedules", {
      tenantId, ownerUserId: admin._id, name: schedule.name, kind: schedule.kind, format: schedule.format, includeArchived: false,
      ...cadence, emailOwner: false, enabled: true, nextRunAt: nextReportRun(cadence, now, timeZone), createdAt: ago(90), updatedAt: ago(10),
    });
    bump("reportSchedules");
  }

  // --- A stock-room count with two open discrepancies -------------------------
  const countedAt = ago(3);
  const sessionId = await ctx.db.insert("countSessions", {
    tenantId, locationId: places.shelfA, clientSessionKey: `seed-count-${tenantId}`, status: "synced",
    note: "Quarterly shelf count", startedByUserId: crew[0]!.userId, openedAt: countedAt, syncedAt: countedAt + 40 * 60 * 1000,
  });
  bump("countSessions");
  const onShelf = [];
  for (const asset of assets.filter((row) => row.status === "in_stock").slice(0, 40)) {
    const doc = await assetDoc(asset.id);
    if (doc.locationId === places.shelfA) onShelf.push(doc);
  }
  for (const [index, doc] of onShelf.slice(0, 10).entries()) {
    await ctx.db.insert("countLines", {
      tenantId, sessionId, clientLineKey: `line-${index}`, scannedCode: doc.assetTag, kind: "asset", assetId: doc._id,
      countedQuantity: 1, expectedQuantity: 1, discrepancy: false, reviewStatus: "matched", createdAt: countedAt + index * 60 * 1000,
    });
    bump("countLines");
  }
  const odd: Array<{ code: string; kind: "unresolved" | "asset"; assetId?: Id<"assets">; note: string }> = [
    { code: "LT-0917", kind: "unresolved", note: "Old tag, not in Nidus." },
    ...(onShelf[10] ? [{ code: onShelf[10].assetTag, kind: "asset" as const, assetId: onShelf[10]._id, note: "Box is empty." }] : []),
  ];
  for (const [index, line] of odd.entries()) {
    const counted = line.kind === "asset" ? 0 : 1;
    const lineId = await ctx.db.insert("countLines", {
      tenantId, sessionId, clientLineKey: `odd-${index}`, scannedCode: line.code, kind: line.kind, countedQuantity: counted,
      discrepancy: true, reviewStatus: "open", note: line.note, createdAt: countedAt + (20 + index) * 60 * 1000,
      ...(line.assetId ? { assetId: line.assetId, expectedQuantity: 1 } : {}),
    });
    await ctx.db.insert("discrepancies", {
      tenantId, source: "count", status: "open", countSessionId: sessionId, countLineId: lineId, locationId: places.shelfA,
      expectedJson: JSON.stringify({ quantity: line.kind === "asset" ? 1 : null, locationId: places.shelfA }),
      actualJson: JSON.stringify({ quantity: counted, code: line.code, kind: line.kind }),
      note: line.note, actorUserId: crew[0]!.userId, createdAt: countedAt + (20 + index) * 60 * 1000,
      ...(line.assetId ? { assetId: line.assetId } : {}),
    });
    bump("countLines");
    bump("discrepancies");
  }

}
