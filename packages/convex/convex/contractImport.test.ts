/// <reference types="vite/client" />
import {
  handleFileRequest,
  type FileBucket,
  type FileObject,
  type RawContractRead,
} from "@itam/shared";
import { afterEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies } from "../test/kit";
import { api, internal } from "./_generated/api";

const ORIGIN = "https://files.test";
const SECRET = "test-files-secret-0123456789abcdef0123456789";
const ENCRYPTION_KEY = Buffer.from(new Uint8Array(32).fill(9)).toString("base64url");
const ANTHROPIC_KEY = "sk-ant-contract-000000001234";
const OPENAI_KEY = "sk-openai-contract-000005678";
const GEMINI_KEY = "test-gemini-contract-0009876";

function fakeBucket() {
  const objects = new Map<string, { bytes: ArrayBuffer; contentType: string }>();
  const bucket: FileBucket = {
    head: async (key) => (objects.has(key) ? {} : null),
    get: async (key): Promise<FileObject | null> => {
      const found = objects.get(key);
      return found
        ? { body: new Blob([found.bytes]).stream(), size: found.bytes.byteLength, httpMetadata: { contentType: found.contentType } }
        : null;
    },
    put: async (key, value, options) => {
      if (options.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) return null;
      objects.set(key, { bytes: value, contentType: options.httpMetadata.contentType });
      return {};
    },
    delete: async (keys) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    },
    list: async ({ prefix }) => ({
      objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
      truncated: false,
    }),
  };
  return { bucket, objects };
}

function workerCall(bucket: FileBucket) {
  return (url: string, init?: RequestInit) =>
    handleFileRequest(new Request(url, init), { bucket, secret: SECRET, encryptionKey: ENCRYPTION_KEY });
}

function addDays(days: number) {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

function term<T>(
  value: T | null,
  overrides: Partial<{
    status: "extracted" | "missing" | "ambiguous" | "conflict";
    sourcePage: number | null;
    sourceClause: string | null;
    quote: string | null;
    note: string | null;
    conflicts: Array<{ page: number | null; clause: string | null; quote: string | null }>;
  }> = {},
) {
  return {
    value,
    status: overrides.status ?? (value === null ? ("missing" as const) : ("extracted" as const)),
    sourcePage: overrides.sourcePage ?? (value === null ? null : 1),
    sourceClause: overrides.sourceClause ?? (value === null ? null : "Section 1"),
    quote: overrides.quote ?? null,
    note: overrides.note ?? null,
    conflicts: overrides.conflicts ?? [],
  };
}

function completeRawContract(overrides: Partial<RawContractRead> = {}): RawContractRead {
  return {
    isScanned: false,
    documentNotes: [],
    name: term("Dell ProSupport Plus Agreement", { sourcePage: 1, sourceClause: "Cover Sheet", quote: "Dell ProSupport Plus Agreement" }),
    vendor: term("Dell Technologies", { sourcePage: 1, sourceClause: "Parties", quote: "Supplier: Dell Technologies" }),
    kind: term("support", { sourcePage: 1, sourceClause: "Scope of Support", quote: "24x7 hardware support" }),
    reference: term("MSA-2026-4401", { sourcePage: 1, sourceClause: "Header", quote: "Contract # MSA-2026-4401" }),
    coverage: term("24x7 next-business-day onsite support for 40 Latitude laptops and 4 PowerEdge servers", {
      sourcePage: 2,
      sourceClause: "Section 2.1 — Covered Equipment",
      quote: "Covers 40 Latitude laptops and 4 PowerEdge servers with NBD onsite support.",
    }),
    startDay: term("2026-06-01", { sourcePage: 2, sourceClause: "Section 3.1 — Term", quote: "Commences June 1, 2026" }),
    endDay: term("2027-05-31", { sourcePage: 2, sourceClause: "Section 3.1 — Term", quote: "Expires May 31, 2027" }),
    currency: term("USD", { sourcePage: 3, sourceClause: "Section 5 — Fees", quote: "All fees payable in USD" }),
    cost: term(18400, { sourcePage: 3, sourceClause: "Section 5.1 — Annual Fee", quote: "$18,400.00 per year" }),
    billing: term("yearly", { sourcePage: 3, sourceClause: "Section 5.1 — Annual Fee", quote: "Invoiced annually in advance" }),
    autoRenews: term(true, { sourcePage: 4, sourceClause: "Section 6.2 — Renewal", quote: "Automatically renews for successive 1-year terms" }),
    noticeDays: term(60, {
      sourcePage: 4,
      sourceClause: "Section 6.2 — Renewal",
      quote: "Unless cancelled in writing at least 60 days prior to expiration",
    }),
    ...overrides,
  };
}

async function uploadContractPdf(
  admin: Awaited<ReturnType<typeof bootTwoCompanies>>["admin"],
  bucket: FileBucket,
  body = "%PDF-1.7\nMock contract PDF\n%%EOF",
) {
  process.env.ITAM_FILES_ORIGIN = ORIGIN;
  process.env.ITAM_FILES_SECRET = SECRET;
  const call = workerCall(bucket);
  const { uploadUrl } = await admin.mutation(api.contractImport.generateUploadUrl, {});
  const res = await call(uploadUrl, { method: "POST", headers: { "content-type": "application/pdf" }, body });
  expect(res.status).toBe(200);
  const { storageId } = (await res.json()) as { storageId: string };
  return { storageId, call };
}

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.ITAM_FILES_ORIGIN;
  delete process.env.ITAM_FILES_SECRET;
});

describe("contract PDF AI reading (#214)", () => {
  test("uses a separate opt-in setting independent of invoice reading and GUS", async () => {
    const { admin } = await bootTwoCompanies(["contracts", "invoices"]);

    // Enabling invoice reading and GUS does NOT enable contract reading.
    await admin.mutation(api.ai.save, {
      invoiceReading: true,
      askNidus: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });
    expect(await admin.query(api.ai.settings, {})).toMatchObject({
      invoiceReading: true,
      askNidus: true,
      contractReading: false,
      enabled: true,
    });
    expect(await admin.query(api.contractImport.status, {})).toMatchObject({
      enabled: false,
      aiConfigured: false,
    });
    await expect(admin.mutation(api.contractImport.generateUploadUrl, {})).rejects.toThrow(/Contract reading is off/);

    // Enabling contract reading alone requires a key and leaves invoice reading & GUS off.
    await admin.mutation(api.ai.removeKey, {});
    await expect(
      admin.mutation(api.ai.save, {
        invoiceReading: false,
        contractReading: true,
        askNidus: false,
        provider: "openai",
        model: null,
      }),
    ).rejects.toThrow(/OpenAI API key/);

    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      contractReading: true,
      askNidus: false,
      provider: "openai",
      model: "gpt-5.4",
      apiKey: OPENAI_KEY,
    });
    expect(await admin.query(api.ai.settings, {})).toMatchObject({
      invoiceReading: false,
      contractReading: true,
      askNidus: false,
      enabled: true,
      readBy: "openai:gpt-5.4",
    });
    expect(await admin.query(api.invoiceImport.enabled, {})).toBe(false);
    expect((await admin.query(api.askData.status, {})).enabled).toBe(false);
    expect(await admin.query(api.contractImport.status, {})).toMatchObject({
      enabled: true,
      aiConfigured: true,
      readBy: "openai:gpt-5.4",
    });

    // Removing the key turns contract reading off too.
    await admin.mutation(api.ai.removeKey, {});
    expect(await admin.query(api.ai.settings, {})).toMatchObject({
      contractReading: false,
      enabled: false,
      keyLast4: null,
    });
  });

  test("enforces company, role, module, and location restrictions before sharing any data with the provider", async () => {
    const { t, admin, tech, viewer, other, userId } = await bootTwoCompanies(["contracts"]);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("provider should not be called"));
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      contractReading: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });

    // Viewer lacks assets.write.
    expect(await viewer.query(api.contractImport.status, {})).toMatchObject({ enabled: false });
    await expect(viewer.mutation(api.contractImport.generateUploadUrl, {})).rejects.toThrow(/assets.write/);

    // Location-scoped tech is blocked before upload or read.
    const { locationId } = await admin.mutation(api.locations.create, { name: "Site A", kind: "office" });
    const techId = await userId("ba-tech");
    await admin.mutation(api.companyUsers.setLocationScope, { userId: techId, locationIds: [locationId] });
    expect(await tech.query(api.contractImport.status, {})).toMatchObject({
      enabled: false,
      disabledReason: expect.stringContaining("all locations"),
    });
    await expect(tech.mutation(api.contractImport.generateUploadUrl, {})).rejects.toThrow(/all locations/);
    expect(await tech.query(api.contractImport.listRecent, {})).toEqual({ extractions: [] });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Unscope tech, queue a read, then scope tech BEFORE the background action runs:
    // loadForRead must refuse and NEVER call fetch!
    await admin.mutation(api.companyUsers.setLocationScope, { userId: techId, locationIds: [] });
    const { bucket } = fakeBucket();
    const { storageId } = await uploadContractPdf(tech, bucket);
    const { extractionId } = await tech.mutation(api.contractImport.start, {
      storageId,
      fileName: "vendor-msa.pdf",
      contentType: "application/pdf",
    });
    // Now restrict tech to Site A before the action runs.
    await admin.mutation(api.companyUsers.setLocationScope, { userId: techId, locationIds: [locationId] });
    await t.action(internal.contractRead.read, { extractionId });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Admin sees it failed due to location scope; scoped tech and other company cannot read it.
    expect((await admin.query(api.contractImport.get, { extractionId }))?.extraction).toMatchObject({
      status: "failed",
      error: expect.stringContaining("all locations"),
    });
    await expect(tech.query(api.contractImport.get, { extractionId })).rejects.toThrow(/all locations/);
    // Company B without Contracts module enabled is rejected before any lookup.
    await expect(other.query(api.contractImport.get, { extractionId })).rejects.toThrow(/turned off/);
    // Even with Contracts enabled on Company B, cross-company access is blocked.
    await other.mutation(api.companyModules.save, {
      enabled: ["contracts"],
      distanceUnit: "mi",
      entriesNeedProject: false,
      laborRateMinor: null,
      laborCurrency: null,
    });
    expect(await other.query(api.contractImport.get, { extractionId })).toBeNull();
    await expect(other.mutation(api.contractImport.retry, { extractionId })).rejects.toThrow(/not found/);
    await expect(
      other.mutation(api.contracts.create, { name: "Stolen", kind: "support", autoRenews: false, extractionId }),
    ).rejects.toThrow(/not found/);
    await expect(
      tech.mutation(api.contracts.create, { name: "Scoped", kind: "support", autoRenews: false, extractionId }),
    ).rejects.toThrow(/all locations/);
  });

  test("extracts terms with citations via Anthropic, reuses Contracts and fires Renewals due alert", async () => {
    const { t, admin, tech, userId } = await bootTwoCompanies(["contracts"]);
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      contractReading: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });
    const { bucket } = fakeBucket();
    const { storageId, call } = await uploadContractPdf(admin, bucket);

    const endDay = addDays(70);
    const startDay = addDays(-295);
    const raw = completeRawContract({
      startDay: term(startDay, { sourcePage: 2, sourceClause: "Section 3.1 — Effective Date", quote: `Starts ${startDay}` }),
      endDay: term(endDay, { sourcePage: 2, sourceClause: "Section 3.2 — Expiration", quote: `Ends ${endDay}` }),
    });
    const requests: Array<{ url: string; body: Record<string, unknown>; headers: Headers }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(ORIGIN)) return await call(url, init);
      if (url.includes("api.anthropic.com")) {
        requests.push({ url, body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
        return Response.json({
          id: "msg_contract_1",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: JSON.stringify(raw) }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 100, output_tokens: 120 },
        });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { extractionId } = await admin.mutation(api.contractImport.start, {
      storageId,
      fileName: "dell-prosupport.pdf",
      contentType: "application/pdf",
    });
    await t.action(internal.contractRead.read, { extractionId });

    expect(requests.length).toBeGreaterThan(0);
    expect(requests[0]!.headers.get("authorization")).toBe(`Bearer ${ANTHROPIC_KEY}`);
    const content = (requests[0]!.body.messages as Array<{ content: Array<Record<string, unknown>> }>)[0]!.content;
    expect(content[0]).toMatchObject({ type: "document", source: { type: "base64", media_type: "application/pdf" } });

    const loaded = await admin.query(api.contractImport.get, { extractionId });
    expect(loaded?.extraction.status).toBe("ready");
    expect(loaded?.extraction.result?.terms.vendor).toMatchObject({
      value: "Dell Technologies",
      status: "extracted",
      sourcePage: 1,
      sourceClause: "Parties",
    });
    expect(loaded?.extraction.result?.terms.noticeDays).toMatchObject({
      value: 60,
      status: "extracted",
      sourcePage: 4,
      sourceClause: "Section 6.2 — Renewal",
    });
    expect(loaded?.extraction.result?.flags).toEqual([]);

    // Confirm and save to Contracts — reuses Contracts and attaches PDF.
    const terms = loaded!.extraction.result!.terms;
    const { contractId } = await admin.mutation(api.contracts.create, {
      name: terms.name.value!,
      vendor: terms.vendor.value!,
      kind: terms.kind.value!,
      reference: terms.reference.value!,
      coverage: terms.coverage.value!,
      startDay: terms.startDay.value!,
      endDay: terms.endDay.value!,
      noticeDays: terms.noticeDays.value!,
      autoRenews: terms.autoRenews.value!,
      costMinor: terms.costMinor.value!,
      currency: terms.currency.value!,
      billing: terms.billing.value!,
      extractionId,
    });

    const detail = await admin.query(api.contracts.get, { contractId });
    expect(detail.contract).toMatchObject({
      name: "Dell ProSupport Plus Agreement",
      vendor: "Dell Technologies",
      coverage: "24x7 next-business-day onsite support for 40 Latitude laptops and 4 PowerEdge servers",
      documentFileName: "dell-prosupport.pdf",
      state: "decide_soon",
      daysToDecision: 10,
      autoRenews: true,
      noticeDays: 60,
      costMinor: 1840000,
      currency: "USD",
      billing: "yearly",
    });
    expect(detail.contract.documentUrl).toMatch(/^https:\/\/files\.test\/files\/t\/[^/]+\/contract\//);

    // Location-scoped users do not receive the company-wide contract PDF link.
    const { locationId } = await admin.mutation(api.locations.create, { name: "Branch", kind: "office" });
    await admin.mutation(api.companyUsers.setLocationScope, { userId: await userId("ba-tech"), locationIds: [locationId] });
    const scopedDetail = await tech.query(api.contracts.get, { contractId });
    expect(scopedDetail.contract.documentUrl).toBeNull();
    expect(scopedDetail.contract.documentFileName).toBeNull();

    // Extraction is marked applied and cannot be reused on a different contract.
    expect((await admin.query(api.contractImport.get, { extractionId }))?.extraction).toMatchObject({
      status: "applied",
      appliedContractId: contractId,
    });
    await expect(
      admin.mutation(api.contracts.create, { name: "Other", kind: "support", autoRenews: false, extractionId }),
    ).rejects.toThrow(/already applied/);

    // Existing weekly renewals_due alert picks up the confirmed contract automatically.
    const tenantId = await t.run(async (ctx) => (await ctx.db.get(contractId))!.tenantId);
    await t.mutation(internal.alerts.evaluateCompany, { tenantId, now: Date.now() });
    const alerts = await t.run(async (ctx) =>
      (await ctx.db.query("notifications").collect()).filter((row) => row.body.includes("Dell ProSupport Plus Agreement")),
    );
    expect(alerts.length).toBeGreaterThan(0);
  });

  test("handles scanned PDFs, missing terms, and conflicting dates (both model-flagged and end-before-start)", async () => {
    const { t, admin } = await bootTwoCompanies(["contracts"]);
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      contractReading: true,
      provider: "openai",
      model: "gpt-5.4",
      apiKey: OPENAI_KEY,
    });
    const { bucket } = fakeBucket();

    // Case 1: Scanned PDF with missing terms + ambiguous notice period (model guessed a value) + conflicting end date.
    const scannedRaw: RawContractRead = {
      isScanned: true,
      documentNotes: ["Pages 2–3 are skewed scans; signature block partially cropped."],
      name: term("Printer Lease", { sourcePage: 1, sourceClause: "Title" }),
      vendor: term("Ricoh", { sourcePage: 1, sourceClause: "Lessor" }),
      kind: term("lease", { sourcePage: 1, sourceClause: "Header" }),
      reference: term(null, { status: "missing" }),
      coverage: term(null, { status: "missing", note: "Schedule A equipment list is missing from the PDF." }),
      startDay: term("2026-01-01", { sourcePage: 1, sourceClause: "Section 1 — Commencement" }),
      endDay: term("2027-12-31", {
        status: "conflict",
        sourcePage: 1,
        sourceClause: "Cover Sheet",
        quote: "End Date: December 31, 2027",
        note: "Cover sheet says Dec 31, 2027 while Section 4.1 says Jun 30, 2027.",
        conflicts: [{ page: 4, clause: "Section 4.1 — Term", quote: "Agreement terminates on June 30, 2027." }],
      }),
      currency: term("$", { status: "extracted", sourcePage: 2, sourceClause: "Section 3", quote: "$450/mo" }),
      cost: term(450, { sourcePage: 2, sourceClause: "Section 3", quote: "$450 per month" }),
      billing: term("monthly", { sourcePage: 2, sourceClause: "Section 3" }),
      autoRenews: term(null, { status: "missing" }),
      noticeDays: term(45, {
        status: "ambiguous",
        sourcePage: 5,
        sourceClause: "Section 9 — Termination",
        quote: "written notice [illegible] days prior",
        note: "Digit before 'days' is smudged in the scan.",
      }),
    };

    const { storageId: s1, call } = await uploadContractPdf(admin, bucket);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(ORIGIN)) return await call(url, init);
      if (url.includes("api.openai.com")) {
        return Response.json({
          id: "resp_scan_1",
          object: "response",
          created_at: 0,
          status: "completed",
          model: "gpt-5.4",
          output: [
            {
              type: "message",
              id: "msg_1",
              status: "completed",
              role: "assistant",
              content: [{ type: "output_text", text: JSON.stringify(scannedRaw), annotations: [] }],
            },
          ],
          usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 },
        });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { extractionId: e1 } = await admin.mutation(api.contractImport.start, {
      storageId: s1,
      fileName: "ricoh-scan.pdf",
      contentType: "application/pdf",
    });
    await t.action(internal.contractRead.read, { extractionId: e1 });

    const r1 = (await admin.query(api.contractImport.get, { extractionId: e1 }))!.extraction.result!;
    expect(r1.isScanned).toBe(true);
    // Ambiguous & conflicting terms MUST be cleared to null even when the model provided a value!
    expect(r1.terms.endDay).toMatchObject({
      value: null,
      status: "conflict",
      sourcePage: 1,
      sourceClause: "Cover Sheet",
      conflicts: [{ page: 4, clause: "Section 4.1 — Term" }],
    });
    expect(r1.terms.noticeDays).toMatchObject({ value: null, status: "ambiguous", sourcePage: 5 });
    expect(r1.terms.currency).toMatchObject({ value: null, status: "ambiguous" });
    expect(r1.terms.coverage).toMatchObject({ value: null, status: "missing" });
    expect(r1.terms.autoRenews).toMatchObject({ value: null, status: "missing" });
    expect(r1.flags.some((f) => f.field === "document" && f.message.includes("Scanned"))).toBe(true);
    expect(r1.flags.some((f) => f.field === "endDay" && f.severity === "conflict")).toBe(true);
    expect(r1.flags.some((f) => f.field === "noticeDays" && f.severity === "warning")).toBe(true);
    expect(r1.flags.some((f) => f.field === "coverage")).toBe(true);

    // Case 2: Model returns startDay AFTER endDay as "extracted" -> deterministic guard blanks both & flags conflict.
    const invertedDates = completeRawContract({
      startDay: term("2027-06-01", { sourcePage: 1, sourceClause: "Cover" }),
      endDay: term("2027-01-15", { sourcePage: 3, sourceClause: "Section 4" }),
    });
    const { storageId: s2 } = await uploadContractPdf(admin, bucket);
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(ORIGIN)) return await call(url, init);
      return Response.json({
        id: "resp_inv",
        object: "response",
        created_at: 0,
        status: "completed",
        model: "gpt-5.4",
        output: [
          {
            type: "message",
            id: "msg_2",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: JSON.stringify(invertedDates), annotations: [] }],
          },
        ],
        usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 },
      });
    });

    const { extractionId: e2 } = await admin.mutation(api.contractImport.start, {
      storageId: s2,
      fileName: "inverted-dates.pdf",
      contentType: "application/pdf",
    });
    await t.action(internal.contractRead.read, { extractionId: e2 });

    const r2 = (await admin.query(api.contractImport.get, { extractionId: e2 }))!.extraction.result!;
    expect(r2.terms.startDay).toMatchObject({ value: null, status: "conflict", sourcePage: 1 });
    expect(r2.terms.endDay).toMatchObject({ value: null, status: "conflict", sourcePage: 3 });
    expect(r2.flags.filter((f) => f.severity === "conflict").map((f) => f.field)).toEqual(["startDay", "endDay"]);
  });

  test("reads with Google Gemini, handles provider failures safely, retries, and allows updating an existing contract even after failure", async () => {
    const { t, admin } = await bootTwoCompanies(["contracts"]);
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      contractReading: true,
      provider: "gemini",
      model: null,
      apiKey: GEMINI_KEY,
    });

    // Existing contract to update later.
    const { contractId } = await admin.mutation(api.contracts.create, {
      name: "Firewall Maintenance",
      vendor: "Fortinet",
      kind: "maintenance",
      autoRenews: false,
    });

    const { bucket } = fakeBucket();
    const { storageId, call } = await uploadContractPdf(admin, bucket);
    const { extractionId } = await admin.mutation(api.contractImport.start, {
      storageId,
      fileName: "fortinet-renewal.pdf",
      contentType: "application/pdf",
      contractId,
    });

    // First attempt: provider returns 429 echoing the secret key.
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(ORIGIN)) return await call(url, init);
      return Response.json({ error: { message: `Quota hit for ${GEMINI_KEY}` } }, { status: 429 });
    });
    await t.action(internal.contractRead.read, { extractionId });

    const failed = await admin.query(api.contractImport.get, { extractionId });
    expect(failed?.extraction).toMatchObject({ status: "failed", result: null });
    expect(failed?.extraction.error).not.toContain(GEMINI_KEY);

    // Retry succeeds with Gemini (ignoring thought parts).
    const raw = completeRawContract({
      name: term("Fortinet FortiCare Renewal", { sourcePage: 1, sourceClause: "Header" }),
      vendor: term("Fortinet", { sourcePage: 1, sourceClause: "Vendor" }),
      kind: term("maintenance", { sourcePage: 1, sourceClause: "Service Level" }),
    });
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(ORIGIN)) return await call(url, init);
      return Response.json({
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [
                { thought: true, text: "thinking..." },
                { text: JSON.stringify(raw) },
              ],
            },
          },
        ],
      });
    });

    await admin.mutation(api.contractImport.retry, { extractionId });
    await t.action(internal.contractRead.read, { extractionId });
    const ready = await admin.query(api.contractImport.get, { extractionId });
    expect(ready?.extraction).toMatchObject({
      status: "ready",
      readBy: "gemini:gemini-3.5-flash-lite",
    });
    expect(ready?.matchedContracts.some((m) => m.id === contractId)).toBe(true);

    // Updating the existing contract attaches the PDF and marks the extraction applied.
    await admin.mutation(api.contracts.update, {
      contractId,
      name: "Fortinet FortiCare Renewal",
      vendor: "Fortinet",
      kind: "maintenance",
      coverage: "24x7 FortiGate HA pair hardware replacement",
      startDay: "2026-07-01",
      endDay: "2027-06-30",
      noticeDays: 45,
      autoRenews: true,
      costMinor: 420000,
      currency: "USD",
      billing: "yearly",
      extractionId,
    });
    expect((await admin.query(api.contracts.get, { contractId })).contract).toMatchObject({
      name: "Fortinet FortiCare Renewal",
      coverage: "24x7 FortiGate HA pair hardware replacement",
      documentFileName: "fortinet-renewal.pdf",
      noticeDays: 45,
      autoRenews: true,
    });

    // Also verify manual save works directly after a failed read (provider never blocks manual save).
    const { storageId: badPdf } = await uploadContractPdf(admin, bucket, "not-actually-a-pdf");
    const { extractionId: badRead } = await admin.mutation(api.contractImport.start, {
      storageId: badPdf,
      fileName: "broken.pdf",
      contentType: "application/pdf",
    });
    await t.action(internal.contractRead.read, { extractionId: badRead });
    expect((await admin.query(api.contractImport.get, { extractionId: badRead }))?.extraction).toMatchObject({
      status: "failed",
      error: expect.stringContaining("valid PDF"),
    });
    // Manual contract creation still succeeds and attaches the uploaded file.
    const manual = await admin.mutation(api.contracts.create, {
      name: "Manual Fallback Contract",
      vendor: "Cisco",
      kind: "support",
      autoRenews: false,
      extractionId: badRead,
    });
    expect((await admin.query(api.contracts.get, { contractId: manual.contractId })).contract).toMatchObject({
      name: "Manual Fallback Contract",
      documentFileName: "broken.pdf",
    });
  });

  test("rejects queued read if provider or model changed before execution", async () => {
    const { t, admin } = await bootTwoCompanies(["contracts"]);
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      contractReading: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });
    const { bucket } = fakeBucket();
    const { storageId } = await uploadContractPdf(admin, bucket);
    const { extractionId } = await admin.mutation(api.contractImport.start, {
      storageId,
      fileName: "switch.pdf",
      contentType: "application/pdf",
    });
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      contractReading: true,
      provider: "gemini",
      model: null,
      apiKey: GEMINI_KEY,
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("must not fetch"));
    await t.action(internal.contractRead.read, { extractionId });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await admin.query(api.contractImport.get, { extractionId }))?.extraction).toMatchObject({
      status: "failed",
      error: expect.stringContaining("provider or model changed"),
    });
  });
});
