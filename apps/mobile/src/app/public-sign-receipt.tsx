import { api } from "@itam/convex/api";
import { RECEIPT_KIND_LABELS, RECEIPT_LEGAL_NOTE, WIPE_METHOD_LABELS, type ReceiptKind, type WipeMethod } from "@itam/shared";
import { Host } from "@expo/ui";
import { useAction } from "convex/react";
import { File, Paths } from "expo-file-system";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import * as Sharing from "expo-sharing";
import { type ReactNode, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PromptModal } from "~/components/prompt-modal";
import { HeaderTextButton } from "~/components/sheet";
import { type Point, SignaturePad, strokesJson } from "~/components/signature-pad";
import { Glyph, Loading, Message } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { formatDateTime, formatDay, formatMoney } from "~/lib/format";
import { useTheme } from "~/lib/theme";

const COLUMN = 640;

type PublicLine = {
  kind: string;
  code: string;
  name: string;
  serial: string | null;
  quantity: number;
  unit: string | null;
  unitCostMinor: number | null;
  currency: string | null;
  soldDay: string | null;
  wipeMethod: WipeMethod | null;
  wipeConfirmedAt: number | null;
  wipeCertificateRef: string | null;
};

const quantityText = (line: PublicLine) =>
  line.kind === "sale"
    ? line.unitCostMinor != null
      ? formatMoney(line.unitCostMinor, line.currency ?? "USD")
      : "—"
    : line.kind === "stock"
      ? `${Math.round(line.quantity).toLocaleString()} ${line.unit ?? ""}`.trim()
      : `× ${Math.round(line.quantity).toLocaleString()}`;

/**
 * Unauthenticated emailed receipt signing (`/sign-receipt?token=...`).
 * Holding the emailed link is the credential; works whether signed in or signed out.
 */
export default function PublicSignReceiptScreen() {
  const { token } = useLocalSearchParams<{ token?: string }>();
  const cleanToken = token?.trim() ?? "";
  const router = useRouter();
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  const receipt = useLive(api.receipts.byLink, cleanToken ? { token: cleanToken } : "skip");
  const signByLink = useMutation(api.receipts.signByLink);
  const declineByLink = useMutation(api.receipts.declineByLink);
  const downloadPdf = useAction(api.receipts.downloadSignedPdfByLink);

  const [name, setName] = useState<string | null>(null);
  const [strokes, setStrokes] = useState<Point[][]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [declinedDone, setDeclinedDone] = useState(false);
  const [padKey, setPadKey] = useState(0);
  const [signing, setSigning] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);

  useEffect(() => {
    if (receipt.data?.state === "ok" && name === null) {
      setName(receipt.data.recipientName);
    }
  }, [receipt.data, name]);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  if (!cleanToken) {
    return (
      <Message
        icon="signature"
        title="Invalid receipt link"
        message="Open the full signing link from your email."
        actionLabel="Close"
        onAction={close}
      />
    );
  }
  if (receipt.status === "loading" && !receipt.data) return <Loading />;
  if (receipt.status === "error") {
    return <Message icon="warning" title="Couldn't load receipt" message={receipt.error} actionLabel="Close" onAction={close} />;
  }

  const data = receipt.data;
  if (!data || data.state === "invalid") {
    return (
      <Message
        icon="signature"
        title="This link is not valid"
        message="Ask your IT team to send a fresh signing link."
        actionLabel="Close"
        onAction={close}
      />
    );
  }
  if (data.state === "expired") {
    return (
      <Message
        icon="clock"
        title="This link has expired"
        message={`Ask ${data.companyName} IT to send a fresh receipt link.`}
        actionLabel="Close"
        onAction={close}
      />
    );
  }

  async function shareSignedPdf() {
    setDownloading(true);
    setError(null);
    try {
      const file = await downloadPdf({ token: cleanToken });
      const out = new File(Paths.cache, file.filename);
      if (out.exists) out.delete();
      out.create();
      out.write(file.base64, { encoding: "base64" });
      await Sharing.shareAsync(out.uri, {
        mimeType: "application/pdf",
        dialogTitle: file.filename,
        UTI: "com.adobe.pdf",
      });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setDownloading(false);
    }
  }

  const first = data.recipientName.split(" ")[0] || data.recipientName;
  const kind: ReceiptKind = data.kind ?? "handoff";
  const isSale = kind === "sale";

  if (declinedDone || data.status === "declined") {
    return (
      <>
        <Stack.Screen options={{ title: data.companyName, headerLeft: () => null }} />
        <View style={[styles.done, { backgroundColor: theme.sheetBackground, paddingBottom: insets.bottom + 24 }]}>
          <View style={styles.doneBody}>
            <View style={[styles.doneBadge, { backgroundColor: theme.fill }]}>
              <Host matchContents>
                <Glyph name="cancel" size={44} color={theme.secondaryText} />
              </Host>
            </View>
            <Text style={[styles.doneTitle, { color: theme.text }]}>Thanks. IT has been notified.</Text>
            <Text style={[styles.doneText, { color: theme.secondaryText }]}>
              Nothing was signed. IT can update the receipt and send a fresh link.
            </Text>
          </View>
          <BigButton label="Done" onPress={close} />
        </View>
      </>
    );
  }

  if (data.status === "signed") {
    return (
      <>
        <Stack.Screen options={{ title: data.companyName, headerLeft: () => null }} />
        <View style={[styles.done, { backgroundColor: theme.sheetBackground, paddingBottom: insets.bottom + 24 }]}>
          <View style={styles.doneBody}>
            <View style={[styles.doneBadge, { backgroundColor: `${theme.success}26` }]}>
              <Host matchContents>
                <Glyph name="checkCircle" size={44} color={theme.success} />
              </Host>
            </View>
            <Text style={[styles.doneTitle, { color: theme.text }]}>{`Signed — thank you, ${first}.`}</Text>
            <Text style={[styles.doneText, { color: theme.secondaryText }]}>
              {data.signedAt
                ? `Signed as ${data.signerName ?? data.recipientName} on ${formatDateTime(data.signedAt)}.`
                : "Your signature is saved with the receipt."}
            </Text>
            {error ? <Text style={{ color: theme.danger, textAlign: "center" }}>{error}</Text> : null}
          </View>
          <View style={{ gap: 12, width: "100%", maxWidth: COLUMN, alignSelf: "center" }}>
            {data.canDownload ? (
              <BigButton
                label={downloading ? "Preparing PDF…" : "Download signed PDF"}
                busy={downloading}
                disabled={downloading}
                onPress={() => void shareSignedPdf()}
              />
            ) : null}
            <Pressable accessibilityRole="button" onPress={close} style={{ paddingVertical: 12, alignItems: "center" }}>
              <Text style={{ color: theme.tint, fontSize: 17, fontWeight: "600" }}>Done</Text>
            </Pressable>
          </View>
        </View>
      </>
    );
  }

  if (!data.canSign) {
    return (
      <Message
        icon="warning"
        title="Receipt needs to be reissued"
        message={
          data.changed
            ? "Items on this receipt changed since the link was sent. Ask IT to send an updated receipt."
            : "This receipt is no longer waiting for a signature."
        }
        actionLabel="Close"
        onAction={close}
      />
    );
  }

  const trimmed = (name ?? "").trim();
  const canSubmit = confirmed && trimmed.length >= 2 && !busy;
  const lines: PublicLine[] = data.lines;

  async function onSign() {
    setBusy(true);
    setError(null);
    try {
      await signByLink({
        token: cleanToken,
        signerName: trimmed,
        strokesJson: strokesJson(strokes),
        confirmed: true,
      });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onDecline(reason?: string) {
    setBusy(true);
    setError(null);
    try {
      await declineByLink({ token: cleanToken, reason: reason?.trim() || undefined });
      setDeclinedDone(true);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Stack.Screen
        options={{
          title: data.companyName,
          headerLeft: () => <HeaderTextButton label="Close" onPress={close} />,
          gestureEnabled: false,
        }}
      />
      <View style={{ flex: 1, backgroundColor: theme.sheetBackground }}>
        <KeyboardAwareScrollView
          style={{ flex: 1 }}
          bottomOffset={24}
          scrollEnabled={!signing}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.scroll}
          contentInsetAdjustmentBehavior="automatic"
        >
          <View style={styles.column}>
            <View style={styles.hero}>
              <Text style={[styles.eyebrow, { color: theme.tint }]}>{`${data.companyName} · ${RECEIPT_KIND_LABELS[kind]} ${data.reference}`}</Text>
              <Text style={[styles.title, { color: theme.text }]}>
                {isSale ? `${first}, please review the sale details and sign.` : `${first}, please check these items and sign.`}
              </Text>
            </View>

            <Card
              title={isSale ? "Device being sold" : "Items on this receipt"}
              trailing={isSale ? undefined : `${lines.length} ${lines.length === 1 ? "item" : "items"}`}
            >
              {data.printable.intro ? (
                <Text style={[styles.note, { color: theme.secondaryText, borderColor: theme.separator }]}>{data.printable.intro}</Text>
              ) : null}
              {data.note ? (
                <Text style={[styles.note, { color: theme.secondaryText, borderColor: theme.separator }]}>{data.note}</Text>
              ) : null}
              {lines.map((line, index) => {
                const code = line.code;
                const saleMeta =
                  line.kind === "sale"
                    ? [
                        line.soldDay ? `Sold ${formatDay(line.soldDay)}` : null,
                        line.wipeMethod
                          ? `${WIPE_METHOD_LABELS[line.wipeMethod] ?? line.wipeMethod}${line.wipeConfirmedAt ? " (confirmed)" : ""}`
                          : null,
                        line.wipeCertificateRef ? `Cert ${line.wipeCertificateRef}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : null;
                return (
                  <View
                    key={index}
                    style={[styles.item, index > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.separator } : null]}
                  >
                    <View style={styles.itemText}>
                      <Text style={[styles.itemName, { color: theme.text }]} numberOfLines={2}>
                        {line.name}
                      </Text>
                      <Text style={[styles.itemCode, { color: theme.secondaryText }]} numberOfLines={1}>
                        {[code, line.serial ? `SN ${line.serial}` : null].filter(Boolean).join(" · ")}
                      </Text>
                      {saleMeta ? (
                        <Text style={[styles.itemCode, { color: theme.secondaryText }]} numberOfLines={2}>
                          {saleMeta}
                        </Text>
                      ) : null}
                    </View>
                    <Text style={[styles.qty, { color: theme.secondaryText }]}>{quantityText(line)}</Text>
                  </View>
                );
              })}
            </Card>

            <Card title="Your signature">
              <Text style={[styles.label, { color: theme.secondaryText }]}>Full name</Text>
              <TextInput
                defaultValue={data.recipientName}
                onChangeText={setName}
                autoComplete="name"
                textContentType="name"
                autoCapitalize="words"
                autoCorrect={false}
                returnKeyType="done"
                placeholder="Your full name"
                placeholderTextColor={theme.tertiaryText}
                accessibilityLabel="Full name"
                style={[styles.input, { color: theme.text, backgroundColor: theme.fill }]}
              />
              <View style={styles.padHeader}>
                <Text style={[styles.label, { color: theme.secondaryText }]}>Signature</Text>
                {strokes.length ? (
                  <Pressable
                    accessibilityRole="button"
                    hitSlop={10}
                    onPress={() => {
                      setStrokes([]);
                      setPadKey((k) => k + 1);
                    }}
                  >
                    <Text style={[styles.clear, { color: theme.tint }]}>Clear</Text>
                  </Pressable>
                ) : null}
              </View>
              <SignaturePad key={padKey} strokes={strokes} onChange={setStrokes} onDrawingChange={setSigning} />
              <Text style={[styles.hint, { color: theme.tertiaryText }]}>Your typed name is your signature. Drawing one is optional.</Text>
            </Card>

            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: confirmed }}
              onPress={() => setConfirmed((v) => !v)}
              style={({ pressed }) => [
                styles.confirm,
                {
                  backgroundColor: raised(theme),
                  borderColor: confirmed ? theme.tint : "transparent",
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <View
                style={[
                  styles.checkbox,
                  confirmed ? { backgroundColor: theme.tint, borderColor: theme.tint } : { borderColor: theme.tertiaryText },
                ]}
              >
                {confirmed ? (
                  <Host matchContents>
                    <Glyph name="check" size={15} color={theme.onTint} />
                  </Host>
                ) : null}
              </View>
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={[styles.confirmTitle, { color: theme.text }]}>
                  {isSale
                    ? "I confirm this purchase and receipt of the device listed above."
                    : "I confirm the items listed above and am signing for myself."}
                </Text>
                <Text style={[styles.legal, { color: theme.secondaryText }]}>{data.printable.statement}</Text>
              </View>
            </Pressable>

            {error ? (
              <View style={[styles.error, { backgroundColor: `${theme.danger}1f` }]}>
                <Text style={{ color: theme.danger, fontSize: 15 }}>{error}</Text>
              </View>
            ) : null}
            {(data.printable.footer ?? (data.printable.hasCustomWording ? null : RECEIPT_LEGAL_NOTE)) ? (
              <Text style={[styles.disclaimer, { color: theme.tertiaryText }]}>
                {data.printable.footer ?? RECEIPT_LEGAL_NOTE}
              </Text>
            ) : null}
          </View>
        </KeyboardAwareScrollView>

        <View
          style={[
            styles.footer,
            { paddingBottom: Math.max(insets.bottom, 12), backgroundColor: theme.sheetBackground, borderTopColor: theme.separator },
          ]}
        >
          <View style={styles.column}>
            <View style={styles.footerRow}>
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                hitSlop={8}
                onPress={() => setDeclineOpen(true)}
                style={styles.wrongButton}
              >
                <Text style={[styles.wrong, { color: busy ? theme.tertiaryText : theme.danger }]}>Something is wrong</Text>
              </Pressable>
              <View style={{ flex: 1 }}>
                <BigButton
                  label={busy ? "Signing…" : isSale ? "Sign sale receipt" : "Sign receipt"}
                  disabled={!canSubmit}
                  busy={busy}
                  onPress={() => void onSign()}
                />
              </View>
            </View>
          </View>
        </View>

        <PromptModal
          visible={declineOpen}
          title="What's wrong?"
          message="Nothing is signed. Say what's missing or different, and IT can correct the receipt and send a new link."
          placeholder="Optional note for IT"
          cancelLabel="Back"
          confirmLabel="Decline receipt"
          destructive
          onCancel={() => setDeclineOpen(false)}
          onConfirm={(reason) => {
            setDeclineOpen(false);
            void onDecline(reason);
          }}
        />
      </View>
    </>
  );
}

function raised(theme: ReturnType<typeof useTheme>) {
  return theme.dark ? "#2c2c2e" : "#ffffff";
}

function Card({ title, trailing, children }: { title: string; trailing?: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 8 }}>
      <View style={styles.cardHeader}>
        <Text style={[styles.cardTitle, { color: theme.text }]} accessibilityRole="header">
          {title}
        </Text>
        {trailing ? <Text style={[styles.cardTrailing, { color: theme.secondaryText }]}>{trailing}</Text> : null}
      </View>
      <View style={[styles.card, { backgroundColor: raised(theme) }]}>{children}</View>
    </View>
  );
}

function BigButton({ label, onPress, disabled, busy }: { label: string; onPress: () => void; disabled?: boolean; busy?: boolean }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.bigButton,
        { backgroundColor: disabled && !busy ? theme.fill : theme.tint, opacity: pressed ? 0.85 : 1 },
      ]}
    >
      {busy ? <ActivityIndicator color={theme.onTint} /> : null}
      <Text style={[styles.bigButtonLabel, { color: disabled && !busy ? theme.tertiaryText : theme.onTint }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 32, alignItems: "center" },
  column: { width: "100%", maxWidth: COLUMN, gap: 24, alignSelf: "center" },
  hero: { gap: 8, paddingTop: 4 },
  eyebrow: { fontSize: 13, fontWeight: "600", letterSpacing: 0.3, textTransform: "uppercase" },
  title: { fontSize: 28, fontWeight: "700", lineHeight: 34 },
  cardHeader: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", paddingHorizontal: 4 },
  cardTitle: { fontSize: 20, fontWeight: "700" },
  cardTrailing: { fontSize: 15 },
  card: { borderRadius: 20, paddingHorizontal: 16, paddingVertical: 4 },
  note: { fontSize: 15, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  item: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 },
  itemText: { flex: 1, gap: 3 },
  itemName: { fontSize: 17, fontWeight: "600" },
  itemCode: { fontSize: 14, fontVariant: ["tabular-nums"] },
  qty: { fontSize: 17, fontVariant: ["tabular-nums"] },
  label: { fontSize: 13, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.3, paddingTop: 12, paddingBottom: 6 },
  input: { fontSize: 20, fontWeight: "500", borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12 },
  padHeader: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", paddingTop: 8 },
  clear: { fontSize: 15, fontWeight: "600", paddingBottom: 6 },
  hint: { fontSize: 13, paddingTop: 8, paddingBottom: 12 },
  confirm: { flexDirection: "row", gap: 14, borderRadius: 20, padding: 16, borderWidth: 2 },
  checkbox: { width: 26, height: 26, borderRadius: 13, borderWidth: 2, alignItems: "center", justifyContent: "center", marginTop: 1 },
  confirmTitle: { fontSize: 17, fontWeight: "600", lineHeight: 22 },
  legal: { fontSize: 13, lineHeight: 18 },
  error: { borderRadius: 14, padding: 14 },
  footer: { paddingHorizontal: 20, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  footerRow: { flexDirection: "row", alignItems: "center", gap: 16 },
  wrongButton: { paddingHorizontal: 4, paddingVertical: 12 },
  wrong: { fontSize: 16, fontWeight: "600" },
  disclaimer: { fontSize: 12, textAlign: "center" },
  bigButton: { height: 50, borderRadius: 25, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  bigButtonLabel: { fontSize: 17, fontWeight: "700" },
  done: { flex: 1, paddingHorizontal: 24, justifyContent: "space-between" },
  doneBody: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, maxWidth: COLUMN, alignSelf: "center" },
  doneBadge: { width: 88, height: 88, borderRadius: 44, alignItems: "center", justifyContent: "center", marginBottom: 6 },
  doneTitle: { fontSize: 26, fontWeight: "700", textAlign: "center" },
  doneText: { fontSize: 17, textAlign: "center", lineHeight: 23 },
});
