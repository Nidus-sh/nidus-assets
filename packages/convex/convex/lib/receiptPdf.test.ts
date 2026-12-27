import { describe, expect, test } from "vitest";
import { buildSignedReceiptPdf, pdfSafe, toBase64 } from "./receiptPdf";

describe("signed receipt PDF", () => {
  test("builds a PDF with many lines, non-Latin text and a drawn signature", async () => {
    const lines = Array.from({ length: 50 }, (_, index) => ({
      kind: "asset" as const,
      assetId: `a${index}`,
      custodyAssignmentId: `c${index}`,
      assetTag: `LT-${index}`,
      name: `Laptop “${index}” – 東京`,
      serial: `SN-${index}`,
      quantity: 1 as const,
      unitCostMinor: 129900,
      currency: "USD",
      invoices: [{ invoiceId: "i1", invoiceNumber: "INV-1", vendor: "Contoso", invoiceDate: 0 }],
    }));
    const bytes = await buildSignedReceiptPdf({
      companyName: "Acme",
      reference: "3F9A-21C0",
      recipientName: "Zoë Ångström",
      recipientEmail: "zoe@acme.example",
      lines,
      note: "New starter kit",
      requestedByName: "Ada",
      requestedAt: Date.UTC(2026, 10, 15, 9),
      signedAt: Date.UTC(2026, 10, 15, 10),
      signerName: "Zoë Ångström",
      strokes: [{ points: [{ x: 0.1, y: 0.2 }, { x: 0.9, y: 0.8 }] }],
      howSigned: "In person, on a device handed to them and witnessed by Ada",
      statement: "I confirm that I personally received the items.",
      contentHash: "a".repeat(64),
      signatureHash: "b".repeat(64),
      timeZone: "America/Chicago",
    });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(2000);
    expect(toBase64(bytes).length).toBeGreaterThan(bytes.length);
  });

  test("text outside Latin-1 is replaced, not thrown on", () => {
    expect(pdfSafe("“Hi” – 東京 Zoë")).toBe('"Hi" - ?? Zoë');
  });

  test("renders custom title, intro, statement, and optional footer", async () => {
    const bytes = await buildSignedReceiptPdf({
      companyName: "Contoso IT",
      reference: "ABCD-1234",
      recipientName: "Alex Rivera",
      recipientEmail: "alex@contoso.example",
      lines: [
        {
          kind: "asset",
          assetId: "a1",
          custodyAssignmentId: "c1",
          assetTag: "NB-0042",
          name: 'MacBook Pro 14"',
          serial: "SN-42",
          quantity: 1,
          unitCostMinor: 199900,
          currency: "USD",
          invoices: [],
        },
      ],
      note: null,
      requestedByName: "Jordan Lee",
      requestedAt: Date.UTC(2026, 11, 26, 14),
      signedAt: Date.UTC(2026, 11, 26, 15),
      signerName: "Alex Rivera",
      strokes: null,
      howSigned: "Signed in to their own account as Alex Rivera",
      title: "Contoso Handover ABCD-1234",
      intro: "Prepared for Alex Rivera on December 26, 2026.",
      statement: "I agree to care for NB-0042.",
      footer: null,
      contentHash: "c".repeat(64),
      signatureHash: "d".repeat(64),
      timeZone: "UTC",
    });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(1500);
  });
});
