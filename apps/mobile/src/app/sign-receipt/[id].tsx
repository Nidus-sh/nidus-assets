import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { RECEIPT_KIND_LABELS, RECEIPT_LEGAL_NOTE, WIPE_METHOD_LABELS, type ReceiptKind, type WipeMethod } from "@itam/shared";
import { Host } from "@expo/ui";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { type ReactNode, useEffect, useState } from "react";
import { ActivityIndicator, Alert, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PromptModal } from "~/components/prompt-modal";
import { HeaderTextButton } from "~/components/sheet";
import { type Point, SignaturePad, strokesJson } from "~/components/signature-pad";
import { Glyph, Loading, Message } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { formatDay, formatMoney } from "~/lib/format";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

/** The readable column the whole page sits in, centered on wide windows. */
const COLUMN = 640;

type Line = {
  kind: string;
  name: string;
  assetTag?: string;
  sku?: string;
  serial?: string | null;
  quantity: number;
  unit?: string;
  unitCostMinor?: number | null;
  currency?: string | null;
  soldDay?: string;
  wipeMethod?: WipeMethod;
  wipeConfirmedAt?: number | null;
  wipeCertificateRef?: string | null;
};

const lineCode = (line: Line) => line.assetTag ?? line.sku ?? "";
const quantityText = (line: Line) =>
  line.kind === "sale"
    ? line.unitCostMinor != null
      ? formatMoney(line.unitCostMinor, line.currency ?? "USD")
      : "—"
    : line.kind === "stock"
      ? `${Math.round(line.quantity).toLocaleString()} ${line.unit ?? ""}`.trim()
      : `× ${Math.round(line.quantity).toLocaleString()}`;

/** The person signs (or declines) on this device: in person with IT as witness, or for their own receipt. */
export default function SignReceiptScreen() {
  const { id, mode } = useLocalSearchParams<{ id: string; mode: "inPerson" | "own" }>();
  const receiptId = id as Id<"staffReceipts">;
  const router = useRouter();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { access } = useSession();
  const receipt = useLive(api.receipts.get, { receiptId });
  const signInPerson = useMutation(api.receipts.signInPerson);
  const signOwn = useMutation(api.receipts.sign);
  const declineInPerson = useMutation(api.receipts.declineInPerson);
  const declineOwn = useMutation(api.receipts.decline);
  const [name, setName] = useState<string | null>(null);
  const [strokes, setStrokes] = useState<Point[][]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ kind: "signed"; copyTo: string | null } | { kind: "declined" } | null>(null);
  const [padKey, setPadKey] = useState(0);
  const [signing, setSigning] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const witness = access?.user?.displayName ?? "IT";
  const inPerson = mode === "inPerson";
  const r = receipt.data;
  useEffect(() => {
    if (r && name == null) setName(r.recipientName);
  }, [r, name]);

  if (receipt.status === "loading") return <Loading />;
  if (receipt.status === "error") return <Message icon="warning" title="Couldn't load" message={receipt.error} />;
  if (!r) return <Message icon="signature" title="This receipt was not found." />;
  if (!outcome && inPerson && !r.canSignInPerson) {
    return (
      <Message
        icon="signature"
        title="Can't sign here"
        message={
          r.viewerIsRecipient
            ? "This is your own receipt. Someone else in IT has to hand you their device."
            : r.status !== "pending"
              ? "This receipt is no longer waiting for a signature."
              : "Some items changed. Reissue the receipt on the web first."
        }
        actionLabel="Close"
        onAction={() => router.back()}
      />
    );
  }

  const first = r.recipientName.split(" ")[0] || r.recipientName;

  if (outcome) {
    const signed = outcome.kind === "signed";
    return (
      <>
        <Stack.Screen options={{ title: "", headerLeft: () => null, gestureEnabled: false }} />
        <View style={[styles.done, { backgroundColor: theme.sheetBackground, paddingBottom: insets.bottom + 24 }]}>
          <View style={styles.doneBody}>
            <View style={[styles.doneBadge, { backgroundColor: signed ? `${theme.success}26` : theme.fill }]}>
              <Host matchContents>
                <Glyph name={signed ? "checkCircle" : "cancel"} size={44} color={signed ? theme.success : theme.secondaryText} />
              </Host>
            </View>
            <Text style={[styles.doneTitle, { color: theme.text }]}>{signed ? `Thanks, ${first}. You're all set.` : "Thanks. IT has been told."}</Text>
            {signed ? (
              <Text style={[styles.doneText, { color: theme.secondaryText }]}>
                {outcome.copyTo
                  ? `A signed copy (PDF) is on its way to ${outcome.copyTo}.`
                  : inPerson
                    ? "There is no email address on file, so IT can share the receipt with you."
                    : "Your signature is saved with the receipt."}
              </Text>
            ) : (
              <Text style={[styles.doneText, { color: theme.secondaryText }]}>Nothing was signed. IT can correct the receipt and ask again.</Text>
            )}
            {inPerson ? (
              <View style={[styles.handBack, { backgroundColor: raised(theme) }]}>
                <Host matchContents>
                  <Glyph name="share" size={18} color={theme.tint} />
                </Host>
                <Text style={[styles.handBackText, { color: theme.text }]}>{`Please hand the device back to ${witness}.`}</Text>
              </View>
            ) : null}
          </View>
          <BigButton label="Done" onPress={() => router.back()} />
        </View>
      </>
    );
  }

  const trimmed = (name ?? "").trim();
  const canSign = confirmed && trimmed.length >= 2 && !busy;

  async function sign() {
    setBusy(true);
    setError(null);
    try {
      const args = { receiptId, signerName: trimmed, strokesJson: strokesJson(strokes), confirmed: true as const };
      if (inPerson) {
        const result = await signInPerson(args);
        setOutcome({ kind: "signed", copyTo: (result as { copyEmailedTo?: string | null } | null)?.copyEmailedTo ?? null });
      } else {
        await signOwn(args);
        setOutcome({ kind: "signed", copyTo: r!.email.to ?? null });
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function runDecline(reason?: string) {
    setBusy(true);
    setError(null);
    try {
      if (inPerson) await declineInPerson({ receiptId, reason: reason?.trim() || undefined });
      else await declineOwn({ receiptId, reason: reason?.trim() || undefined });
      setOutcome({ kind: "declined" });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  function decline() {
    if (Platform.OS === "ios" && typeof Alert.prompt === "function") {
      Alert.prompt("What's wrong?", "Nothing is signed. Say what's missing or different, and IT can correct the receipt and ask again.", [
        { text: "Back", style: "cancel" },
        { text: "Decline receipt", style: "destructive", onPress: (reason?: string) => void runDecline(reason) },
      ]);
    } else {
      setDeclineOpen(true);
    }
  }

  const lines = r.lines as Line[];
  const kind: ReceiptKind = r.kind ?? "handoff";
  const isSale = kind === "sale";

  return (
    <>
      <Stack.Screen
        options={{
          title: isSale ? "Sign sale receipt" : "Sign receipt",
          headerLeft: () => <HeaderTextButton label="Cancel" onPress={() => router.back()} />,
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
            {/* Who signs, and who witnesses. */}
            <View style={styles.hero}>
              <Text style={[styles.eyebrow, { color: theme.tint }]}>{`${RECEIPT_KIND_LABELS[kind]} ${r.reference}`}</Text>
              <Text style={[styles.title, { color: theme.text }]}>
                {isSale ? `${first}, please review the sale details and sign.` : `${first}, please check these items and sign.`}
              </Text>
              {inPerson ? (
                <View style={styles.witness}>
                  <Host matchContents>
                    <Glyph name="person" size={15} color={theme.secondaryText} />
                  </Host>
                  <Text style={[styles.witnessText, { color: theme.secondaryText }]}>{`On ${witness}'s device. ${witness} is the witness.`}</Text>
                </View>
              ) : null}
            </View>

            {/* What they are receiving or buying. */}
            <Card
              title={isSale ? "Device being sold" : "What you're receiving"}
              trailing={isSale ? undefined : `${lines.length} ${lines.length === 1 ? "item" : "items"}`}
            >
              {r.printable.intro ? <Text style={[styles.note, { color: theme.secondaryText, borderColor: theme.separator }]}>{r.printable.intro}</Text> : null}
              {r.note ? <Text style={[styles.note, { color: theme.secondaryText, borderColor: theme.separator }]}>{r.note}</Text> : null}
              {lines.map((line, index) => {
                const change = r.changes.find((row) => Math.round(row.index) === index);
                const code = lineCode(line);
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
                      {change ? <Text style={[styles.itemChange, { color: theme.warning }]}>{`Changed: ${change.reason}`}</Text> : null}
                    </View>
                    <Text style={[styles.qty, { color: theme.secondaryText }]}>{quantityText(line)}</Text>
                  </View>
                );
              })}
            </Card>

            {/* Name and signature. */}
            <Card title="Your signature">
              <Text style={[styles.label, { color: theme.secondaryText }]}>Full name</Text>
              <TextInput
                defaultValue={r.recipientName}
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
                      setPadKey((key) => key + 1);
                    }}
                  >
                    <Text style={[styles.clear, { color: theme.tint }]}>Clear</Text>
                  </Pressable>
                ) : null}
              </View>
              <SignaturePad key={padKey} strokes={strokes} onChange={setStrokes} onDrawingChange={setSigning} />
              <Text style={[styles.hint, { color: theme.tertiaryText }]}>Your typed name is your signature. Drawing one is optional.</Text>
            </Card>

            {/* The confirmation, in plain words, then the full statement. */}
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: confirmed }}
              onPress={() => setConfirmed((value) => !value)}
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
                    : "I received every item listed above, and I am signing for myself."}
                </Text>
                <Text style={[styles.legal, { color: theme.secondaryText }]}>
                  {inPerson ? r.inPersonStatement : r.printable.statement}
                </Text>
              </View>
            </Pressable>

            {error ? (
              <View style={[styles.error, { backgroundColor: `${theme.danger}1f` }]}>
                <Text style={{ color: theme.danger, fontSize: 15 }}>{error}</Text>
              </View>
            ) : null}
            {(r.printable.footer ?? (r.printable.hasCustomWording ? null : RECEIPT_LEGAL_NOTE)) ? (
              <Text style={[styles.disclaimer, { color: theme.tertiaryText }]}>
                {r.printable.footer ?? RECEIPT_LEGAL_NOTE}
              </Text>
            ) : null}
          </View>
        </KeyboardAwareScrollView>

        {/* Always in reach: sign, or say something is wrong. */}
        <View
          style={[
            styles.footer,
            { paddingBottom: Math.max(insets.bottom, 12), backgroundColor: theme.sheetBackground, borderTopColor: theme.separator },
          ]}
        >
          <View style={styles.column}>
            <View style={styles.footerRow}>
              <Pressable accessibilityRole="button" disabled={busy} hitSlop={8} onPress={decline} style={styles.wrongButton}>
                <Text style={[styles.wrong, { color: busy ? theme.tertiaryText : theme.danger }]}>Something is wrong</Text>
              </Pressable>
              <View style={{ flex: 1 }}>
                <BigButton
                  label={busy ? "Signing…" : isSale ? "Sign sale receipt" : "Sign receipt"}
                  disabled={!canSign}
                  busy={busy}
                  onPress={() => void sign()}
                />
              </View>
            </View>
          </View>
        </View>
        <PromptModal
          visible={declineOpen}
          title="What's wrong?"
          message="Nothing is signed. Say what's missing or different, and IT can correct the receipt and ask again."
          placeholder="Optional note for IT"
          cancelLabel="Back"
          confirmLabel="Decline receipt"
          destructive
          onCancel={() => setDeclineOpen(false)}
          onConfirm={(reason) => {
            setDeclineOpen(false);
            void runDecline(reason);
          }}
        />
      </View>
    </>
  );
}

/** Content one shade above the sheet: the sheet is already lifted in dark mode. */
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
  witness: { flexDirection: "row", alignItems: "center", gap: 6 },
  witnessText: { fontSize: 15, flexShrink: 1 },
  cardHeader: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", paddingHorizontal: 4 },
  cardTitle: { fontSize: 20, fontWeight: "700" },
  cardTrailing: { fontSize: 15 },
  card: { borderRadius: 20, paddingHorizontal: 16, paddingVertical: 4 },
  note: { fontSize: 15, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  item: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 },
  itemText: { flex: 1, gap: 3 },
  itemName: { fontSize: 17, fontWeight: "600" },
  itemCode: { fontSize: 14, fontVariant: ["tabular-nums"] },
  itemChange: { fontSize: 14 },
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
  handBack: { flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 12, marginTop: 10 },
  handBackText: { fontSize: 16, fontWeight: "600" },
});
