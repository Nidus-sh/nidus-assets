import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Picker, Row, Switch } from "@expo/ui";
import { useConvex } from "convex/react";
import * as Crypto from "expo-crypto";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Alert } from "react-native";
import { LocationPicker, ProjectPicker, type Recipient, RecipientSearch } from "~/components/pickers";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, Loading, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { whole } from "~/lib/format";
import { pickCode } from "~/lib/scan-bus";
import { useSession } from "~/lib/session";

type MovementType = "receipt" | "issue" | "return" | "transfer" | "adjustment";
const LABELS: Record<MovementType, string> = {
  receipt: "Receive",
  issue: "Issue",
  return: "Return",
  transfer: "Transfer",
  adjustment: "Adjust",
};
/** Most units one issue can turn into assets (stock.ts ISSUE_AS_ASSETS_MAX). */
const ISSUE_AS_ASSETS_MAX = 25;
type Unit = { assetTag: string; serial: string; tagEdited: boolean };

const needsFrom = (type: MovementType) => type === "issue" || type === "transfer";
const needsTo = (type: MovementType) => type !== "issue";

/** Receive, issue (optionally as assets), return, transfer or adjust one stock item. */
export default function StockMoveSheet() {
  const params = useLocalSearchParams<{ id: string; type?: MovementType }>();
  const stockItemId = params.id as Id<"stockItems">;
  const router = useRouter();
  const convex = useConvex();
  const { has } = useSession();
  const stock = useLive(api.stock.get, { stockItemId });
  const move = useMutation(api.stock.move);
  const confirmTransfer = useMutation(api.stock.confirmTransfer);

  const [type, setType] = useState<MovementType>(params.type ?? "receipt");
  const [quantityText, setQuantityText] = useState("1");
  const [arrivedText, setArrivedText] = useState("1");
  const [fromId, setFromId] = useState<string | null>(null);
  const [toId, setToId] = useState<string | null>(null);
  const [issuedToLocationId, setIssuedToLocationId] = useState<string | null>(null);
  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const [requestReceipt, setRequestReceipt] = useState(false);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [asAssets, setAsAssets] = useState(true);
  const [units, setUnits] = useState<Unit[]>([]);
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idempotencyKey = useMemo(() => `app-${Crypto.randomUUID()}`, [type]);

  const item = stock.data;
  const quantity = Number.parseInt(quantityText, 10) || 0;
  const arrived = Number.parseInt(arrivedText, 10);
  const offersIssueAsAssets = !!item?.tracksAsAssets && !!item?.canIssueAsAssets;
  const issuingAsAssets = type === "issue" && offersIssueAsAssets && asAssets;
  const validCount = quantity >= 1 && quantity <= ISSUE_AS_ASSETS_MAX;

  // Defaults: take from the location with the most on hand; a single location is also the destination.
  useEffect(() => {
    if (!item) return;
    if (!fromId) setFromId([...item.balances].sort((a, b) => b.quantity - a.quantity)[0]?.locationId ?? null);
    if (!toId && item.balances.length === 1) setToId(item.balances[0].locationId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id]);

  // One row per unit while issuing as assets, with suggested tags for rows nobody edited.
  useEffect(() => {
    if (!issuingAsAssets || !validCount) return;
    let cancelled = false;
    const resize = (suggestions: string[]) =>
      setUnits((rows) =>
        Array.from({ length: quantity }, (_, index) => {
          const row = rows[index] ?? { assetTag: "", serial: "", tagEdited: false };
          return !row.tagEdited && suggestions[index] ? { ...row, assetTag: suggestions[index] } : row;
        }),
      );
    resize([]);
    void convex
      .query(api.stock.suggestAssetTags, { stockItemId, count: quantity })
      .then((tags) => {
        if (!cancelled) {
          resize(tags);
          setFormKey((key) => key + 1);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issuingAsAssets, quantity]);

  if (!item) return <Loading />;

  const unitsComplete = validCount && units.length === quantity && units.every((unit) => unit.assetTag.trim());
  const valid =
    (!needsFrom(type) || fromId != null) &&
    (!needsTo(type) || toId != null) &&
    quantity !== 0 &&
    (type === "adjustment" || quantity > 0) &&
    !(type === "transfer" && fromId === toId) &&
    (!issuingAsAssets || (recipient != null && unitsComplete));

  async function scanUnit(index: number, tag: boolean) {
    const code = await pickCode(router, tag ? "Scan asset tag" : "Scan serial");
    if (!code) return;
    setUnits((rows) => rows.map((row, i) => (i === index ? (tag ? { ...row, assetTag: code, tagEdited: true } : { ...row, serial: code }) : row)));
    setFormKey((key) => key + 1);
  }

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      if (type === "transfer" && fromId && toId) {
        const result = await confirmTransfer({
          stockItemId,
          fromLocationId: fromId as Id<"locations">,
          toLocationId: toId as Id<"locations">,
          expectedQuantity: quantity,
          actualQuantity: Number.isFinite(arrived) ? arrived : quantity,
          idempotencyKey,
          reason: reason.trim() || undefined,
        });
        const note = !result.applied
          ? "On-hand was not changed. The shortfall is in the discrepancy list."
          : result.discrepancyId
            ? "The quantity difference is in the discrepancy list."
            : null;
        if (note) Alert.alert("Transfer recorded", note, [{ text: "OK", onPress: () => router.back() }]);
        else router.back();
        return;
      }
      await move({
        stockItemId,
        movementType: type,
        quantity,
        fromLocationId: (needsFrom(type) ? fromId : null) as Id<"locations"> | undefined,
        toLocationId: (needsTo(type) ? toId : null) as Id<"locations"> | undefined,
        reason: reason.trim() || undefined,
        idempotencyKey,
        recipientUserId: (type === "issue" ? recipient?.userId : null) as Id<"users"> | undefined,
        recipientPersonId: (type === "issue" && !recipient?.userId ? recipient?.personId : null) as Id<"directoryPeople"> | undefined,
        issuedToLocationId: (type === "issue" ? issuedToLocationId : null) as Id<"locations"> | undefined,
        projectId: (type === "issue" ? projectId : null) as Id<"projects"> | undefined,
        requestReceipt: type === "issue" && recipient && requestReceipt ? true : undefined,
        asAssets: issuingAsAssets
          ? units.map((unit) => ({ assetTag: unit.assetTag.trim(), serial: unit.serial.trim() || undefined }))
          : undefined,
      });
      router.back();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  const sources = item.balances.filter((balance) => balance.quantity > 0);

  return (
    <>
      <SheetHeader title={item.name} confirm="Save" busy={busy} disabled={!valid} onConfirm={() => void submit()} />
      <FormScreen key={formKey}>
        <Section>
          <Picker selectedValue={type} onValueChange={(value) => setType(value as MovementType)}>
            {(Object.keys(LABELS) as MovementType[]).map((value) => (
              <Picker.Item key={value} label={LABELS[value]} value={value} />
            ))}
          </Picker>
          <Field
            label={type === "transfer" ? "Expected" : "Quantity"}
            defaultValue={quantityText}
            onChangeText={(text) => {
              if (arrivedText === quantityText) setArrivedText(text);
              setQuantityText(text);
            }}
            keyboardType={type === "adjustment" ? "numbers-and-punctuation" : "number-pad"}
          />
          {type === "transfer" ? <Field label="Arrived" defaultValue={arrivedText} onChangeText={setArrivedText} keyboardType="number-pad" /> : null}
          {type === "adjustment" || type === "transfer" ? (
            <SectionFooter>
              <Note>
                {type === "adjustment"
                  ? "Use a negative number to remove stock."
                  : "The arrived quantity is what moves. A difference from the expected quantity goes to the discrepancy list."}
              </Note>
            </SectionFooter>
          ) : null}
        </Section>

        <Section>
          {needsFrom(type) ? (
            <Picker selectedValue={fromId ?? ""} onValueChange={(value) => setFromId(value ? String(value) : null)}>
              <Picker.Item label="From: choose…" value="" />
              {sources.map((balance) => (
                <Picker.Item key={balance.locationId} label={`From: ${balance.locationName ?? "Unknown"} (${whole(balance.quantity)})`} value={balance.locationId} />
              ))}
            </Picker>
          ) : null}
          {needsTo(type) ? (
            <LocationPicker value={toId} onChange={setToId} noneLabel={type === "transfer" ? "To: choose…" : "Location: choose…"} />
          ) : null}
          <Field placeholder="Reason" multiline onChangeText={setReason} />
        </Section>

        {type === "issue" ? (
          <Section title={`Given to${issuingAsAssets ? " (required)" : " (optional)"}`}>
            <RecipientSearch selected={recipient} onSelect={setRecipient} />
            {recipient && has("receipts") ? (
              <Switch label="Ask them to sign a receipt" value={requestReceipt} onValueChange={setRequestReceipt} />
            ) : null}
            <LocationPicker
              value={issuedToLocationId}
              onChange={setIssuedToLocationId}
              noneLabel="Used at location (optional)"
            />
            {has("projects") ? <ProjectPicker value={projectId} onChange={setProjectId} /> : null}
          </Section>
        ) : null}

        {type === "issue" && offersIssueAsAssets ? (
          <Section title="Assets">
            <Switch label="Create an asset for each unit" value={asAssets} onValueChange={setAsAssets} />
            {asAssets && validCount
              ? units.map((unit, index) => (
                  <Row key={index} spacing={6} alignment="center">
                    <Field
                      placeholder="Asset tag"
                      defaultValue={unit.assetTag}
                      autoCapitalize="characters"
                      autoCorrect={false}
                      onChangeText={(text) => setUnits((rows) => rows.map((row, i) => (i === index ? { ...row, assetTag: text, tagEdited: true } : row)))}
                    />
                    <Field
                      placeholder="Serial"
                      defaultValue={unit.serial}
                      autoCapitalize="characters"
                      autoCorrect={false}
                      onChangeText={(text) => setUnits((rows) => rows.map((row, i) => (i === index ? { ...row, serial: text } : row)))}
                    />
                    <ActionRow icon="qr" label="" onPress={() => void scanUnit(index, true)} />
                    <ActionRow icon="scan" label="" onPress={() => void scanUnit(index, false)} />
                  </Row>
                ))
              : null}
            <SectionFooter>
              <Note>
                {asAssets && !validCount
                  ? `Issue 1 to ${ISSUE_AS_ASSETS_MAX} units at a time as assets.`
                  : asAssets
                    ? "Each unit becomes an asset assigned to them. Add the serial so discovery links the device automatically. To hand over an asset you already have, type or scan its tag or serial in that row."
                    : "Only the quantity changes."}
              </Note>
            </SectionFooter>
          </Section>
        ) : null}
        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
