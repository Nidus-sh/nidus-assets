import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  ASSET_CONDITION_LABELS,
  ASSET_CONDITIONS,
  ASSET_OWNERSHIP,
  ASSET_OWNERSHIP_LABELS,
  ASSET_PHOTO_MAX_SERIALS,
  ASSET_STATUS_LABELS,
  ASSET_STATUSES,
  countAssetPhotoReviewFlags,
  mergePhotoReadIntoAssetDraft,
  normalizeSerial,
  type AssetCondition,
  type AssetOwnership,
  type AssetPhotoDraftField,
  type AssetPhotoField,
  type AssetSerialDraft,
  type AssetStatus,
} from "@itam/shared";
import { Picker, Row, Switch, Text } from "@expo/ui";
import { useConvex } from "convex/react";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "react-native";
import { DateRow } from "~/components/date-row";
import { LocationPicker } from "~/components/pickers";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { preparePhoto, uploadToSignedUrl } from "~/lib/files";
import { localDayFromUtc, minorToInput, parseMoneyToMinor, utcMidnight } from "~/lib/format";
import { INVOICE_MAX_BYTES, type PickedFile, uploadInvoice } from "~/lib/invoices";
import { routes } from "~/lib/routes";
import { pickCode } from "~/lib/scan-bus";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

/** Statuses a person can pick; Assigned only comes from an assignment. */
const EDITABLE_STATUSES = ASSET_STATUSES.filter((status) => status !== "assigned");
const deviceCurrency = () => {
  try {
    return (Intl.NumberFormat().resolvedOptions() as { currency?: string }).currency ?? "USD";
  } catch {
    return "USD";
  }
};

type ExtraRow = { label: string; value: string };

/**
 * New asset (pull from inventory first, or standalone) and Edit asset.
 * `?id=` edits; `?stockItemId=`, `?tag=`, `?serial=`, `?photo=1` prefill a new one.
 */
export default function AssetFormSheet() {
  const params = useLocalSearchParams<{ id?: string; stockItemId?: string; tag?: string; serial?: string; photo?: string }>();
  const editing = params.id ? (params.id as Id<"assets">) : null;
  const existing = useLive(api.assets.get, editing ? { assetId: editing } : "skip");
  if (editing && !existing.data) return <Loading />;
  return <AssetForm existing={existing.data ?? null} prefill={params} />;
}

type Existing = NonNullable<ReturnType<typeof useLive<typeof api.assets.get>>["data"]>;

function AssetForm({ existing, prefill }: { existing: Existing | null; prefill: { stockItemId?: string; tag?: string; serial?: string; photo?: string } }) {
  const router = useRouter();
  const convex = useConvex();
  const { can, has } = useSession();
  const theme = useTheme();
  const categories = useLive(api.categories.list, {});
  const locations = useLive(api.locations.list, existing ? "skip" : {});
  const stock = useLive(api.stock.list, existing ? "skip" : {});
  const create = useMutation(api.assets.create);
  const update = useMutation(api.assets.update);
  const createStock = useMutation(api.stock.create);
  const generatePhotoUploadUrl = useMutation(api.assetPhotoImport.generateUploadUrl);
  const startPhotoRead = useMutation(api.assetPhotoImport.start);
  const retryPhotoRead = useMutation(api.assetPhotoImport.retry);
  const markPhotoApplied = useMutation(api.assetPhotoImport.markApplied);

  const primarySerial = existing?.serials.find((serial) => serial.isPrimary)?.serialRaw ?? "";
  const secondarySerials = (existing?.serials ?? []).filter((serial) => !serial.isPrimary).map((serial) => serial.serialRaw);
  const [formKey, setFormKey] = useState(0);
  const [tag, setTag] = useState(existing?.assetTag ?? prefill.tag ?? "");
  const [name, setName] = useState(existing?.name ?? "");
  const [categoryId, setCategoryId] = useState<string | null>(existing?.categoryId ?? null);
  const [status, setStatus] = useState<AssetStatus>(existing?.status ?? "in_stock");
  const [condition, setCondition] = useState<AssetCondition>(existing?.condition ?? "good");
  const [locationId, setLocationId] = useState<string | null>(existing?.locationId ?? null);
  const [make, setMake] = useState(existing?.make ?? "");
  const [model, setModel] = useState(existing?.model ?? "");
  const [serial, setSerial] = useState(primarySerial || prefill.serial || "");
  const [extraSerials, setExtraSerials] = useState<string[]>(secondarySerials);
  const [vendor, setVendor] = useState(existing?.vendor ?? "");
  const [cost, setCost] = useState(minorToInput(existing?.purchaseCostMinor));
  const [currency, setCurrency] = useState(existing?.purchaseCurrency ?? "");
  const [costCenter, setCostCenter] = useState(existing?.costCenter ?? "");
  const [ownership, setOwnership] = useState<AssetOwnership>(existing?.ownership ?? "owned");
  const [purchaseDate, setPurchaseDate] = useState<Date | null>(existing?.purchaseDate ? localDayFromUtc(existing.purchaseDate) : null);
  const [warranty, setWarranty] = useState<Date | null>(existing?.warrantyExpiresAt ? localDayFromUtc(existing.warrantyExpiresAt) : null);
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [extras, setExtras] = useState<ExtraRow[]>(existing?.extraFields.map((f) => ({ label: f.label, value: f.value })) ?? []);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>(() => {
    const values: Record<string, string> = {};
    for (const value of existing?.customFields ?? []) values[value.key] = plain(value.valueJson);
    return values;
  });
  const [valuesCategory, setValuesCategory] = useState<string | null>(existing?.categoryId ?? null);
  const [invoiceFile, setInvoiceFile] = useState<PickedFile | null>(null);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [stockItemId, setStockItemId] = useState<string | null>(null);
  const [standalone, setStandalone] = useState(() => !existing && (prefill.photo === "1" || prefill.photo === "true"));
  const [creatingStock, setCreatingStock] = useState(false);
  const [stockSearch, setStockSearch] = useState("");
  const [photoExtractionId, setPhotoExtractionId] = useState<Id<"assetPhotoExtractions"> | null>(null);
  const [attachPhoto, setAttachPhoto] = useState(true);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [photoRetrying, setPhotoRetrying] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [touchedPhotoFields, setTouchedPhotoFields] = useState<Set<AssetPhotoDraftField>>(() => new Set());
  const [uncertainFields, setUncertainFields] = useState<Set<AssetPhotoDraftField>>(() => new Set());
  const [selectedPhotoSerials, setSelectedPhotoSerials] = useState<string[]>([]);
  const [primaryPhotoSerial, setPrimaryPhotoSerial] = useState<string | null>(null);
  const [duplicateConfirmedSig, setDuplicateConfirmedSig] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const photoAppliedStampRef = useRef<string | null>(null);
  const photoStatus = useLive(
    api.assetPhotoImport.status,
    existing ? "skip" : locationId ? { locationId: locationId as Id<"locations"> } : {},
  );
  const photoExtractionData = useLive(
    api.assetPhotoImport.get,
    !existing && photoExtractionId ? { extractionId: photoExtractionId } : "skip",
  );
  const allEnteredSerials = useMemo(() => {
    const raw = [serial, ...extraSerials].map((s) => s.trim()).filter((s) => normalizeSerial(s).length > 0);
    return [...new Set(raw)];
  }, [serial, extraSerials]);
  const serialCheck = useLive(
    api.assetPhotoImport.checkSerials,
    !existing && allEnteredSerials.length > 0 ? { serials: allEnteredSerials } : "skip",
  );
  const duplicateMatches = serialCheck.data?.matches ?? [];
  const duplicateSig = useMemo(
    () =>
      [...duplicateMatches]
        .sort((a, b) => a.serialNormalized.localeCompare(b.serialNormalized))
        .map((group) => `${group.serialNormalized}:${group.assets.map((a) => a.assetId).sort().join(",")}`)
        .join("|"),
    [duplicateMatches],
  );
  const activeLocations = useMemo(
    () => (locations.data?.locations ?? []).filter((loc) => !loc.isArchived),
    [locations.data],
  );

  const selectedStock = useLive(api.stock.get, stockItemId ? { stockItemId: stockItemId as Id<"stockItems"> } : "skip");
  const categoryDetail = useLive(api.categories.get, categoryId ? { categoryId: categoryId as Id<"categories"> } : "skip");
  const fields = (categoryDetail.data?.fields ?? []).filter((field) => !field.isArchived);

  const allCategories = categories.data?.categories ?? [];
  const assetCategories = allCategories.filter((c) => (c.kind === "asset" || c.kind === "both") && (!c.isArchived || c.id === categoryId));
  const stockItems = useMemo(() => {
    const eligible = new Set(allCategories.filter((c) => (c.kind === "asset" || c.kind === "both") && !c.isArchived).map((c) => c.id));
    const term = stockSearch.trim().toLowerCase();
    return (stock.data?.items ?? [])
      .filter((item) => item.categoryId && eligible.has(item.categoryId))
      .filter((item) => !term || item.name.toLowerCase().includes(term) || item.sku.toLowerCase().includes(term) || (item.categoryName ?? "").toLowerCase().includes(term));
  }, [stock.data, allCategories, stockSearch]);

  const held = existing
    ? existing.status === "assigned" || !!existing.assigneeId || !!existing.assigneePersonId || !!existing.assigneeLocationId
    : false;
  const statusChoices = held || status === "assigned" ? ASSET_STATUSES : EDITABLE_STATUSES;
  const defaultCurrency = existing?.purchaseCurrency ?? deviceCurrency();
  const showInventoryStep = !existing && !stockItemId && !standalone;

  function markFieldTouched(field: AssetPhotoDraftField) {
    setTouchedPhotoFields((prev) => {
      if (prev.has(field)) return prev;
      const next = new Set(prev);
      next.add(field);
      return next;
    });
    setUncertainFields((prev) => {
      if (!prev.has(field)) return prev;
      const next = new Set(prev);
      next.delete(field);
      return next;
    });
  }

  function markFieldUncertain(field: AssetPhotoDraftField, uncertain: boolean) {
    setUncertainFields((prev) => {
      const next = new Set(prev);
      if (uncertain) next.add(field);
      else next.delete(field);
      return next;
    });
  }

  // Auto-select the single active in-scope location for scoped technicians.
  useEffect(() => {
    if (existing || !photoStatus.data?.scopedLocationRequired || locationId || activeLocations.length !== 1) return;
    setLocationId(activeLocations[0]!.id);
  }, [existing, photoStatus.data?.scopedLocationRequired, locationId, activeLocations]);

  // Non-destructively apply clear suggestions once per completed photo read.
  const photoExtraction = photoExtractionData.data?.extraction ?? null;
  const photoResult = photoExtraction?.result ?? null;
  const photoMatchedCategoryId = photoExtractionData.data?.matchedCategoryId ?? null;
  const photoDuplicateMatches = photoExtractionData.data?.duplicateMatches ?? [];
  useEffect(() => {
    if (existing || !photoExtraction || photoExtraction.status !== "ready" || !photoResult) return;
    const stamp = `${photoExtraction.id}:${photoExtraction.updatedAt}`;
    if (photoAppliedStampRef.current === stamp) return;
    photoAppliedStampRef.current = stamp;

    const duplicateSet = new Set(photoDuplicateMatches.map((group) => group.serialNormalized));
    const nonDuplicate = photoResult.serials.filter((item) => !duplicateSet.has(item.normalized));
    const initialSerialSelection =
      photoResult.serials.length === 1
        ? [photoResult.serials[0]!.value]
        : (nonDuplicate.length > 0 ? nonDuplicate : photoResult.serials).map((item) => item.value);
    setSelectedPhotoSerials(initialSerialSelection);
    setPrimaryPhotoSerial(initialSerialSelection[0] ?? null);

    const currentSerials: AssetSerialDraft[] = [
      ...(serial.trim() ? [{ serialRaw: serial, isPrimary: true }] : []),
      ...extraSerials.filter((s) => s.trim()).map((s) => ({ serialRaw: s, isPrimary: false })),
    ];
    const merged = mergePhotoReadIntoAssetDraft({
      current: {
        name,
        make,
        model,
        categoryId: categoryId ?? "",
        serials: currentSerials,
      },
      touched: touchedPhotoFields,
      result: photoResult,
      matchedCategoryId: photoMatchedCategoryId ? String(photoMatchedCategoryId) : null,
      duplicateNormalizedSerials: duplicateSet,
    });
    if (merged.appliedFields.length > 0) {
      if (merged.appliedFields.includes("name")) setName(merged.next.name);
      if (merged.appliedFields.includes("make")) setMake(merged.next.make);
      if (merged.appliedFields.includes("model")) setModel(merged.next.model);
      if (merged.appliedFields.includes("categoryId")) setCategoryId(merged.next.categoryId || null);
      if (merged.appliedFields.includes("serials") && merged.next.serials.length > 0) {
        const primaryRow = merged.next.serials.find((s) => s.isPrimary) ?? merged.next.serials[0]!;
        setSerial(primaryRow.serialRaw);
        setExtraSerials(merged.next.serials.filter((s) => s !== primaryRow).map((s) => s.serialRaw));
      }
      setFormKey((key) => key + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existing, photoExtraction, photoResult, photoMatchedCategoryId, photoDuplicateMatches]);

  // A category change starts its fields over, with the field defaults.
  useEffect(() => {
    if (categoryId !== valuesCategory) {
      setFieldValues({});
      setValuesCategory(categoryId);
    }
  }, [categoryId, valuesCategory]);
  useEffect(() => {
    if (!fields.length) return;
    setFieldValues((current) => {
      const next = { ...current };
      for (const field of fields) if (next[field.key] === undefined && field.defaultJson) next[field.key] = plain(field.defaultJson);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoryDetail.data]);
  // One asset category: pick it.
  useEffect(() => {
    if (!categoryId && assetCategories.length === 1) setCategoryId(assetCategories[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories.data]);
  // Opened with an inventory item (from stock or a scan).
  useEffect(() => {
    if (prefill.stockItemId && !existing) void pickStockItem(prefill.stockItemId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function pickStockItem(id: string) {
    setError(null);
    try {
      const detail = await convex.query(api.stock.get, { stockItemId: id as Id<"stockItems"> });
      const tags = await convex.query(api.stock.suggestAssetTags, { stockItemId: id as Id<"stockItems">, count: 1 }).catch(() => null);
      setStockItemId(id);
      if (!prefill.tag) setTag(tags?.[0] ?? "");
      setName(detail.name);
      const category = allCategories.find((c) => c.id === detail.categoryId && (c.kind === "asset" || c.kind === "both") && !c.isArchived);
      setCategoryId(category ? category.id : null);
      setCondition(detail.condition ?? "good");
      setCost(detail.unitCostMinor != null && detail.unitCurrency ? minorToInput(detail.unitCostMinor) : "");
      setCurrency(detail.unitCostMinor != null && detail.unitCurrency ? detail.unitCurrency : "");
      setLocationId(detail.balances.find((balance) => balance.quantity > 0)?.locationId ?? null);
      setFormKey((key) => key + 1);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  function startStandalone() {
    setStockItemId(null);
    setTag(prefill.tag ?? "");
    setName("");
    setCategoryId(null);
    setLocationId(photoStatus.data?.scopedLocationRequired && activeLocations.length === 1 ? activeLocations[0]!.id : null);
    setCondition("good");
    setCost("");
    setCurrency("");
    setError(null);
    setStandalone(true);
    setFormKey((key) => key + 1);
  }

  async function captureEquipmentPhoto(camera: boolean) {
    setPhotoError(null);
    if (photoStatus.data?.scopedLocationRequired && !locationId) {
      setPhotoError("Choose a location under State below before reading an equipment photo with AI.");
      return;
    }
    const permission = camera
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      setPhotoError(camera ? "Turn on Camera for Nidus in Settings." : "Turn on Photos for Nidus in Settings.");
      return;
    }
    const picked = camera
      ? await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.9 })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.9 });
    if (picked.canceled) return;
    const image = picked.assets[0];
    setPhotoUploading(true);
    try {
      const preparedUri = await preparePhoto(image.uri, image.width, image.height, { maxEdge: 2048, quality: 0.82 });
      const { uploadUrl } = await generatePhotoUploadUrl(
        locationId ? { locationId: locationId as Id<"locations"> } : {},
      );
      const storageId = await uploadToSignedUrl(uploadUrl, preparedUri, "image/jpeg");
      const started = await startPhotoRead({
        storageId,
        fileName: `equipment-${Date.now()}.jpg`,
        contentType: "image/jpeg",
        ...(locationId ? { locationId: locationId as Id<"locations"> } : {}),
      });
      photoAppliedStampRef.current = null;
      setPhotoExtractionId(started.extractionId);
    } catch (caught) {
      setPhotoError(errorMessage(caught));
    } finally {
      setPhotoUploading(false);
    }
  }

  async function retryEquipmentPhoto() {
    if (!photoExtractionId) return;
    setPhotoRetrying(true);
    setPhotoError(null);
    try {
      photoAppliedStampRef.current = null;
      await retryPhotoRead({ extractionId: photoExtractionId });
    } catch (caught) {
      setPhotoError(errorMessage(caught));
    } finally {
      setPhotoRetrying(false);
    }
  }

  function applySelectedPhotoSerials() {
    const clean: string[] = [];
    const seen = new Set<string>();
    for (const raw of selectedPhotoSerials) {
      const trimmed = raw.trim();
      const norm = normalizeSerial(trimmed);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      clean.push(trimmed);
      if (clean.length >= ASSET_PHOTO_MAX_SERIALS) break;
    }
    if (clean.length === 0) return;
    const primaryNorm = primaryPhotoSerial ? normalizeSerial(primaryPhotoSerial) : "";
    const primaryIdx = primaryNorm ? clean.findIndex((raw) => normalizeSerial(raw) === primaryNorm) : 0;
    const chosen = primaryIdx >= 0 ? primaryIdx : 0;
    const primaryVal = clean[chosen]!;
    const rest = clean.filter((_, idx) => idx !== chosen);
    setSerial(primaryVal);
    setExtraSerials(rest);
    markFieldTouched("serials");
    const hasUncertain = Boolean(
      photoResult?.serials.some((item) => selectedPhotoSerials.includes(item.value) && item.status === "uncertain"),
    );
    markFieldUncertain("serials", hasUncertain);
    setFormKey((key) => key + 1);
  }

  async function scanInto(target: "tag" | "serial") {
    const code = await pickCode(router, target === "tag" ? "Scan asset tag" : "Scan serial");
    if (!code) return;
    if (target === "tag") setTag(code);
    else {
      setSerial(code);
      markFieldTouched("serials");
    }
    setFormKey((key) => key + 1);
  }

  async function pickInvoice() {
    const result = await DocumentPicker.getDocumentAsync({ type: ["application/pdf", "image/jpeg", "image/png", "image/webp"], copyToCacheDirectory: true });
    if (result.canceled) return;
    const file = result.assets[0];
    if ((file.size ?? 0) > INVOICE_MAX_BYTES) {
      setError("The invoice file is over 25 MB.");
      return;
    }
    setInvoiceFile({ uri: file.uri, name: file.name, type: file.mimeType ?? "application/pdf", size: file.size });
  }

  function customFieldValues() {
    const out: { key: string; valueJson: string }[] = [];
    for (const field of fields) {
      const raw = (fieldValues[field.key] ?? "").trim();
      if (!raw) {
        if (field.required) throw new Error(`${field.label} is required.`);
        continue;
      }
      if (field.fieldType === "number") {
        const number = Number(raw);
        if (!Number.isFinite(number)) throw new Error(`${field.label} must be a number.`);
        out.push({ key: field.key, valueJson: String(number) });
      } else if (field.fieldType === "boolean") {
        out.push({ key: field.key, valueJson: raw === "true" ? "true" : "false" });
      } else {
        out.push({ key: field.key, valueJson: JSON.stringify(raw) });
      }
    }
    return out;
  }

  async function save() {
    if (!categoryId) return;
    setError(null);
    let custom: { key: string; valueJson: string }[];
    try {
      custom = fields.length === 0 ? (existing?.categoryId === categoryId ? existing.customFields : []) : customFieldValues();
    } catch (caught) {
      setError(errorMessage(caught));
      return;
    }
    let costMinor: number | null = null;
    if (cost.trim()) {
      costMinor = parseMoneyToMinor(cost);
      if (costMinor == null) return setError("Enter the cost as a number.");
      if (costMinor < 0) return setError("The cost can't be negative.");
    }
    const code = (currency.trim() || defaultCurrency).toUpperCase();
    if (costMinor != null && code.length !== 3) return setError("Currency must be a 3-letter code, like USD.");
    if (!existing && invoiceNumber.trim() && !invoiceFile) return setError("Choose the invoice file, or clear the invoice number.");

    if (!existing && duplicateMatches.length > 0 && duplicateConfirmedSig !== duplicateSig) {
      return setError("Review the matching existing equipment below and turn on confirmation before saving.");
    }

    const seenSerials = new Set<string>();
    const serials: Array<{ serialRaw: string; isPrimary: boolean }> = [];
    for (const raw of [serial, ...extraSerials]) {
      const trimmed = raw.trim();
      const norm = normalizeSerial(trimmed);
      if (!norm || seenSerials.has(norm)) continue;
      seenSerials.add(norm);
      serials.push({ serialRaw: trimmed, isPrimary: serials.length === 0 });
      if (serials.length >= ASSET_PHOTO_MAX_SERIALS) break;
    }

    const common = {
      assetTag: tag.trim(),
      categoryId: categoryId as Id<"categories">,
      name: name.trim(),
      make: make.trim() || undefined,
      model: model.trim() || undefined,
      condition,
      status: held ? (existing?.status ?? status) : status,
      locationId: ((held ? existing?.locationId : locationId) ?? undefined) as Id<"locations"> | undefined,
      purchaseDate: purchaseDate ? utcMidnight(purchaseDate) : undefined,
      purchaseCostMinor: costMinor ?? undefined,
      purchaseCurrency: costMinor == null ? undefined : code,
      vendor: vendor.trim() || undefined,
      warrantyExpiresAt: warranty ? utcMidnight(warranty) : undefined,
      ownership: ownership === (existing?.ownership ?? "owned") ? undefined : ownership,
      notes: notes.trim() || undefined,
      serials,
      customFields: custom,
      extraFields: extras.filter((row) => row.label.trim()).map((row) => ({ label: row.label.trim(), value: row.value.trim() })),
    };
    setBusy(true);
    try {
      if (existing) {
        await update({ ...common, assetId: existing.id, costCenter: costCenter.trim() || null });
        router.back();
        return;
      }
      const { assetId: id } = await create({
        ...common,
        costCenter: costCenter.trim() || undefined,
        stockItemId: (stockItemId ?? undefined) as Id<"stockItems"> | undefined,
      });
      if (photoExtractionId) {
        try {
          await markPhotoApplied({ extractionId: photoExtractionId, assetId: id, attachPhoto });
        } catch (caught) {
          Alert.alert(
            "The asset was created, but the photo wasn't attached",
            `${errorMessage(caught)} You can attach photos from the asset page.`,
          );
        }
      }
      if (invoiceFile) {
        try {
          await uploadInvoice(convex, invoiceFile, { invoiceNumber: invoiceNumber.trim() || undefined, assetId: id });
        } catch (caught) {
          Alert.alert("The asset was created, but the invoice wasn't saved", `${errorMessage(caught)} Link the invoice from the asset page.`);
        }
      }
      router.back();
      router.push(routes.asset(id));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  // Step 1 for a new asset: which inventory item it comes from.
  if (showInventoryStep) {
    if (creatingStock) {
      return (
        <NewStockStep
          defaultName={stockSearch.trim()}
          categories={allCategories.filter((c) => c.kind === "both" && !c.isArchived)}
          defaultCurrency={defaultCurrency}
          onBack={() => setCreatingStock(false)}
          onCreate={async (input) => {
            const { stockItemId: id } = await createStock(input);
            setCreatingStock(false);
            await pickStockItem(id);
          }}
        />
      );
    }
    return (
      <>
        <SheetHeader title="Choose inventory item" />
        <FormScreen>
          <Section title="Pull from inventory">
            <Field placeholder="Search by SKU, name, or category" onChangeText={setStockSearch} autoCorrect={false} />
            {stock.status === "loading" ? <NavRow title="Loading inventory…" /> : null}
            {stockItems.map((item) => (
              <NavRow
                key={item.id}
                title={item.name}
                subtitle={[item.sku, item.categoryName].filter(Boolean).join(" · ")}
                value={`${Math.round(item.onHand ?? 0)} on hand`}
                onPress={() => void pickStockItem(item.id)}
              />
            ))}
            {stock.status === "ready" && stockItems.length === 0 ? (
              <NavRow
                title={stockSearch.trim() ? `No inventory item matches “${stockSearch.trim()}”.` : "No stocked asset items yet."}
                subtitle={can("inventory.write") ? "Add an “Assets and stock” item to inventory, or create a standalone asset below." : "Only admins and managers can add new inventory items."}
              />
            ) : null}
            {can("inventory.write") ? (
              <ActionRow icon="add" label={stockSearch.trim() ? `Add “${stockSearch.trim()}” to inventory` : "New inventory item"} onPress={() => setCreatingStock(true)} />
            ) : null}
            <SectionFooter>
              <Note>Shows Tagged assets and Assets and stock items. If stock is on hand at the asset's location, 1 unit is pulled automatically.</Note>
            </SectionFooter>
          </Section>
          <Section>
            {photoStatus.data?.enabled ? (
              <NavRow
                icon="camera"
                title="Read equipment or label photo (AI)"
                subtitle="Take or pick a photo to suggest make, model, category, and serials."
                onPress={startStandalone}
              />
            ) : null}
            <NavRow icon="tag" title="Standalone asset" onPress={startStandalone} />
            <SectionFooter>
              <Note>For one-off, fixed, or leased gear that isn't tracked by quantity in inventory.</Note>
            </SectionFooter>
          </Section>
          <ErrorNote message={error} />
        </FormScreen>
      </>
    );
  }

  const missing = [!tag.trim() && "an asset tag", !name.trim() && "a name", !categoryId && "a category"].filter(Boolean) as string[];
  const balance = selectedStock.data && locationId ? selectedStock.data.balances.find((row) => row.locationId === locationId)?.quantity ?? 0 : null;
  const stockHint = selectedStock.data
    ? locationId
      ? balance && balance >= 1
        ? `${Math.round(balance)} on hand here. 1 unit will be pulled from inventory.`
        : "0 on hand here. The asset will link to this item without changing stock."
      : selectedStock.data.balances.reduce((sum, row) => sum + row.quantity, 0) > 0
        ? "Choose a location with stock on hand to pull 1 unit from inventory."
        : "No stock on hand. The asset will link to this item without changing stock."
    : null;
  const categoryName = allCategories.find((c) => c.id === categoryId)?.name ?? "Category";

  const photoNeedsLocation = Boolean(!existing && photoStatus.data?.scopedLocationRequired && !locationId);
  const photoFlagCount = photoResult ? countAssetPhotoReviewFlags(photoResult) : 0;
  const photoDuplicateMap = new Map(photoDuplicateMatches.map((group) => [group.serialNormalized, group]));
  const duplicateBlocksSave = !existing && duplicateMatches.length > 0 && duplicateConfirmedSig !== duplicateSig;

  return (
    <>
      <SheetHeader
        title={existing ? "Edit asset" : "New asset"}
        confirm="Save"
        busy={busy}
        disabled={missing.length > 0 || duplicateBlocksSave}
        onConfirm={() => void save()}
      />
      <FormScreen key={formKey}>
        {!existing ? (
          <Section title="Inventory item">
            {selectedStock.data ? (
              <NavRow
                title={selectedStock.data.name}
                subtitle={`${selectedStock.data.sku} · ${Math.round(selectedStock.data.balances.reduce((sum, row) => sum + row.quantity, 0))} on hand`}
                value="Change"
                onPress={() => {
                  setStockItemId(null);
                  setStandalone(false);
                }}
              />
            ) : (
              <NavRow title="Standalone asset" value="Pull from inventory" onPress={() => setStandalone(false)} />
            )}
          </Section>
        ) : null}

        {!existing ? (
          <Section title="Equipment or label photo (AI)">
            {photoStatus.data && !photoStatus.data.enabled ? (
              <NavRow
                icon="warning"
                iconColor={theme.warning}
                title="AI photo reading is off"
                subtitle={photoStatus.data.disabledReason ?? "An admin can turn it on in Administration → AI."}
              />
            ) : (
              <>
                {photoNeedsLocation ? (
                  <NavRow
                    icon="warning"
                    iconColor={theme.warning}
                    title="Choose a location first"
                    subtitle="Pick an in-scope location under State below before reading a photo with AI."
                  />
                ) : null}
                <ActionRow
                  icon="camera"
                  label={photoUploading ? "Uploading photo…" : "Take equipment photo"}
                  disabled={photoUploading || photoNeedsLocation}
                  onPress={() => void captureEquipmentPhoto(true)}
                />
                <ActionRow
                  icon="photo"
                  label="Choose label photo"
                  disabled={photoUploading || photoNeedsLocation}
                  onPress={() => void captureEquipmentPhoto(false)}
                />
                {photoExtraction ? (
                  <>
                    <InfoRow label="Photo" value={photoExtraction.fileName} />
                    {photoExtraction.hasStoredPhoto ? (
                      <Switch label="Attach photo to asset" value={attachPhoto} onValueChange={setAttachPhoto} />
                    ) : null}
                    {photoExtraction.status === "reading" ? (
                      <InfoRow label="Status" value="Reading photo…" />
                    ) : null}
                    {photoExtraction.status === "failed" ? (
                      <>
                        <NavRow
                          icon="warning"
                          iconColor={theme.danger}
                          title="Could not read photo"
                          subtitle={`${photoExtraction.error ?? "Provider error."} Your manual edits below are kept.`}
                        />
                        <ActionRow
                          icon="refresh"
                          label={photoRetrying ? "Retrying…" : "Try again"}
                          disabled={photoRetrying}
                          onPress={() => void retryEquipmentPhoto()}
                        />
                      </>
                    ) : null}
                    {photoExtraction.status === "ready" && photoResult ? (
                      <>
                        {photoResult.readability === "unreadable" ? (
                          <NavRow
                            icon="warning"
                            iconColor={theme.warning}
                            title="Label could not be read"
                            subtitle={photoResult.photoNotes.join(" ") || "Take a sharper photo or enter details manually."}
                          />
                        ) : (
                          <InfoRow
                            label="Photo review"
                            value={
                              photoFlagCount > 0
                                ? `${photoFlagCount} ${photoFlagCount === 1 ? "item" : "items"} to verify`
                                : "Clear read"
                            }
                          />
                        )}
                        <PhotoFieldSuggestionRow
                          label="Manufacturer"
                          field={photoResult.manufacturer}
                          currentValue={make}
                          onApply={(value, uncertain) => {
                            setMake(value);
                            markFieldTouched("make");
                            markFieldUncertain("make", uncertain);
                            setFormKey((key) => key + 1);
                          }}
                        />
                        <PhotoFieldSuggestionRow
                          label="Model"
                          field={photoResult.model}
                          currentValue={model}
                          missingNote="No model name found on this photo. Enter it manually if known."
                          onApply={(value, uncertain) => {
                            setModel(value);
                            markFieldTouched("model");
                            markFieldUncertain("model", uncertain);
                            setFormKey((key) => key + 1);
                          }}
                        />
                        <PhotoFieldSuggestionRow
                          label="Category"
                          field={photoResult.categoryName}
                          currentValue={allCategories.find((c) => c.id === categoryId)?.name ?? ""}
                          missingNote="No active category matched. Choose one below."
                          onApply={
                            photoMatchedCategoryId
                              ? (_val, uncertain) => {
                                  setCategoryId(String(photoMatchedCategoryId));
                                  markFieldTouched("categoryId");
                                  markFieldUncertain("categoryId", uncertain);
                                }
                              : undefined
                          }
                        />
                        {photoResult.multipleSerialsNote ? (
                          <NavRow
                            icon="warning"
                            iconColor={theme.warning}
                            title="Multiple serials found"
                            subtitle={photoResult.multipleSerialsNote}
                          />
                        ) : null}
                        {photoResult.serials.map((candidate) => {
                          const included = selectedPhotoSerials.includes(candidate.value);
                          const isPrimary = primaryPhotoSerial === candidate.value;
                          const dup = photoDuplicateMap.get(candidate.normalized);
                          const parts = [
                            candidate.label,
                            candidate.status === "uncertain" ? "Uncertain — verify" : "Clear",
                            photoResult.serials.length > 1 && isPrimary ? "Primary" : null,
                            dup ? `Duplicate of ${dup.assets.map((a) => a.assetTag).join(", ")}` : null,
                            candidate.note,
                          ].filter(Boolean);
                          return (
                            <NavRow
                              key={candidate.normalized}
                              icon={dup || candidate.status === "uncertain" ? "warning" : included ? "checkCircle" : "sparkles"}
                              iconColor={dup || candidate.status === "uncertain" ? theme.warning : theme.tint}
                              title={candidate.value}
                              subtitle={parts.join(" · ")}
                              value={included ? (isPrimary && photoResult.serials.length > 1 ? "Primary" : "Selected") : "Add"}
                              onPress={() => {
                                const buttons: Array<{ text: string; style?: "cancel" | "destructive"; onPress?: () => void }> = [];
                                if (included) {
                                  if (photoResult.serials.length > 1 && !isPrimary) {
                                    buttons.push({ text: "Make primary", onPress: () => setPrimaryPhotoSerial(candidate.value) });
                                  }
                                  buttons.push({
                                    text: "Exclude serial",
                                    style: "destructive",
                                    onPress: () => {
                                      setSelectedPhotoSerials((curr) => {
                                        const next = curr.filter((s) => s !== candidate.value);
                                        if (primaryPhotoSerial === candidate.value) setPrimaryPhotoSerial(next[0] ?? null);
                                        return next;
                                      });
                                    },
                                  });
                                } else {
                                  buttons.push({
                                    text: "Include serial",
                                    onPress: () => {
                                      setSelectedPhotoSerials((curr) => [...curr, candidate.value]);
                                      if (!primaryPhotoSerial) setPrimaryPhotoSerial(candidate.value);
                                    },
                                  });
                                }
                                if (dup?.assets[0]) {
                                  const firstAsset = dup.assets[0];
                                  buttons.push({
                                    text: `Open ${firstAsset.assetTag}`,
                                    onPress: () => router.push(routes.asset(firstAsset.assetId)),
                                  });
                                }
                                buttons.push({ text: "Cancel", style: "cancel" });
                                Alert.alert(candidate.value, parts.join("\n"), buttons);
                              }}
                            />
                          );
                        })}
                        {photoResult.serials.length > 0 ? (
                          <ActionRow
                            icon="sparkles"
                            label={
                              selectedPhotoSerials.length <= 1
                                ? "Use selected serial"
                                : `Use ${selectedPhotoSerials.length} selected serials`
                            }
                            disabled={selectedPhotoSerials.length === 0}
                            onPress={applySelectedPhotoSerials}
                          />
                        ) : null}
                        <ActionRow
                          icon="refresh"
                          label={photoRetrying ? "Reading…" : "Read again"}
                          disabled={photoRetrying}
                          onPress={() => void retryEquipmentPhoto()}
                        />
                      </>
                    ) : null}
                  </>
                ) : null}
              </>
            )}
            <ErrorNote message={photoError} />
            {photoResult?.photoNotes.length && photoResult.readability !== "unreadable" ? (
              <SectionFooter>
                <Note>{photoResult.photoNotes.join(" ")}</Note>
              </SectionFooter>
            ) : null}
          </Section>
        ) : null}

        {!existing && duplicateMatches.length > 0 ? (
          <Section title="Duplicate serial found">
            {duplicateMatches.flatMap((group) =>
              group.assets.map((asset) => (
                <NavRow
                  key={`${group.serialNormalized}:${asset.assetId}`}
                  icon="warning"
                  iconColor={theme.warning}
                  title={`${asset.assetTag} · ${asset.name}`}
                  subtitle={[
                    `Serial ${group.serialRaw}`,
                    asset.locationName,
                    asset.isArchived ? "Archived" : ASSET_STATUS_LABELS[asset.status],
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  onPress={() => {
                    if (router.canDismiss()) router.dismiss();
                    router.push(routes.asset(asset.assetId));
                  }}
                />
              )),
            )}
            <Switch
              label="Create anyway after reviewing duplicate"
              value={duplicateConfirmedSig === duplicateSig}
              onValueChange={(checked) => setDuplicateConfirmedSig(checked ? duplicateSig : null)}
            />
            <SectionFooter>
              <Note>Tap an existing asset above to inspect it before saving a duplicate serial.</Note>
            </SectionFooter>
          </Section>
        ) : null}

        <Section title="Identity">
          <Row spacing={8} alignment="center">
            <Field placeholder="Asset tag" defaultValue={tag} onChangeText={setTag} autoCapitalize="characters" autoCorrect={false} />
            <ActionRow icon="scan" label="Scan" onPress={() => void scanInto("tag")} />
          </Row>
          <Field
            placeholder="Name, e.g. Priya's MacBook Pro"
            defaultValue={name}
            onChangeText={(value) => {
              setName(value);
              markFieldTouched("name");
            }}
          />
          <Picker
            selectedValue={categoryId ?? ""}
            onValueChange={(value) => {
              setCategoryId(value ? String(value) : null);
              markFieldTouched("categoryId");
            }}
          >
            <Picker.Item label="Category: choose…" value="" />
            {assetCategories.map((category) => (
              <Picker.Item key={category.id} label={`Category: ${category.name}`} value={category.id} />
            ))}
          </Picker>
          {uncertainFields.has("categoryId") ? (
            <SectionFooter>
              <Note>Category came from an uncertain photo suggestion — verify before saving.</Note>
            </SectionFooter>
          ) : missing.length > 0 ? (
            <SectionFooter>
              <Note>{`Add ${missing.join(", ")} to save.`}</Note>
            </SectionFooter>
          ) : existing && tag.trim() !== existing.assetTag ? (
            <SectionFooter>
              <Note>{`Labels printed with ${existing.assetTag} will still scan.`}</Note>
            </SectionFooter>
          ) : null}
        </Section>

        {fields.length > 0 ? (
          <Section title={`${categoryName} fields`}>
            {fields.map((field) => {
              const label = field.label + (field.required ? " *" : "");
              const value = fieldValues[field.key] ?? "";
              const set = (next: string) => setFieldValues((current) => ({ ...current, [field.key]: next }));
              const fieldKey = `${categoryId ?? "none"}:${field.key}`;
              if (field.fieldType === "select") {
                return (
                  <Picker key={fieldKey} selectedValue={value} onValueChange={(next) => set(String(next))}>
                    <Picker.Item label={`${label}: none`} value="" />
                    {field.allowedValues.map((option) => (
                      <Picker.Item key={option} label={`${label}: ${option}`} value={option} />
                    ))}
                  </Picker>
                );
              }
              if (field.fieldType === "boolean") {
                return <Switch key={fieldKey} label={label} value={value === "true"} onValueChange={(on) => set(on ? "true" : "false")} />;
              }
              if (field.fieldType === "date") {
                const [y, m, d] = value.split("-").map(Number);
                return (
                  <DateRow
                    key={fieldKey}
                    title={label}
                    value={y && m && d ? new Date(y, m - 1, d) : null}
                    onChange={(date) =>
                      set(date ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}` : "")
                    }
                  />
                );
              }
              return (
                <Field
                  key={fieldKey}
                  label={label}
                  defaultValue={value}
                  onChangeText={set}
                  keyboardType={field.fieldType === "number" ? "decimal-pad" : "default"}
                />
              );
            })}
          </Section>
        ) : null}

        <Section title="State">
          <Picker selectedValue={status} enabled={!held} onValueChange={(value) => setStatus(value as AssetStatus)}>
            {statusChoices.map((value) => (
              <Picker.Item key={value} label={`Status: ${ASSET_STATUS_LABELS[value]}`} value={value} />
            ))}
          </Picker>
          <Picker selectedValue={condition} onValueChange={(value) => setCondition(value as AssetCondition)}>
            {ASSET_CONDITIONS.map((value) => (
              <Picker.Item key={value} label={`Condition: ${ASSET_CONDITION_LABELS[value]}`} value={value} />
            ))}
          </Picker>
          {held ? null : <LocationPicker value={locationId} onChange={setLocationId} noneLabel="Location: none" />}
          {held ? (
            <SectionFooter>
              <Note>Return the asset to change its status, or move it with a transfer.</Note>
            </SectionFooter>
          ) : stockHint ? (
            <SectionFooter>
              <Note>{stockHint}</Note>
            </SectionFooter>
          ) : null}
        </Section>

        <Section title="Hardware">
          <Field
            label={uncertainFields.has("make") ? "Make (verify)" : "Make"}
            defaultValue={make}
            onChangeText={(value) => {
              setMake(value);
              markFieldTouched("make");
            }}
          />
          <Field
            label={uncertainFields.has("model") ? "Model (verify)" : "Model"}
            defaultValue={model}
            onChangeText={(value) => {
              setModel(value);
              markFieldTouched("model");
            }}
          />
          <Row spacing={8} alignment="center">
            <Field
              placeholder={uncertainFields.has("serials") ? "Primary serial (verify)" : "Primary serial number"}
              defaultValue={serial}
              onChangeText={(value) => {
                setSerial(value);
                markFieldTouched("serials");
              }}
              autoCapitalize="characters"
              autoCorrect={false}
            />
            <ActionRow icon="scan" label="Scan" onPress={() => void scanInto("serial")} />
          </Row>
          {extraSerials.map((extraSerial, index) => (
            <Row key={index} spacing={8} alignment="center">
              <Field
                placeholder={`Additional serial ${index + 1}`}
                defaultValue={extraSerial}
                onChangeText={(value) => {
                  setExtraSerials((rows) => rows.map((row, i) => (i === index ? value : row)));
                  markFieldTouched("serials");
                }}
                autoCapitalize="characters"
                autoCorrect={false}
              />
              <ActionRow
                icon="check"
                label="Primary"
                onPress={() => {
                  const promoted = extraSerials[index] ?? "";
                  const prevPrimary = serial;
                  setSerial(promoted);
                  setExtraSerials((rows) => rows.map((row, i) => (i === index ? prevPrimary : row)));
                  markFieldTouched("serials");
                  setFormKey((key) => key + 1);
                }}
              />
              <ActionRow
                icon="remove"
                label=""
                destructive
                onPress={() => {
                  setExtraSerials((rows) => rows.filter((_, i) => i !== index));
                  markFieldTouched("serials");
                  setFormKey((key) => key + 1);
                }}
              />
            </Row>
          ))}
          {1 + extraSerials.length < ASSET_PHOTO_MAX_SERIALS ? (
            <ActionRow
              icon="add"
              label="Add another serial"
              onPress={() => {
                setExtraSerials((rows) => [...rows, ""]);
                markFieldTouched("serials");
              }}
            />
          ) : null}
          {uncertainFields.has("make") || uncertainFields.has("model") || uncertainFields.has("serials") ? (
            <SectionFooter>
              <Note>Fields marked (verify) came from an uncertain photo suggestion. Double-check characters before saving.</Note>
            </SectionFooter>
          ) : null}
        </Section>

        <Section title="Ownership and purchase">
          <Picker selectedValue={ownership} onValueChange={(value) => setOwnership(value as AssetOwnership)}>
            {ASSET_OWNERSHIP.map((value) => (
              <Picker.Item key={value} label={`Ownership: ${ASSET_OWNERSHIP_LABELS[value]}`} value={value} />
            ))}
          </Picker>
          <Field label="Vendor" defaultValue={vendor} onChangeText={setVendor} />
          <Row spacing={8} alignment="center">
            <Field label={ownership === "owned" ? "Cost" : "Buyout value"} placeholder="1299.00" defaultValue={cost} onChangeText={setCost} keyboardType="decimal-pad" />
            <Field placeholder={defaultCurrency} defaultValue={currency} onChangeText={(value) => setCurrency(value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3))} autoCapitalize="characters" maxLength={3} />
          </Row>
          <Field
            label="Cost center"
            placeholder={existing && !existing.costCenter && existing.chargedCostCenter ? `Holder's: ${existing.chargedCostCenter}` : "Holder's cost center"}
            defaultValue={costCenter}
            onChangeText={setCostCenter}
          />
          <DateRow title="Purchase date" value={purchaseDate} onChange={setPurchaseDate} />
          <DateRow title="Warranty ends" value={warranty} onChange={setWarranty} />
          <Row spacing={8} alignment="center">
            {[1, 2, 3].map((yrs) => (
              <ActionRow
                key={yrs}
                label={`+${yrs} yr`}
                onPress={() => {
                  const base = purchaseDate ? new Date(purchaseDate.getTime()) : new Date();
                  base.setFullYear(base.getFullYear() + yrs);
                  setWarranty(base);
                }}
              />
            ))}
          </Row>
          <SectionFooter>
            <Note>
              {ownership === "owned"
                ? "Cost and currency are saved together. Leave the cost blank if you don't have it yet."
                : "Not depreciated. Keep the lease terms on a lease contract on the web."}
            </Note>
          </SectionFooter>
        </Section>

        <Section title="Custom fields">
          {extras.map((row, index) => (
            <Row key={index} spacing={8} alignment="center">
              <Field
                placeholder="Name"
                defaultValue={row.label}
                onChangeText={(label) => setExtras((rows) => rows.map((r, i) => (i === index ? { ...r, label } : r)))}
              />
              <Field
                placeholder="Value"
                defaultValue={row.value}
                onChangeText={(value) => setExtras((rows) => rows.map((r, i) => (i === index ? { ...r, value } : r)))}
              />
              <ActionRow
                icon="remove"
                label=""
                destructive
                onPress={() => {
                  setExtras((rows) => rows.filter((_, i) => i !== index));
                  setFormKey((key) => key + 1);
                }}
              />
            </Row>
          ))}
          {extras.length < 20 ? <ActionRow icon="add" label="Add custom field" onPress={() => setExtras((rows) => [...rows, { label: "", value: "" }])} /> : null}
          <SectionFooter>
            <Note>Anything else worth noting on this record. Searchable.</Note>
          </SectionFooter>
        </Section>

        {!existing && has("invoices") ? (
          <Section title="Invoice">
            {invoiceFile ? <NavRow icon="document" title={invoiceFile.name} value="Remove" onPress={() => setInvoiceFile(null)} /> : null}
            <ActionRow icon="upload" label={invoiceFile ? "Choose another file…" : "Attach invoice…"} onPress={() => void pickInvoice()} />
            <Field label="Invoice number" placeholder="INV-1042" defaultValue={invoiceNumber} onChangeText={setInvoiceNumber} autoCorrect={false} />
            <SectionFooter>
              <Note>Optional. PDF, JPEG, PNG or WebP, up to 25 MB. The same file or number is stored once.</Note>
            </SectionFooter>
          </Section>
        ) : null}

        <Section title="Notes">
          <Field placeholder="Anything worth knowing about this asset" defaultValue={notes} onChangeText={setNotes} multiline numberOfLines={4} />
        </Section>
        <ErrorNote message={error} />
        {busy ? (
          <Section>
            <Text textStyle={{ color: theme.secondaryText }}>Saving…</Text>
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}

/** A new "Assets and stock" inventory item, created before the asset that pulls from it. */
function NewStockStep({
  defaultName,
  categories,
  defaultCurrency,
  onBack,
  onCreate,
}: {
  defaultName: string;
  categories: { id: string; name: string }[];
  defaultCurrency: string;
  onBack: () => void;
  onCreate: (input: {
    sku: string;
    name: string;
    unit?: string;
    categoryId?: Id<"categories">;
    reorderPoint?: number;
    unitCostMinor?: number;
    unitCurrency?: string;
  }) => Promise<void>;
}) {
  const [sku, setSku] = useState("");
  const [name, setName] = useState(defaultName);
  const [categoryId, setCategoryId] = useState("");
  const [unit, setUnit] = useState("each");
  const [reorder, setReorder] = useState("");
  const [cost, setCost] = useState("");
  const [currency, setCurrency] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    let reorderPoint: number | undefined;
    if (reorder.trim()) {
      const value = Number(reorder);
      if (!Number.isInteger(value) || value < 0) return setError("Reorder point must be a whole number.");
      reorderPoint = value;
    }
    let unitCostMinor: number | undefined;
    if (cost.trim()) {
      const value = parseMoneyToMinor(cost);
      if (value == null) return setError("Enter the unit cost as a number.");
      if (value < 0) return setError("Unit cost can't be negative.");
      unitCostMinor = value;
    }
    const code = (currency.trim() || defaultCurrency).toUpperCase();
    if (unitCostMinor != null && code.length !== 3) return setError("Currency must be a 3-letter code, like USD.");
    setBusy(true);
    try {
      await onCreate({
        sku: sku.trim(),
        name: name.trim(),
        unit: unit.trim() || undefined,
        categoryId: (categoryId || undefined) as Id<"categories"> | undefined,
        reorderPoint,
        unitCostMinor,
        unitCurrency: unitCostMinor == null ? undefined : code,
      });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SheetHeader title="New inventory item" cancelLabel="Back" onCancel={onBack} confirm="Continue" busy={busy} disabled={!sku.trim() || !name.trim()} onConfirm={() => void submit()} />
      <FormScreen>
        <Section title="Inventory item">
          <Field label="SKU" placeholder="MBP-14-M4" onChangeText={setSku} autoCapitalize="characters" autoCorrect={false} />
          <Field label="Name" placeholder="MacBook Pro 14" defaultValue={defaultName} onChangeText={setName} />
          <Picker selectedValue={categoryId} onValueChange={(value) => setCategoryId(String(value))}>
            <Picker.Item label="Category: none" value="" />
            {categories.map((category) => (
              <Picker.Item key={category.id} label={`Category: ${category.name}`} value={category.id} />
            ))}
          </Picker>
          <SectionFooter>
            <Note>Uses an “Assets and stock” category so it appears here and pre-fills the asset category.</Note>
          </SectionFooter>
        </Section>
        <Section title="Stock details">
          <Field label="Unit" placeholder="each" defaultValue="each" onChangeText={setUnit} />
          <Field label="Reorder at" placeholder="Optional" onChangeText={setReorder} keyboardType="number-pad" />
          <Row spacing={8} alignment="center">
            <Field label="Unit cost" placeholder="1299.00" onChangeText={setCost} keyboardType="decimal-pad" />
            <Field placeholder={defaultCurrency} onChangeText={(value) => setCurrency(value.toUpperCase())} autoCapitalize="characters" maxLength={3} />
          </Row>
        </Section>
        <ErrorNote message={error} />
        <Section>
          <ActionRow label="Back to inventory list" icon="chevronLeft" onPress={onBack} />
        </Section>
      </FormScreen>
    </>
  );
}

/** One suggested field row inside the mobile photo review section. */
function PhotoFieldSuggestionRow({
  label,
  field,
  currentValue,
  missingNote,
  onApply,
}: {
  label: string;
  field: AssetPhotoField<string>;
  currentValue: string;
  missingNote?: string;
  onApply?: (value: string, uncertain: boolean) => void;
}) {
  const theme = useTheme();
  const applied = Boolean(field.value && currentValue.trim() === field.value);
  const statusText =
    field.status === "clear" ? "Clear" : field.status === "uncertain" ? "Uncertain — verify" : "Not found";
  const subtitle = [
    statusText,
    field.sourceText ? `Label: “${field.sourceText}”` : null,
    field.note ?? (!field.value ? missingNote : null),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <NavRow
      icon={field.status === "uncertain" ? "warning" : applied ? "checkCircle" : "sparkles"}
      iconColor={field.status === "uncertain" ? theme.warning : applied ? theme.success : theme.secondaryText}
      title={`${label}: ${field.value ?? "Not visible"}`}
      subtitle={subtitle}
      value={field.value && onApply ? (applied ? "In form" : field.status === "uncertain" ? "Use & verify" : "Use") : undefined}
      onPress={
        field.value && onApply && !applied
          ? () => onApply(field.value!, field.status === "uncertain")
          : undefined
      }
    />
  );
}

/** A stored custom-field JSON value as the text the form edits. */
function plain(json: string) {
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value === "string") return value;
    if (typeof value === "boolean") return value ? "true" : "false";
    if (typeof value === "number") return String(value);
  } catch {
    // Not JSON.
  }
  return "";
}
