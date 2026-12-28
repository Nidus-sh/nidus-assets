import {
  CONTRACT_KINDS,
  CONTRACT_NOTICE_MAX_DAYS,
  CONTRACT_READ_MAX_BYTES,
  isDay,
  minorToEditableCost,
  type ContractKind,
  type ContractReviewDraft,
  type LicenseBilling,
} from "@itam/shared";

export const CONTRACT_PDF_ACCEPT = "application/pdf,.pdf";

export function isContractPdf(file: Pick<File, "name" | "type">): boolean {
  const type = file.type.trim().toLowerCase();
  if (type === "application/pdf") return true;
  return !type && file.name.trim().toLowerCase().endsWith(".pdf");
}

export function contractPdfError(file: Pick<File, "name" | "type" | "size">): string | null {
  if (!isContractPdf(file)) {
    return "Contracts must be uploaded as a PDF.";
  }
  if (file.size <= 0 || file.size > CONTRACT_READ_MAX_BYTES) {
    return "Contract PDFs must be non-empty and 20 MB or smaller.";
  }
  return null;
}

/** POSTs the PDF to the signed R2 upload URL and returns the signed receipt token. */
export async function postContractPdf(file: File, uploadUrl: string): Promise<string> {
  const problem = contractPdfError(file);
  if (problem) {
    throw new Error(problem);
  }
  const response = await fetch(uploadUrl, {
    method: "POST",
    headers: { "Content-Type": "application/pdf" },
    body: file,
  });
  if (!response.ok) {
    throw new Error(`Upload failed (${response.status}).`);
  }
  const body = (await response.json()) as { storageId?: string };
  if (!body.storageId) {
    throw new Error("Upload did not return a file id.");
  }
  return body.storageId;
}

export function contractReaderLabel(readBy: string | null | undefined): string | null {
  if (!readBy) return null;
  const [provider, ...rest] = readBy.split(":");
  const model = rest.join(":");
  if (provider === "anthropic") return model ? `Anthropic (${model})` : "Anthropic";
  if (provider === "openai") return model ? `OpenAI (${model})` : "OpenAI";
  if (provider === "gemini") return model ? `Google Gemini (${model})` : "Google Gemini";
  return readBy;
}

export function contractDraftFromExisting(contract: {
  name: string;
  vendor: string | null;
  kind: ContractKind;
  reference: string | null;
  coverage?: string | null;
  startDay: string | null;
  endDay: string | null;
  noticeDays: number | null;
  autoRenews: boolean;
  costMinor: number | null;
  currency: string | null;
  billing: LicenseBilling | null;
  notes?: string | null;
}): ContractReviewDraft {
  return {
    name: contract.name,
    vendor: contract.vendor ?? "",
    kind: contract.kind,
    reference: contract.reference ?? "",
    coverage: contract.coverage ?? "",
    startDay: contract.startDay ?? "",
    endDay: contract.endDay ?? "",
    noticeDays: contract.noticeDays === null ? "" : String(contract.noticeDays),
    autoRenews: contract.autoRenews ? "yes" : "no",
    cost: minorToEditableCost(contract.costMinor),
    currency: contract.currency ?? "",
    billing: contract.billing ?? "",
    notes: contract.notes ?? "",
  };
}

export type ContractSavePayload = {
  name: string;
  vendor?: string;
  kind: ContractKind;
  reference?: string;
  coverage?: string;
  startDay?: string;
  endDay?: string;
  noticeDays?: number;
  autoRenews: boolean;
  costMinor?: number;
  currency?: string;
  billing?: LicenseBilling;
  notes?: string;
};

function parseMajorCost(raw: string): { ok: true; value: number | undefined } | { ok: false; error: string } {
  const cleaned = raw.trim().replace(/[$,\s]/g, "");
  if (!cleaned) return { ok: true, value: undefined };
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return { ok: false, error: "Enter cost as a number, like 1200 or 1200.00." };
  }
  const minor = Math.round(Number(cleaned) * 100);
  if (!Number.isSafeInteger(minor) || minor < 0) {
    return { ok: false, error: "Cost must be zero or more." };
  }
  return { ok: true, value: minor };
}

/** Validates an editable review draft before creating or updating a contract record. */
export function buildContractSavePayload(
  draft: ContractReviewDraft,
): { ok: true; payload: ContractSavePayload } | { ok: false; error: string } {
  const name = draft.name.trim();
  if (!name) return { ok: false, error: "Give the contract a name before saving." };
  const kind = draft.kind;
  if (!kind || !(CONTRACT_KINDS as readonly string[]).includes(kind)) {
    return { ok: false, error: "Choose a contract type before saving." };
  }
  const startDay = draft.startDay.trim() || undefined;
  const endDay = draft.endDay.trim() || undefined;
  if (startDay && !isDay(startDay)) return { ok: false, error: "Start date must be a valid YYYY-MM-DD date." };
  if (endDay && !isDay(endDay)) return { ok: false, error: "End date must be a valid YYYY-MM-DD date." };
  if (startDay && endDay && endDay < startDay) {
    return { ok: false, error: "The end date cannot be before the start date." };
  }

  let noticeDays: number | undefined;
  const rawNotice = draft.noticeDays.trim();
  if (rawNotice) {
    if (!/^\d+$/.test(rawNotice)) {
      return { ok: false, error: `Notice period must be a whole number from 0 to ${CONTRACT_NOTICE_MAX_DAYS} days.` };
    }
    const parsed = Number(rawNotice);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > CONTRACT_NOTICE_MAX_DAYS) {
      return { ok: false, error: `Notice period must be 0 to ${CONTRACT_NOTICE_MAX_DAYS} days.` };
    }
    noticeDays = parsed;
  }

  if (draft.autoRenews !== "yes" && draft.autoRenews !== "no") {
    return { ok: false, error: "Confirm whether this contract renews automatically before saving." };
  }

  const parsedCost = parseMajorCost(draft.cost);
  if (!parsedCost.ok) return parsedCost;
  const currency = draft.currency.trim().toUpperCase();
  if (parsedCost.value !== undefined && !/^[A-Z]{3}$/.test(currency)) {
    return { ok: false, error: "Enter a 3-letter currency code (such as USD) for the cost." };
  }

  return {
    ok: true,
    payload: {
      name,
      vendor: draft.vendor.trim() || undefined,
      kind,
      reference: draft.reference.trim() || undefined,
      coverage: draft.coverage.trim() || undefined,
      startDay,
      endDay,
      noticeDays,
      autoRenews: draft.autoRenews === "yes",
      costMinor: parsedCost.value,
      currency: parsedCost.value !== undefined ? currency : undefined,
      billing: draft.billing || undefined,
      notes: draft.notes.trim() || undefined,
    },
  };
}
