import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  DISPOSAL_METHODS,
  DISPOSAL_METHOD_LABELS,
  WIPE_METHODS,
  WIPE_METHOD_LABELS,
  type BuyerKind,
  type DisposalMethod,
  type WipeMethod,
  wipeNeedsNote,
  wipeRequiresConfirmation,
} from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import * as DocumentPicker from "expo-document-picker";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { DateRow } from "~/components/date-row";
import { type Recipient, RecipientSearch } from "~/components/pickers";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, Note, Section, SectionFooter } from "~/components/ui";
import { validateDisposalForm } from "~/lib/buyout";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { uploadToSignedUrl } from "~/lib/files";
import { dayString } from "~/lib/format";
import { routes } from "~/lib/routes";

/** Record an asset sale (buyout) or other disposal, retiring the asset. */
export default function DisposeAssetSheet() {
  const { id, preset } = useLocalSearchParams<{ id: string; preset?: string }>();
  const assetId = id as Id<"assets">;
  const router = useRouter();
  const asset = useLive(api.assets.get, { assetId });
  const maintenance = useLive(api.maintenance.forAsset, { assetId });
  const dispose = useMutation(api.maintenance.dispose);
  const generateCertUploadUrl = useMutation(api.maintenance.generateCertificateUploadUrl);

  const initialMethod: DisposalMethod = preset === "resold" ? "resold" : "recycled";
  const [method, setMethod] = useState<DisposalMethod>(initialMethod);
  const [day, setDay] = useState<Date | null>(new Date());
  const [buyerKind, setBuyerKind] = useState<BuyerKind>("person");
  const [buyer, setBuyer] = useState<Recipient | null>(null);
  const [outsideName, setOutsideName] = useState("");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [vendor, setVendor] = useState("");
  const [priceText, setPriceText] = useState("");
  const [currency, setCurrency] = useState<string | null>(null);
  const [wipeMethod, setWipeMethod] = useState<WipeMethod>("nist_purge");
  const [wipeConfirmed, setWipeConfirmed] = useState(false);
  const [wipeCertRef, setWipeCertRef] = useState("");
  const [ewasteCertRef, setEwasteCertRef] = useState("");
  const [certFile, setCertFile] = useState<{ uri: string; name: string; mimeType: string } | null>(null);
  const [notes, setNotes] = useState("");
  const [requestReceipt, setRequestReceipt] = useState(true);
  const [signInPerson, setSignInPerson] = useState(false);
  const [receiptNote, setReceiptNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (currency === null && asset.data) {
      setCurrency(asset.data.purchaseCurrency ?? "USD");
    }
  }, [asset.data, currency]);

  if (asset.status === "loading" || maintenance.status === "loading") return <Loading />;
  if (asset.status === "error") {
    return (
      <>
        <SheetHeader title={method === "resold" ? "Sell asset" : "Record disposal"} />
        <FormScreen>
          <ErrorNote message={asset.error} />
        </FormScreen>
      </>
    );
  }
  if (maintenance.status === "error") {
    return (
      <>
        <SheetHeader title={method === "resold" ? "Sell asset" : "Record disposal"} />
        <FormScreen>
          <ErrorNote message={maintenance.error} />
        </FormScreen>
      </>
    );
  }

  const a = asset.data;
  const m = maintenance.data;
  const isSale = method === "resold";
  const resolvedCurrency = currency ?? a.purchaseCurrency ?? "USD";
  const effectiveBuyerEmail =
    buyerEmail.trim() || (buyerKind === "person" ? (buyer?.email ?? "") : "") || null;
  const needsWipeConfirm = wipeRequiresConfirmation(wipeMethod);

  const buyerHasAccount = buyerKind === "person" && buyer?.userId != null;

  const check = validateDisposalForm({
    method,
    hasDate: day !== null,
    buyerKind,
    hasPersonBuyer: buyer !== null,
    buyerHasAccount,
    outsideBuyerName: outsideName,
    effectiveBuyerEmail,
    priceText,
    currency: resolvedCurrency,
    wipeMethod,
    wipeConfirmed,
    notes,
    receiptsEnabled: m.receiptsEnabled,
    requestReceipt,
    signInPerson,
    assetHeld: m.assetHeld,
  });

  function selectLastHolder() {
    const last = m.lastHolder;
    if (!last) return;
    setBuyer({
      key: last.userId ? `u:${last.userId}` : `p:${last.personId ?? "last"}`,
      userId: last.userId ?? null,
      personId: last.personId ?? null,
      displayName: last.name,
      email: last.email ?? null,
      detail: null,
      directoryOnly: last.userId == null,
    });
  }

  function changeWipeMethod(next: WipeMethod) {
    setWipeMethod(next);
    if (!wipeRequiresConfirmation(next)) setWipeConfirmed(false);
  }

  async function submit() {
    if (!day || !check.ok) return;
    setBusy(true);
    setError(null);
    try {
      let certificateStorageId: string | undefined;
      let certificateFileName: string | undefined;
      if (certFile) {
        const { uploadUrl } = await generateCertUploadUrl({});
        certificateStorageId = await uploadToSignedUrl(uploadUrl, certFile.uri, certFile.mimeType);
        certificateFileName = certFile.name;
      }
      const result = await dispose({
        assetId,
        method,
        disposedDay: dayString(day),
        wipeMethod,
        wipeCertificateRef: wipeCertRef.trim() || undefined,
        ewasteCertificateRef: !isSale ? ewasteCertRef.trim() || undefined : undefined,
        certificateStorageId,
        certificateFileName,
        notes: notes.trim() || undefined,
        ...(isSale
          ? {
              ...(buyerKind === "person" && buyer
                ? buyer.userId
                  ? { buyerUserId: buyer.userId as Id<"users"> }
                  : buyer.personId
                    ? { buyerPersonId: buyer.personId as Id<"directoryPeople"> }
                    : {}
                : { buyerName: outsideName.trim() }),
              buyerEmail: buyerEmail.trim() || undefined,
              proceedsMinor: check.proceedsMinor,
              currency: check.currency,
              wipeConfirmed: needsWipeConfirm ? wipeConfirmed : undefined,
              ...(m.receiptsEnabled && requestReceipt
                ? {
                    requestReceipt: true,
                    signInPerson: signInPerson || undefined,
                    receiptNote: receiptNote.trim() || undefined,
                  }
                : {}),
            }
          : {
              vendor: vendor.trim() || undefined,
              ...(check.proceedsMinor !== undefined
                ? { proceedsMinor: check.proceedsMinor, currency: check.currency }
                : {}),
            }),
      });
      if (result.receiptId) {
        if (signInPerson) {
          router.replace({ pathname: "/sign-receipt/[id]", params: { id: result.receiptId, mode: "inPerson" } });
        } else {
          router.back();
          router.push(routes.receipt(result.receiptId));
        }
        return;
      }
      router.back();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SheetHeader
        title={isSale ? "Sell asset" : "Record disposal"}
        confirm={isSale ? "Record sale" : "Record"}
        busy={busy}
        disabled={!check.ok}
        onConfirm={() => void submit()}
      />
      <FormScreen>
        <Section>
          <InfoRow label="Asset" value={a.name} />
          <InfoRow label="Tag" value={a.assetTag} />
          {m.assetHeld ? (
            <SectionFooter>
              <Note tone="danger">Return this asset from its current holder before selling or disposing of it.</Note>
            </SectionFooter>
          ) : null}
        </Section>

        <Section>
          <Picker selectedValue={method} onValueChange={(value) => setMethod(value as DisposalMethod)}>
            {DISPOSAL_METHODS.map((value) => (
              <Picker.Item key={value} label={`Method: ${DISPOSAL_METHOD_LABELS[value]}`} value={value} />
            ))}
          </Picker>
          <DateRow title={isSale ? "Sale date" : "Disposal date"} value={day} onChange={setDay} optional={false} />
        </Section>

        {isSale ? (
          <>
            <Section title="Buyer">
              <Picker
                selectedValue={buyerKind}
                onValueChange={(value) => {
                  setBuyerKind(value as BuyerKind);
                  setError(null);
                }}
              >
                <Picker.Item label="Company person" value="person" />
                <Picker.Item label="Outside party" value="outside" />
              </Picker>
              {buyerKind === "person" ? (
                <>
                  {!buyer && m.lastHolder ? (
                    <ActionRow icon="person" label={`Use last holder (${m.lastHolder.name})`} onPress={selectLastHolder} />
                  ) : null}
                  <RecipientSearch selected={buyer} onSelect={setBuyer} />
                  <Field
                    label="Receipt email"
                    placeholder={buyer?.email ?? "Personal or work email"}
                    defaultValue={buyerEmail}
                    onChangeText={setBuyerEmail}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  <SectionFooter>
                    <Note>Leave blank to use their work email, or enter a personal email for a departing employee.</Note>
                  </SectionFooter>
                </>
              ) : (
                <>
                  <Field
                    label="Buyer name"
                    placeholder="Person or company"
                    defaultValue={outsideName}
                    onChangeText={setOutsideName}
                    autoCapitalize="words"
                  />
                  <Field
                    label="Buyer email"
                    placeholder="Optional (for signing link)"
                    defaultValue={buyerEmail}
                    onChangeText={setBuyerEmail}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                </>
              )}
            </Section>

            <Section title="Sale price">
              <Field
                label="Price"
                placeholder="0.00"
                defaultValue={priceText}
                onChangeText={setPriceText}
                keyboardType="decimal-pad"
              />
              <Field
                label="Currency"
                placeholder="USD"
                defaultValue={resolvedCurrency}
                maxLength={3}
                autoCapitalize="characters"
                onChangeText={setCurrency}
              />
              <SectionFooter>
                <Note>Enter 0 for a $0 employee transfer. Sale proceeds appear in fiscal reports.</Note>
              </SectionFooter>
            </Section>
          </>
        ) : (
          <Section title="Details">
            <Field label="Vendor" placeholder="Recycler, charity, or buyer" defaultValue={vendor} onChangeText={setVendor} />
            <Field
              label="Proceeds"
              placeholder="Optional"
              defaultValue={priceText}
              onChangeText={setPriceText}
              keyboardType="decimal-pad"
            />
            {priceText.trim() ? (
              <Field
                label="Currency"
                placeholder="USD"
                defaultValue={resolvedCurrency}
                maxLength={3}
                autoCapitalize="characters"
                onChangeText={setCurrency}
              />
            ) : null}
          </Section>
        )}

        <Section title="Data wipe">
          <Picker selectedValue={wipeMethod} onValueChange={(value) => changeWipeMethod(value as WipeMethod)}>
            {WIPE_METHODS.map((value) => (
              <Picker.Item key={value} label={`Data wipe: ${WIPE_METHOD_LABELS[value]}`} value={value} />
            ))}
          </Picker>
          {isSale && needsWipeConfirm ? (
            <Switch label="I confirm this device was wiped" value={wipeConfirmed} onValueChange={setWipeConfirmed} />
          ) : null}
          <Field label="Wipe certificate" placeholder="Optional reference" defaultValue={wipeCertRef} onChangeText={setWipeCertRef} />
          {!isSale ? (
            <Field label="E-waste certificate" placeholder="Optional reference" defaultValue={ewasteCertRef} onChangeText={setEwasteCertRef} />
          ) : null}
          {certFile ? (
            <>
              <InfoRow label="Certificate file" value={certFile.name} />
              <ActionRow destructive label="Remove certificate file" onPress={() => setCertFile(null)} />
            </>
          ) : (
            <ActionRow
              icon="upload"
              label="Attach wipe or disposal certificate (PDF/image)"
              onPress={() =>
                void (async () => {
                  const picked = await DocumentPicker.getDocumentAsync({
                    type: ["application/pdf", "image/*"],
                    copyToCacheDirectory: true,
                  });
                  if (picked.canceled || !picked.assets[0]) return;
                  const f = picked.assets[0];
                  setCertFile({
                    uri: f.uri,
                    name: f.name,
                    mimeType: f.mimeType ?? "application/pdf",
                  });
                })()
              }
            />
          )}
          {isSale && needsWipeConfirm ? (
            <SectionFooter>
              <Note>Confirming the wipe is required before recording a device sale.</Note>
            </SectionFooter>
          ) : null}
        </Section>

        {isSale && m.receiptsEnabled ? (
          <Section title="Sale receipt">
            <Switch label="Create sale receipt" value={requestReceipt} onValueChange={setRequestReceipt} />
            {requestReceipt ? (
              <>
                <Switch label="Sign on this device now" value={signInPerson} onValueChange={setSignInPerson} />
                <Field
                  label="Receipt note"
                  placeholder="Optional note on the receipt"
                  defaultValue={receiptNote}
                  onChangeText={setReceiptNote}
                />
                <SectionFooter>
                  <Note>
                    {signInPerson
                      ? "After saving, hand this device to the buyer to sign. You are recorded as the witness."
                      : effectiveBuyerEmail
                        ? `Nidus will email a signing link to ${effectiveBuyerEmail}.`
                        : buyerHasAccount
                          ? "They can sign this receipt in Nidus, or add an email above to send a signing link."
                          : "Add a buyer email above to send a signing link, or turn on Sign on this device now."}
                  </Note>
                </SectionFooter>
              </>
            ) : null}
          </Section>
        ) : null}

        <Section title="Notes">
          <Field
            placeholder={wipeNeedsNote(wipeMethod) ? "Required: explain why it was not wiped" : "Optional notes"}
            multiline
            numberOfLines={3}
            defaultValue={notes}
            onChangeText={setNotes}
          />
          {wipeNeedsNote(wipeMethod) ? (
            <SectionFooter>
              <Note>Say why the device left without a data wipe.</Note>
            </SectionFooter>
          ) : null}
        </Section>

        {!check.ok && !error ? (
          <Section>
            <SectionFooter>
              <Note>{check.reason}</Note>
            </SectionFooter>
          </Section>
        ) : null}
        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
