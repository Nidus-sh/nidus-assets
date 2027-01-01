import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Picker, Row, Switch } from "@expo/ui";
import { useConvex } from "convex/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { type Recipient, RecipientSearch } from "~/components/pickers";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { pickCode } from "~/lib/scan-bus";
import { useSession } from "~/lib/session";

type CartAsset = { id: Id<"assets">; tag: string; name: string };
type CartStock = {
  key: string;
  stockItemId: Id<"stockItems">;
  name: string;
  sku: string;
  fromLocationId: Id<"locations">;
  locationName: string;
  quantity: number;
};

export default function CheckoutCartSheet() {
  const params = useLocalSearchParams<{ userId?: string; personId?: string }>();
  const router = useRouter();
  const convex = useConvex();
  const { can } = useSession();

  const checkout = useMutation(api.receipts.checkout);
  const prefillAccount = useLive(
    api.people.get,
    params.userId ? { userId: params.userId as Id<"users"> } : "skip",
  );
  const prefillDirectory = useLive(
    api.directory.getPerson,
    !params.userId && params.personId ? { personId: params.personId as Id<"directoryPeople"> } : "skip",
  );
  const stockCatalog = useLive(api.stock.list, can("inventory.read") ? {} : "skip");

  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const [assets, setAssets] = useState<CartAsset[]>([]);
  const [stockLines, setStockLines] = useState<CartStock[]>([]);

  const [assetCode, setAssetCode] = useState("");
  const [assetKey, setAssetKey] = useState(0);

  const [pickedStockId, setPickedStockId] = useState<string>("");
  const [pickedLocId, setPickedLocId] = useState<string>("");
  const [stockQty, setStockQty] = useState("1");

  const [note, setNote] = useState("");
  const [signInPerson, setSignInPerson] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedStockDetail = useLive(
    api.stock.get,
    pickedStockId ? { stockItemId: pickedStockId as Id<"stockItems"> } : "skip",
  );

  useEffect(() => {
    if (recipient) return;
    if (prefillAccount.data?.person) {
      const p = prefillAccount.data.person;
      setRecipient({
        key: `u:${p.id}`,
        userId: p.id,
        personId: null,
        displayName: p.displayName,
        email: p.email ?? p.userPrincipalName ?? null,
        detail: p.jobTitle ?? null,
        directoryOnly: false,
      });
    } else if (prefillDirectory.data?.person) {
      const p = prefillDirectory.data.person;
      setRecipient({
        key: `p:${p.id}`,
        userId: p.userId ?? null,
        personId: p.id,
        displayName: p.displayName,
        email: p.mail ?? p.userPrincipalName ?? null,
        detail: p.jobTitle ?? null,
        directoryOnly: !p.userId,
      });
    }
  }, [prefillAccount.data, prefillDirectory.data, recipient]);

  useEffect(() => {
    const balances = (selectedStockDetail.data?.balances ?? []).filter((b) => b.quantity > 0);
    if (balances.length > 0 && !balances.some((b) => b.locationId === pickedLocId)) {
      setPickedLocId(balances[0]!.locationId);
    }
  }, [selectedStockDetail.data, pickedLocId]);

  async function addAssetCode(codeRaw: string) {
    const code = codeRaw.trim();
    if (!code) return;
    setError(null);
    try {
      const identified = await convex.query(api.scan.identify, { code });
      const hit = identified.matches.find((m) => m.kind === "asset");
      if (!hit || hit.kind !== "asset") {
        setError(`No asset matches “${code}”.`);
        return;
      }
      if (assets.some((a) => a.id === hit.assetId)) {
        setAssetCode("");
        setAssetKey((k) => k + 1);
        return;
      }
      const full = await convex.query(api.assets.get, { assetId: hit.assetId });
      if (full.assigneeName || full.status === "assigned") {
        setError(`${full.assetTag} is already assigned to ${full.assigneeName ?? "someone"}.`);
        return;
      }
      setAssets((prev) => [...prev, { id: full.id, tag: full.assetTag, name: full.name }]);
      setAssetCode("");
      setAssetKey((k) => k + 1);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  function addStockLine() {
    setError(null);
    const detail = selectedStockDetail.data;
    if (!detail || !pickedLocId) return;
    const balance = detail.balances.find((b) => b.locationId === pickedLocId);
    const qty = Math.floor(Number(stockQty.trim()));
    if (!balance || !Number.isFinite(qty) || qty < 1) {
      setError("Enter a whole quantity of at least 1.");
      return;
    }
    if (qty > balance.quantity) {
      setError(`Only ${whole(balance.quantity)} on hand at ${balance.locationName ?? "that location"}.`);
      return;
    }
    const key = `${detail.id}:${pickedLocId}`;
    setStockLines((prev) => {
      const existing = prev.find((s) => s.key === key);
      if (existing) {
        return prev.map((s) => (s.key === key ? { ...s, quantity: s.quantity + qty } : s));
      }
      return [
        ...prev,
        {
          key,
          stockItemId: detail.id,
          name: detail.name,
          sku: detail.sku,
          fromLocationId: pickedLocId as Id<"locations">,
          locationName: balance.locationName ?? "Location",
          quantity: qty,
        },
      ];
    });
    setPickedStockId("");
    setPickedLocId("");
    setStockQty("1");
  }

  const totalItems = assets.length + stockLines.length;
  const ready = Boolean(recipient) && totalItems > 0;

  async function onSubmit() {
    if (!recipient || totalItems === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await checkout({
        userId: (recipient.userId ?? undefined) as Id<"users"> | undefined,
        personId: recipient.userId
          ? undefined
          : ((recipient.personId ?? undefined) as Id<"directoryPeople"> | undefined),
        assetIds: assets.map((a) => a.id),
        stock: stockLines.map((s) => ({
          stockItemId: s.stockItemId,
          fromLocationId: s.fromLocationId,
          quantity: s.quantity,
        })),
        note: note.trim() || undefined,
        signInPerson: signInPerson || undefined,
      });
      if (signInPerson) {
        router.replace({ pathname: "/sign-receipt/[id]", params: { id: res.receiptId, mode: "inPerson" } });
      } else {
        router.replace(routes.receipt(res.receiptId));
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  const availableBalances = (selectedStockDetail.data?.balances ?? []).filter((b) => b.quantity > 0);

  return (
    <>
      <SheetHeader
        title="Checkout cart"
        confirm="Check out"
        busy={busy}
        disabled={!ready}
        onConfirm={() => void onSubmit()}
      />
      <FormScreen>
        <Section title="Recipient">
          <RecipientSearch selected={recipient} onSelect={setRecipient} />
        </Section>

        {can("assets.assign") ? (
          <Section title={`Assets (${assets.length})`}>
            {assets.map((a) => (
              <NavRow
                key={a.id}
                icon="assets"
                title={a.name}
                subtitle={a.tag}
                value="Remove"
                onPress={() => setAssets((prev) => prev.filter((row) => row.id !== a.id))}
              />
            ))}
            <Row key={assetKey} spacing={8} alignment="center">
              <Field
                placeholder="Asset tag or serial"
                defaultValue={assetCode}
                autoCapitalize="characters"
                autoCorrect={false}
                returnKeyType="done"
                onChangeText={setAssetCode}
                onSubmitEditing={() => void addAssetCode(assetCode)}
              />
              <ActionRow
                icon="scan"
                label="Scan"
                onPress={() =>
                  void pickCode(router, "Scan asset").then((code) => {
                    if (code) void addAssetCode(code);
                  })
                }
              />
            </Row>
            <ActionRow
              icon="add"
              label="Add asset to cart"
              disabled={!assetCode.trim()}
              onPress={() => void addAssetCode(assetCode)}
            />
          </Section>
        ) : null}

        {can("inventory.write") ? (
          <Section title={`Stock items (${stockLines.length})`}>
            {stockLines.map((s) => (
              <NavRow
                key={s.key}
                icon="inventory"
                title={`${s.name} ×${whole(s.quantity)}`}
                subtitle={`${s.sku} · from ${s.locationName}`}
                value="Remove"
                onPress={() => setStockLines((prev) => prev.filter((row) => row.key !== s.key))}
              />
            ))}
            <Picker selectedValue={pickedStockId} onValueChange={(v) => setPickedStockId(String(v))}>
              <Picker.Item label="Add stock item…" value="" />
              {(stockCatalog.data?.items ?? [])
                .filter((i) => (i.onHand ?? 0) > 0)
                .map((i) => (
                  <Picker.Item
                    key={i.id}
                    label={`${i.name} (${whole(i.onHand ?? 0)} ${i.unit})`}
                    value={i.id}
                  />
                ))}
            </Picker>
            {pickedStockId && availableBalances.length > 0 ? (
              <>
                <Picker selectedValue={pickedLocId} onValueChange={(v) => setPickedLocId(String(v))}>
                  {availableBalances.map((b) => (
                    <Picker.Item
                      key={b.locationId}
                      label={`From: ${b.locationName ?? "Location"} (${whole(b.quantity)})`}
                      value={b.locationId}
                    />
                  ))}
                </Picker>
                <Field
                  label="Quantity"
                  defaultValue={stockQty}
                  keyboardType="number-pad"
                  onChangeText={setStockQty}
                />
                <ActionRow icon="add" label="Add stock to cart" onPress={addStockLine} />
              </>
            ) : null}
          </Section>
        ) : null}

        <Section title="Receipt">
          <Switch
            label="Sign on this device now"
            value={signInPerson}
            onValueChange={setSignInPerson}
          />
          <Field placeholder="Receipt note (optional)" multiline onChangeText={setNote} />
          <SectionFooter>
            <Note>
              {signInPerson
                ? "Assigns every item in one transaction and opens the in-person signature screen immediately."
                : "Assigns every item in one transaction and emails one combined receipt to sign."}
            </Note>
          </SectionFooter>
        </Section>

        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
