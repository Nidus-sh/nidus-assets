import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { escapeLabelText, RECEIPT_KIND_LABELS, type ReceiptKind } from "@itam/shared";
import { Column, RNHostView, Row, Text } from "@expo/ui";
import { useAction } from "convex/react";
import { File, Paths } from "expo-file-system";
import * as Print from "expo-print";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import * as Sharing from "expo-sharing";
import { useState } from "react";
import { Alert, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { PromptModal } from "~/components/prompt-modal";
import { ReceiptItems } from "~/components/receipt-items";
import { statusColorFor } from "~/components/receipt-status";
import { ActionRow, Field, FormScreen, InfoRow, Loading, Message, NavRow, Note, Pill, PrimaryButton, Section, SectionFooter } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDateTime } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

const deliveryLabel = (delivery: string | null | undefined) =>
  ({ queued: "Sending", sent: "Sent", failed: "Failed to send", not_configured: "Email is not set up" })[delivery ?? ""] ?? "Not sent";

function howSigned(r: { signedVia?: string | null; witnessedByName?: string | null; signedEmail?: string | null }) {
  switch (r.signedVia) {
    case "in_person":
      return `In person on ${r.witnessedByName ?? "IT"}'s device`;
    case "email_link":
      return `From the link emailed to ${r.signedEmail ?? "them"}`;
    case "session":
      return "Signed in to Nidus";
    default:
      return null;
  }
}

export default function ReceiptDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const receiptId = id as Id<"staffReceipts">;
  const router = useRouter();
  const theme = useTheme();
  const { busy, run } = useRun();
  const receipt = useLive(api.receipts.get, { receiptId });
  const download = useAction(api.receipts.downloadSignedPdf);
  const resend = useMutation(api.receipts.resendSignedCopy);
  const resendEmail = useMutation(api.receipts.resendEmail);
  const revoke = useMutation(api.receipts.revoke);
  const reissue = useMutation(api.receipts.reissue);
  const removeReceipt = useMutation(api.receipts.remove);
  const [revoking, setRevoking] = useState(false);
  const [revokeReason, setRevokeReason] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  if (receipt.status === "loading") return <Loading />;
  if (receipt.status === "error") return <Message icon="warning" title="Couldn't load" message={receipt.error} />;
  const r = receipt.data;
  if (!r) return <Message icon="signature" title="Receipt not found" message="This receipt was not found, or it belongs to someone else." />;
  const kind: ReceiptKind = r.kind ?? "handoff";
  const isSale = kind === "sale";
  const status = statusColorFor(r.status);
  const tone = r.changes.length ? theme.danger : status.tone === "warning" ? theme.warning : status.tone === "success" ? theme.success : status.tone === "danger" ? theme.danger : theme.secondaryText;

  function submitRevoke() {
    const trimmed = revokeReason.trim();
    if (trimmed.length < 3) {
      Alert.alert("Reason required", "Say why this receipt is being revoked (at least 3 characters).");
      return;
    }
    Alert.alert("Revoke this receipt?", "Revoking marks this receipt void. You can send a new one later.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Revoke",
        style: "destructive",
        onPress: () =>
          void run(async () => {
            await revoke({ receiptId, reason: trimmed });
            setRevoking(false);
            setRevokeReason("");
          }, "Couldn't revoke receipt"),
      },
    ]);
  }

  return (
    <>
      <Stack.Screen options={{ title: isSale ? "Sale receipt" : "Receipt", headerLargeTitle: false }} />
      <FormScreen>
        <Section>
          <Column spacing={6}>
            <Text textStyle={{ fontSize: 22, fontWeight: "bold", color: theme.text }}>{`${RECEIPT_KIND_LABELS[kind]} ${r.reference}`}</Text>
            <Row spacing={8} alignment="center">
              <Pill label={r.changes.length ? "Items changed" : status.label} color={tone} />
              {isSale ? <Pill label="Sale" color={theme.tint} /> : null}
              <Text textStyle={{ color: theme.secondaryText }}>{`${isSale ? "Buyer:" : "For"} ${r.recipientName}`}</Text>
            </Row>
          </Column>
        </Section>
        {!r.verification.intact ? (
          <Section>
            <NavRow icon="shield" iconColor={theme.danger} title="This receipt no longer matches its fingerprint. Reissue it below." />
          </Section>
        ) : null}
        {r.canSignInPerson ? (
          <Section>
            <PrimaryButton label="Sign on this device" onPress={() => router.push({ pathname: "/sign-receipt/[id]", params: { id: receiptId, mode: "inPerson" } })} />
            <SectionFooter>
              <Note>{`Hand this device to ${r.recipientName}. You are recorded as the witness${r.email.to ? `, and a signed copy goes to ${r.email.to}` : ""}.`}</Note>
            </SectionFooter>
          </Section>
        ) : r.canSign ? (
          <Section>
            <PrimaryButton label="Sign this receipt" onPress={() => router.push({ pathname: "/sign-receipt/[id]", params: { id: receiptId, mode: "own" } })} />
          </Section>
        ) : null}
        {r.canDownload || r.canSendCopy ? (
          <Section>
            {r.canDownload ? (
              <ActionRow
                icon="download"
                label="Download PDF"
                onPress={() =>
                  void run(async () => {
                    const file = await download({ receiptId });
                    const out = new File(Paths.cache, file.filename);
                    if (out.exists) out.delete();
                    out.create();
                    out.write(file.base64, { encoding: "base64" });
                    await Sharing.shareAsync(out.uri, { mimeType: "application/pdf", dialogTitle: file.filename, UTI: "com.adobe.pdf" });
                  }, "Couldn't open the PDF")
                }
              />
            ) : null}
            {r.canSendCopy ? <ActionRow icon="mail" label="Send a copy" onPress={() => router.push({ pathname: "/send-receipt-copy", params: { receiptId, reference: r.reference } })} /> : null}
            <SectionFooter>
              <Note>The signed PDF opens in the share sheet, where you can print it or save it to Files.</Note>
            </SectionFooter>
          </Section>
        ) : null}
        <Section>
          <ActionRow
            icon="print"
            label="Print paper form"
            onPress={() =>
              void run(async () => {
                const rowsHtml = (r.lines as Array<{ kind: string; name: string; assetTag?: string; sku?: string; serial?: string | null; quantity: number; unit?: string }>)
                  .map((l) => {
                    const code = l.assetTag ?? l.sku ?? "—";
                    const qty = l.kind === "stock" ? `${l.quantity} ${l.unit ?? ""}`.trim() : String(l.quantity);
                    return `<tr><td>${escapeLabelText(code)}</td><td>${escapeLabelText(l.name)}</td><td>${escapeLabelText(l.serial ?? "—")}</td><td>${escapeLabelText(qty)}</td></tr>`;
                  })
                  .join("");
                const html = `<!doctype html><html><head><meta charset="utf-8"><style>
                  body{font-family:-apple-system,Helvetica,sans-serif;padding:32px;color:#111}
                  h1{margin:0 0 4px;font-size:20px}
                  .meta{color:#555;font-size:13px;margin-bottom:20px}
                  table{width:100%;border-collapse:collapse;margin:16px 0}
                  th,td{border-bottom:1px solid #ddd;padding:8px 6px;text-align:left;font-size:13px}
                  .sig{margin-top:40px;display:flex;gap:40px}
                  .line{flex:1;border-top:1px solid #111;padding-top:6px;font-size:12px;color:#444}
                </style></head><body>
                  <h1>${escapeLabelText(RECEIPT_KIND_LABELS[kind])} ${escapeLabelText(r.reference)}</h1>
                  <div class="meta">Recipient: ${escapeLabelText(r.recipientName)} · Status: ${escapeLabelText(r.status)}</div>
                  ${r.printable.intro ? `<p>${escapeLabelText(r.printable.intro)}</p>` : ""}
                  ${r.note ? `<p>${escapeLabelText(r.note)}</p>` : ""}
                  <table><thead><tr><th>Code</th><th>Item</th><th>Serial</th><th>Qty</th></tr></thead><tbody>${rowsHtml}</tbody></table>
                  <p style="font-size:12px;color:#333">${escapeLabelText(r.printable.statement)}</p>
                  <div class="sig">
                    <div class="line">Recipient signature (${escapeLabelText(r.signerName ?? r.recipientName)})</div>
                    <div class="line">Date (${r.signedAt ? escapeLabelText(formatDateTime(r.signedAt)) : ""})</div>
                  </div>
                </body></html>`;
                await Print.printAsync({ html });
              }, "Couldn't print form")
            }
          />
        </Section>
        <ReceiptItems lines={r.lines as never} changes={r.changes} note={r.note} />
        {r.extraCopies.length ? (
          <Section title="Copies sent">
            {r.extraCopies.map((copy) => (
              <NavRow
                key={copy.requestedAt}
                title={copy.name ? `${copy.name} · ${copy.to}` : copy.to}
                subtitle={`${formatDateTime(copy.requestedAt)}${copy.byName ? ` by ${copy.byName}` : ""}`}
                value={deliveryLabel(copy.delivery)}
              />
            ))}
          </Section>
        ) : null}
        {r.signedAt ? (
          <Section title="Signature">
            <InfoRow label="Signed as" value={r.signerName ?? r.recipientName} />
            <InfoRow label="When" value={formatDateTime(r.signedAt)} />
            {howSigned(r) ? <InfoRow label="How" value={howSigned(r)} /> : null}
            {r.signatureStrokes && r.signatureStrokes.length > 0 ? (
              <RNHostView matchContents>
                <View style={{ backgroundColor: theme.fill, borderRadius: 12, padding: 12, alignItems: "center" }}>
                  <Svg width={280} height={90} viewBox="0 0 400 128">
                    {r.signatureStrokes.map((stroke, idx) => {
                      if (!stroke.points?.length) return null;
                      const d = stroke.points
                        .map((pt, i) => `${i === 0 ? "M" : "L"} ${(pt.x * 400).toFixed(1)} ${(pt.y * 128).toFixed(1)}`)
                        .join(" ");
                      return (
                        <Path
                          key={idx}
                          d={d}
                          stroke={theme.text}
                          strokeWidth={2.5}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          fill="none"
                        />
                      );
                    })}
                  </Svg>
                </View>
              </RNHostView>
            ) : null}
            {r.signedCopy.to ? <InfoRow label="Signed copy" value={`${r.signedCopy.to} · ${deliveryLabel(r.signedCopy.delivery)}`} /> : null}
            {r.canResendSignedCopy ? (
              <ActionRow
                icon="mail"
                label="Resend their copy"
                onPress={() =>
                  void run(async () => {
                    await resend({ receiptId });
                    Alert.alert("The signed copy is on its way.");
                  })
                }
              />
            ) : null}
          </Section>
        ) : null}
        {r.declineReason ? (
          <Section title="Declined">
            <Note>{r.declineReason}</Note>
          </Section>
        ) : null}
        {r.canResendEmail || r.canManage || r.canDelete ? (
          <Section>
            {r.canResendEmail ? (
              <ActionRow
                icon="mail"
                label="Resend signing link"
                disabled={busy}
                onPress={() =>
                  void run(async () => {
                    await resendEmail({ receiptId });
                    Alert.alert("Signing link sent.");
                  }, "Couldn't resend link")
                }
              />
            ) : null}
            {r.canManage && r.status !== "revoked" && r.status !== "superseded" ? (
              <ActionRow
                icon="refresh"
                label="Reissue receipt"
                disabled={busy}
                onPress={() =>
                  Alert.alert(
                    "Reissue this receipt?",
                    "Creates a fresh pending receipt with current items and marks this receipt superseded.",
                    [
                      { text: "Cancel", style: "cancel" },
                      {
                        text: "Reissue",
                        onPress: () =>
                          void run(async () => {
                            const created = await reissue({ receiptId });
                            router.replace(routes.receipt(created.receiptId));
                          }, "Couldn't reissue receipt"),
                      },
                    ],
                  )
                }
              />
            ) : null}
            {r.canManage && (r.status === "pending" || r.status === "signed") ? (
              revoking ? (
                <>
                  <Field
                    label="Reason"
                    placeholder="Why is this receipt revoked?"
                    defaultValue={revokeReason}
                    onChangeText={setRevokeReason}
                  />
                  <ActionRow icon="cancel" label="Confirm revoke" destructive disabled={busy} onPress={submitRevoke} />
                  <ActionRow
                    label="Cancel"
                    onPress={() => {
                      setRevoking(false);
                      setRevokeReason("");
                    }}
                  />
                </>
              ) : (
                <ActionRow icon="cancel" label="Revoke receipt" destructive onPress={() => setRevoking(true)} />
              )
            ) : null}
            {r.canDelete ? (
              <ActionRow
                icon="trash"
                label="Delete receipt permanently"
                destructive
                disabled={busy}
                onPress={() => setDeleteOpen(true)}
              />
            ) : null}
          </Section>
        ) : null}
        <Section>
          <InfoRow label="Requested" value={`${formatDateTime(r.requestedAt)}${r.requestedByName ? ` by ${r.requestedByName}` : ""}`} />
        </Section>
      </FormScreen>
      <PromptModal
        visible={deleteOpen}
        title="Delete receipt permanently?"
        message="Enter a reason for the audit log (at least 3 characters). Its emailed signing link stops working."
        placeholder="Reason for deleting"
        confirmLabel="Delete"
        destructive
        onCancel={() => setDeleteOpen(false)}
        onConfirm={(reason) => {
          const trimmed = reason.trim();
          if (trimmed.length < 3) {
            Alert.alert("Reason required", "Enter at least 3 characters.");
            return;
          }
          setDeleteOpen(false);
          void run(async () => {
            await removeReceipt({ receiptId, reason: trimmed });
            router.back();
          }, "Couldn't delete receipt");
        }}
      />
    </>
  );
}
