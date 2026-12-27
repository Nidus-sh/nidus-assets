import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPrintableReceiptHtml,
  buildPrintableReturnReceiptHtml,
  DEFAULT_HANDOFF_TEMPLATES,
  findUnknownHandoffPlaceholders,
  renderHandoffText,
  sampleHandoffValues,
  samplePrintableReceiptLines,
  validateHandoffTemplate,
} from "../../../../packages/shared/src/handoffTemplates.ts";

test("renderHandoffText substitutes placeholders safely and can preserve keys", () => {
  const out = renderHandoffText(
    "Hi {{ person }}, {{company}} issued {{assets}} on {{date}} (ref {{reference}}).",
    {
      person: "Alex Rivera",
      company: "Acme Corp",
      assets: "NB-0042 MacBook Pro",
      date: "December 26, 2026",
      reference: "SHOULD-NOT-USE",
    },
    { preserveKeys: ["reference"] },
  );
  assert.equal(
    out,
    "Hi Alex Rivera, Acme Corp issued NB-0042 MacBook Pro on December 26, 2026 (ref {{reference}}).",
  );
});

test("findUnknownHandoffPlaceholders flags unknown or disallowed tokens per kind", () => {
  assert.deepEqual(findUnknownHandoffPlaceholders("checkout_email", "Hi {{person}} {{bogus}}"), ["{{bogus}}"]);
  assert.deepEqual(findUnknownHandoffPlaceholders("checkout_email", "Expires {{expires}}"), ["{{expires}}"]);
  assert.deepEqual(findUnknownHandoffPlaceholders("receipt_email", "Expires {{expires}}"), []);
});

test("validateHandoffTemplate detects defaults, required fields, and unknown placeholders", () => {
  const defaultRes = validateHandoffTemplate("checkout_email", DEFAULT_HANDOFF_TEMPLATES.checkout_email);
  assert.equal(defaultRes.ok, true);
  if (defaultRes.ok) assert.equal(defaultRes.isDefault, true);

  const customRes = validateHandoffTemplate("printable_receipt", {
    title: "Form {{reference}}",
    intro: "Issued to {{person}}",
    statement: "I accept {{assets}} from {{company}}.",
    footer: "",
  });
  assert.equal(customRes.ok, true);
  if (customRes.ok) assert.equal(customRes.isDefault, false);

  const missingStatement = validateHandoffTemplate("printable_receipt", {
    title: "Form",
    intro: "",
    statement: "   ",
    footer: "",
  });
  assert.equal(missingStatement.ok, false);

  const unknown = validateHandoffTemplate("checkin_email", {
    subject: "Returned {{nope}}",
    heading: "Thanks",
    body: "Returned {{assets}}",
    footer: "",
  });
  assert.equal(unknown.ok, false);
});

test("buildPrintableReceiptHtml escapes HTML and renders paper vs signed variants", () => {
  const sample = sampleHandoffValues("printable_receipt", {
    companyName: "Acme <IT>",
    nowMs: Date.UTC(2026, 11, 26, 12),
    timeZone: "UTC",
  });
  const pendingHtml = buildPrintableReceiptHtml({
    companyName: sample.company,
    title: "Receipt <script>alert(1)</script>",
    intro: "Intro for Alex",
    reference: "3F9A-21C0",
    status: "pending",
    recipientName: "Alex Rivera",
    requestedAtText: "December 26, 2026",
    lines: samplePrintableReceiptLines(),
    statement: "I accept <b>these</b> items.",
    footer: "Internal record only.",
    signed: null,
  });
  assert.ok(!pendingHtml.includes("<script>"));
  assert.ok(pendingHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(pendingHtml.includes("Recipient signature"));
  assert.ok(pendingHtml.includes("Internal record only."));

  const signedHtml = buildPrintableReceiptHtml({
    companyName: "Acme Corp",
    title: "Signed Receipt 3F9A-21C0",
    reference: "3F9A-21C0",
    status: "signed",
    recipientName: "Alex Rivera",
    requestedAtText: "December 26, 2026",
    lines: samplePrintableReceiptLines(),
    statement: "I accept these items.",
    signed: {
      signerName: "Alex Rivera",
      signedAtText: "December 26, 2026, 3:00 PM UTC",
      howSigned: "Signed in to their own account as Alex Rivera",
      strokes: [{ points: [{ x: 0.1, y: 0.2 }, { x: 0.8, y: 0.7 }] }],
      contentHash: "a".repeat(64),
      signatureHash: "b".repeat(64),
    },
  });
  assert.ok(signedHtml.includes("<svg"));
  assert.ok(signedHtml.includes("Signed as Alex Rivera"));
  assert.ok(signedHtml.includes("Fingerprints (SHA-256)"));
});

test("buildPrintableReturnReceiptHtml renders returned items and escapes input", () => {
  const html = buildPrintableReturnReceiptHtml({
    companyName: "Acme & Co",
    heading: "Return receipt <RR>",
    body: "Received back from Alex.",
    footer: "Keep for your records.",
    number: "RR-1234ABCD",
    personName: "Alex Rivera",
    issuedByName: "Jordan Lee",
    issuedAtText: "December 26, 2026",
    items: [{ assetTag: "NB-0042", name: 'MacBook Pro 14"', returnedDay: "Dec 26, 2026" }],
  });
  assert.ok(html.includes("Acme &amp; Co"));
  assert.ok(html.includes("Return receipt &lt;RR&gt;"));
  assert.ok(html.includes("NB-0042"));
  assert.ok(html.includes("Keep for your records."));
});
