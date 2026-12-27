/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import {
  DEFAULT_HANDOFF_TEMPLATES,
  HANDOFF_TEMPLATE_KINDS,
  RECEIPT_CUSTOM_TEXT_VERSION,
  RECEIPT_TEXT_VERSION,
} from "@itam/shared";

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

type SentEmailPayload = {
  to: string[];
  subject: string;
  html: string;
  text: string;
  attachments?: Array<{ filename: string; content: string }>;
};

function mockResend() {
  process.env.ITAM_EMAIL_API_KEY = "re_test_key";
  process.env.ITAM_EMAIL_FROM = "Nidus <noreply@nidus.example>";
  const sent: SentEmailPayload[] = [];
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as SentEmailPayload;
    sent.push(body);
    return new Response(JSON.stringify({ id: `msg_${sent.length}` }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  return { sent, fetchMock };
}

async function boot() {
  process.env.MICROSOFT_TENANT_ID = TENANT_A;
  process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  delete process.env.ITAM_EMAIL_API_KEY;
  delete process.env.ITAM_EMAIL_FROM;
  const t = convexTest(schema, modules);
  await t.mutation(api.authz.ensureSystemRoles, {});
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-admin",
    entraObjectId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    entraTenantId: TENANT_A,
    displayName: "Ada Admin",
    email: "ada@contoso.example",
    userPrincipalName: "ada@contoso.example",
    groupIds: [ADMIN_GROUP],
    source: "graph",
  });
  const admin = t.withIdentity({ subject: "ba-admin" });
  await admin.mutation(api.authz.upsertGroupMapping, { entraGroupObjectId: VIEWER_GROUP, roleKey: "viewer" });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-vera",
    entraObjectId: "12121212-1212-4212-8212-121212121212",
    entraTenantId: TENANT_A,
    displayName: "Vera Vance",
    email: "vera@contoso.example",
    userPrincipalName: "vera@contoso.example",
    groupIds: [VIEWER_GROUP],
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
    betterAuthUserId: "ba-other-admin",
    entraObjectId: "56565656-5656-4565-8565-565656565656",
    entraTenantId: TENANT_B,
    displayName: "Bea North",
    email: "bea@northwind.example",
    userPrincipalName: "bea@northwind.example",
    groupIds: [ADMIN_GROUP],
    source: "graph",
  });
  const people = await admin.query(api.people.list, {});
  const veraId = people.people.find((person) => person.displayName === "Vera Vance")!.id as Id<"users">;
  const category = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
  const laptop = async (tag: string) =>
    (
      await admin.mutation(api.assets.create, {
        assetTag: tag,
        categoryId: category.categoryId,
        name: `Laptop ${tag}`,
        condition: "good",
        status: "in_stock",
        serials: [{ serialRaw: `SN-${tag}`, isPrimary: true }],
        customFields: [],
      })
    ).assetId;
  return {
    t,
    admin,
    vera: t.withIdentity({ subject: "ba-vera" }),
    otherAdmin: t.withIdentity({ subject: "ba-other-admin" }),
    veraId,
    laptop,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.ITAM_EMAIL_API_KEY;
  delete process.env.ITAM_EMAIL_FROM;
});

describe("handoff templates (#155)", () => {
  test("list, save, validation, reset, resetAll, preview, and tenant isolation", async () => {
    const { admin, vera, otherAdmin } = await boot();

    // Non-admins cannot view or modify templates.
    await expect(vera.query(api.handoffTemplates.list, {})).rejects.toThrow(/admin\.access/i);
    await expect(
      vera.mutation(api.handoffTemplates.save, {
        kind: "checkout_email",
        subject: "Hi",
        heading: "Hi",
        body: "Body",
        footer: "",
      }),
    ).rejects.toThrow(/admin\.access/i);

    const initial = await admin.query(api.handoffTemplates.list, {});
    expect(initial.templates.map((row) => row.kind)).toEqual([...HANDOFF_TEMPLATE_KINDS]);
    expect(initial.templates.every((row) => !row.isCustom)).toBe(true);

    // Unknown placeholders are rejected.
    await expect(
      admin.mutation(api.handoffTemplates.save, {
        kind: "checkout_email",
        subject: "Checkout for {{persn}}",
        heading: "Checkout",
        body: "Hello {{person}}",
        footer: "",
      }),
    ).rejects.toThrow(/Unknown placeholder \{\{persn\}\}/);

    // Save custom checkout and printable receipt templates.
    const saved = await admin.mutation(api.handoffTemplates.save, {
      kind: "checkout_email",
      subject: "Welcome {{person}}: {{asset_tag}}",
      heading: "Your {{company}} laptop is ready",
      body: "Hi {{person}},\n\n{{issued_by}} assigned {{assets}} on {{date}}.",
      footer: "Reply to IT if anything looks wrong.",
    });
    expect(saved.isCustom).toBe(true);

    await admin.mutation(api.handoffTemplates.save, {
      kind: "printable_receipt",
      title: "{{company}} Acceptance Form {{reference}}",
      intro: "Prepared for {{person}} on {{date}}.",
      statement: "I accept custody of {{assets}} under {{company}} policy.",
      footer: "Keep a copy for HR.",
    });

    const listed = await admin.query(api.handoffTemplates.list, {});
    const checkout = listed.templates.find((row) => row.kind === "checkout_email")!;
    expect(checkout.isCustom).toBe(true);
    expect(checkout.updatedByName).toBe("Ada Admin");

    // Company B does not see Company A's custom templates.
    const otherList = await otherAdmin.query(api.handoffTemplates.list, {});
    expect(otherList.templates.every((row) => !row.isCustom)).toBe(true);

    // Preview substitutes placeholders and HTML-escapes unsafe characters.
    const emailPreview = await admin.query(api.handoffTemplates.preview, {
      kind: "checkout_email",
      subject: "Hello {{person}} <script>",
      heading: "Heading for {{company}}",
      body: "Assigned {{assets}} on {{date}}.\n\n<img src=x onerror=alert(1)>",
      footer: "Footer note",
    });
    expect(emailPreview.error).toBeNull();
    expect(emailPreview.subject).toBe("Hello Alex Rivera <script>");
    expect(emailPreview.html).not.toContain("<script>");
    expect(emailPreview.html).not.toContain("<img src=x");
    expect(emailPreview.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(emailPreview.text).toContain("Assigned NB-0042");

    // Printable preview supports both blank paper form and signed form.
    const paperPreview = await admin.query(api.handoffTemplates.preview, {
      kind: "printable_receipt",
      title: "{{company}} Form {{reference}}",
      intro: "For {{person}}",
      statement: "Custom statement for {{assets}}",
      footer: "Bottom note",
      signedPreview: false,
    });
    expect(paperPreview.html).toContain("Recipient signature");
    expect(paperPreview.html).toContain("Custom statement for NB-0042");

    const signedPreview = await admin.query(api.handoffTemplates.preview, {
      kind: "printable_receipt",
      title: "{{company}} Form {{reference}}",
      intro: "For {{person}}",
      statement: "Custom statement for {{assets}}",
      footer: "Bottom note",
      signedPreview: true,
    });
    expect(signedPreview.html).toContain("Signed as Alex Rivera");
    expect(signedPreview.html).toContain("Fingerprints (SHA-256)");

    // Saving values identical to defaults resets to non-custom automatically.
    const reverted = await admin.mutation(api.handoffTemplates.save, {
      kind: "checkout_email",
      ...DEFAULT_HANDOFF_TEMPLATES.checkout_email,
    });
    expect(reverted.isCustom).toBe(false);

    // Reset single and resetAll clear remaining custom templates.
    await admin.mutation(api.handoffTemplates.save, {
      kind: "checkin_email",
      subject: "Returned {{assets}}",
      heading: "Thanks {{person}}",
      body: "Received {{assets}} on {{date}}.",
      footer: "",
    });
    const resetOne = await admin.mutation(api.handoffTemplates.reset, { kind: "checkin_email" });
    expect(resetOne.reset).toBe(true);

    const resetAllRes = await admin.mutation(api.handoffTemplates.resetAll, {});
    expect(resetAllRes.resetCount).toBe(1); // printable_receipt
    const afterAll = await admin.query(api.handoffTemplates.list, {});
    expect(afterAll.templates.every((row) => !row.isCustom)).toBe(true);
  });

  test("checkout and direct check-in emails use the company's custom templates", async () => {
    const { t, admin, veraId, laptop } = await boot();
    const { sent } = mockResend();

    await admin.mutation(api.handoffTemplates.save, {
      kind: "checkout_email",
      subject: "Action needed: {{person}} · {{asset_tag}}",
      heading: "Assigned by {{issued_by}}",
      body: "Hi {{person}}, {{company}} assigned {{assets}} ({{asset_name}}) on {{date}}.",
      footer: "Custom checkout footer.",
    });
    await admin.mutation(api.handoffTemplates.save, {
      kind: "checkin_email",
      subject: "Returned {{asset_tag}} to {{company}}",
      heading: "We received {{asset_name}}",
      body: "Thanks {{person}}, {{issued_by}} checked in {{assets}} in {{condition}} condition on {{date}}.",
      footer: "Custom check-in footer.",
    });

    const assetId = await laptop("LT-100");
    const assigned = await admin.mutation(api.custody.assign, { assetId, assigneeId: veraId });
    await t.action(internal.custody.dispatchAcknowledgmentEmail, { acknowledgmentId: assigned.acknowledgmentId! });

    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toEqual(["vera@contoso.example"]);
    expect(sent[0]!.subject).toBe("Action needed: Vera Vance · LT-100");
    expect(sent[0]!.text).toContain("Assigned by Ada Admin");
    expect(sent[0]!.text).toContain("Hi Vera Vance");
    expect(sent[0]!.text).toContain("LT-100 Laptop LT-100 (Laptop LT-100)");
    expect(sent[0]!.text).toContain("Custom checkout footer.");

    // Direct return with sendEmail: true queues check-in confirmation email; test dispatch action.
    const ret = await admin.mutation(api.custody.returnToStock, {
      assetId,
      returnCondition: "fair",
      notes: "Charger included",
      sendEmail: true,
    });
    expect(ret.checkinEmailQueued).toBe(true);
    await t.action(internal.custody.dispatchCheckinEmail, {
      tenantId: (await t.run((ctx) => ctx.db.query("tenants").first()))!._id,
      assignmentId: ret.assignmentId,
      recipientName: "Vera Vance",
      recipientEmail: "vera@contoso.example",
      assetTag: "LT-100",
      assetName: "Laptop LT-100",
      returnedAt: Date.now(),
      issuedByName: "Ada Admin",
      conditionLabel: "Fair",
      note: "Charger included",
    });
    const last = sent.at(-1)!;
    expect(last.subject).toContain("Returned LT-100");
    expect(last.text).toContain("We received Laptop LT-100");
    expect(last.text).toContain("Thanks Vera Vance, Ada Admin checked in LT-100 Laptop LT-100 in Fair condition");
    expect(last.text).toContain("Custom check-in footer.");

    // Direct return without sendEmail does not queue a check-in email.
    const asset2 = await laptop("LT-101");
    await admin.mutation(api.custody.assign, { assetId: asset2, assigneeId: veraId });
    const retNoEmail = await admin.mutation(api.custody.returnToStock, { assetId: asset2 });
    expect(retNoEmail.checkinEmailQueued).toBeUndefined();
  });

  test("staff receipts use custom email templates, freeze printable wording into contentHash, and detect tampering", async () => {
    const { t, admin, vera, veraId, laptop } = await boot();
    const { sent } = mockResend();

    await admin.mutation(api.handoffTemplates.save, {
      kind: "receipt_email",
      subject: "Sign handoff {{reference}} for {{company}}",
      heading: "Equipment waiting for {{person}}",
      body: "Hello {{person}}, {{issued_by}} issued {{assets}}. Note: {{note}}",
      footer: "Valid until {{expires}}.",
    });
    await admin.mutation(api.handoffTemplates.save, {
      kind: "signed_receipt_email",
      subject: "Completed receipt {{reference}} ({{company}})",
      heading: "All signed, {{person}}",
      body: "Thanks {{person}} for signing for {{assets}} on {{date}}.",
      footer: "Custom signed footer.",
    });
    await admin.mutation(api.handoffTemplates.save, {
      kind: "printable_receipt",
      title: "{{company}} Handover {{reference}}",
      intro: "Issued to {{person}} by {{issued_by}} on {{date}}.",
      statement: "I, {{person}}, accept {{assets}} under receipt {{reference}}.",
      footer: "Custom legal footer for {{company}}.",
    });

    const assetId = await laptop("LT-200");
    const assigned = await admin.mutation(api.custody.assign, { assetId, assigneeId: veraId });
    const created = await admin.mutation(api.receipts.request, {
      userId: veraId,
      assignmentIds: [assigned.assignmentId],
      stockMovementIds: [],
      note: "Desk drop-off",
    });

    // Receipt email uses custom template.
    await t.action(internal.receipts.dispatchEmail, { receiptId: created.receiptId });
    const reqMail = sent.find((msg) => msg.subject.includes(`Sign handoff ${created.reference}`))!;
    expect(reqMail).toBeTruthy();
    expect(reqMail.text).toContain("Equipment waiting for Vera Vance");
    expect(reqMail.text).toContain("Hello Vera Vance, Ada Admin issued LT-200 Laptop LT-200. Note: Desk drop-off");

    // Stored receipt freezes wording and verifies intact.
    const detail = await admin.query(api.receipts.get, { receiptId: created.receiptId });
    expect(detail!.textVersion).toBe(RECEIPT_CUSTOM_TEXT_VERSION);
    expect(detail!.verification.intact).toBe(true);
    expect(detail!.printable.hasCustomWording).toBe(true);
    expect(detail!.printable.title).toContain(`Handover ${created.reference}`);
    expect(detail!.printable.intro).toContain("Issued to Vera Vance by Ada Admin");
    expect(detail!.printable.statement).toBe(
      `I, Vera Vance, accept LT-200 Laptop LT-200 under receipt ${created.reference}.`,
    );
    expect(detail!.printable.footer).toContain("Custom legal footer");

    // Resetting company templates afterwards does NOT change the already-issued receipt!
    await admin.mutation(api.handoffTemplates.reset, { kind: "printable_receipt" });
    const afterReset = await admin.query(api.receipts.get, { receiptId: created.receiptId });
    expect(afterReset!.printable.statement).toBe(
      `I, Vera Vance, accept LT-200 Laptop LT-200 under receipt ${created.reference}.`,
    );
    expect(afterReset!.verification.intact).toBe(true);

    // Signing sends the custom signed receipt email with the signed PDF attached.
    await vera.mutation(api.receipts.sign, {
      receiptId: created.receiptId,
      signerName: "Vera Vance",
      confirmed: true,
    });
    await t.action(internal.receipts.dispatchSignedCopy, { receiptId: created.receiptId });
    const signedMail = sent.find((msg) => msg.subject.includes(`Completed receipt ${created.reference}`))!;
    expect(signedMail).toBeTruthy();
    expect(signedMail.text).toContain("All signed, Vera Vance");
    expect(signedMail.text).toContain("Custom signed footer.");
    expect(signedMail.attachments?.[0]?.filename).toBe(`receipt-${created.reference}.pdf`);

    // A new receipt created after resetting uses default wording and standard textVersion.
    const secondAsset = await laptop("LT-201");
    const secondAssigned = await admin.mutation(api.custody.assign, { assetId: secondAsset, assigneeId: veraId });
    const defaultReceipt = await admin.mutation(api.receipts.request, {
      userId: veraId,
      assignmentIds: [secondAssigned.assignmentId],
      stockMovementIds: [],
    });
    const defaultDetail = await admin.query(api.receipts.get, { receiptId: defaultReceipt.receiptId });
    expect(defaultDetail!.textVersion).toBe(RECEIPT_TEXT_VERSION);
    expect(defaultDetail!.printable.hasCustomWording).toBe(false);
    expect(defaultDetail!.verification.intact).toBe(true);

    // Tampering with frozen customStatement breaks content integrity verification.
    await t.run(async (ctx) => {
      await ctx.db.patch(created.receiptId, { customStatement: "Altered after signing!" });
    });
    const tampered = await admin.query(api.receipts.get, { receiptId: created.receiptId });
    expect(tampered!.verification.content).toBe(false);
    expect(tampered!.verification.intact).toBe(false);
  });

  test("offboarding return receipts freeze custom check-in wording for email and printout", async () => {
    const { t, admin, laptop } = await boot();
    const { sent } = mockResend();

    await admin.mutation(api.companyModules.save, {
      enabled: ["inventory", "invoices", "discovery", "support", "receipts", "reports", "exports", "imports", "lifecycle"],
      distanceUnit: "mi",
      entriesNeedProject: false,
      laborRateMinor: null,
      laborCurrency: null,
    });
    await admin.mutation(api.handoffTemplates.save, {
      kind: "checkin_email",
      subject: "Return receipt {{reference}} · {{company}}",
      heading: "Returned equipment for {{person}}",
      body: "{{company}} received {{assets}} back from {{person}} ({{reference}}).",
      footer: "Keep for your offboarding file.",
    });

    const personId = await t.run(async (ctx) => {
      const tenant = (await ctx.db.query("tenants").first())!;
      const now = Date.now();
      return await ctx.db.insert("directoryPeople", {
        tenantId: tenant._id,
        entraObjectId: "99999999-9999-4999-8999-999999999999",
        displayName: "Sam Leaver",
        mail: "sam@contoso.example",
        userPrincipalName: "sam@contoso.example",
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
    });

    const assetId = await laptop("LT-300");
    await admin.mutation(api.custody.assign, { assetId, assigneePersonId: personId });
    const started = await admin.mutation(api.lifecycle.start, { personId, kind: "offboarding" });
    await admin.mutation(api.custody.returnToStock, { assetId });
    const issued = await admin.mutation(api.lifecycle.issueReturnReceipt, {
      checklistId: started.checklistId,
      sendEmail: true,
    });

    // Resetting the template afterwards leaves the issued return receipt wording intact.
    await admin.mutation(api.handoffTemplates.reset, { kind: "checkin_email" });

    const checklist = await admin.query(api.lifecycle.get, { checklistId: started.checklistId });
    expect(checklist.receipts[0]!.customHeading).toBe("Returned equipment for Sam Leaver");
    expect(checklist.receipts[0]!.customBody).toContain(`LT-300 Laptop LT-300 back from Sam Leaver (${issued.number})`);
    expect(checklist.receipts[0]!.customFooter).toBe("Keep for your offboarding file.");

    await t.action(internal.lifecycle.sendReturnReceipt, { receiptId: issued.receiptId });
    const mail = sent.at(-1)!;
    expect(mail.to).toEqual(["sam@contoso.example"]);
    expect(mail.text).toContain("Returned equipment for Sam Leaver");
    expect(mail.text).toContain("Keep for your offboarding file.");
  });
});
