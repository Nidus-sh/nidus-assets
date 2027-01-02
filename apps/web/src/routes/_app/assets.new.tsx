import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { useMyAccess } from "~/components/access-gate";
import {
  ASSET_CONDITIONS,
  ASSET_CONDITION_LABELS,
  ASSET_PHOTO_MAX_SERIALS,
  ASSET_STATUSES,
  ASSET_STATUS_LABELS,
  cleanExtraFields,
  normalizeSerial,
  readConvexError,
  stockLevel,
  validateMoney,
  type AssetOwnership,
  type AssetPhotoDraft,
  type AssetPhotoDraftField,
  type AssetSerialDraft,
  type AssetStatus,
  type ExtraField,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { AlertTriangle, ArrowLeft, Camera, Check, ExternalLink, PackagePlus, Plus, Tag, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { invoiceFileError, invoiceFileType, invoiceSaveMessage, postInvoiceFile, prepareInvoiceFile, INVOICE_ACCEPT } from "~/lib/invoice-file";
import { BlockSkeleton, PageSkeleton } from "~/components/loading";
import { AssetPhotoReader } from "~/components/asset-photo-reader";
import { buildCustomFields, CustomFieldControl, minorUnits, shownValue, utcDateMs } from "~/components/category-fields";
import { CheckField } from "~/components/check-field";
import { ExtraFieldsEditor } from "~/components/extra-fields-editor";
import { WarrantyPresetButtons } from "~/components/warranty-presets";
import { costLabel, OwnershipField } from "~/components/asset-edit-form";
import { track } from "~/lib/analytics";
import { buildSubmitSerials, duplicateSerialSignature, normalizeSerialDraftList } from "~/lib/asset-photo";
import { useDebounced } from "~/lib/use-debounced";
import { OptionSelect } from "~/components/option-select";
import { CategoryPicker, LocationPicker } from "~/components/catalog-pickers";
import { ScopeNotice } from "~/components/scope-notice";
import { CreateStockItemDialog } from "~/components/stock-create-form";
import { LevelBadge } from "~/components/stock-level";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { FilePicker } from "~/components/file-picker";
import { Input } from "~/components/ui/input";
import { VendorInput } from "~/components/vendor-picker";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";
import {
  FilterSelect,
  Page,
  PageHeader,
  SearchInput,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  clickableRow,
} from "~/components/page-kit";
import { SettingsSection } from "~/components/settings-section";
import { cn } from "~/lib/utils";

export const Route = createFileRoute("/_app/assets/new")({
  validateSearch: (search: Record<string, unknown>): { photo?: boolean } =>
    search.photo === true || search.photo === "1" || search.photo === 1 ? { photo: true } : {},
  head: () => ({ meta: [{ title: "New asset · Nidus" }] }),
  component: NewAssetPage,
});

const editableStatuses = ASSET_STATUSES.filter((status) => status !== "assigned");

type StockFilter = "all" | "in_stock" | "low" | "out";
type NewAssetStep = { kind: "pick" } | { kind: "inventory"; stockItemId: string } | { kind: "standalone" };

function NewAssetPage() {
  const navigate = useNavigate();
  const { photo: startWithPhoto } = Route.useSearch();
  const access = useMyAccess();
  const categories = useQuery(api.categories.list, {});
  const locations = useQuery(api.locations.list, {});
  const stockList = useQuery(api.stock.list, {});
  const photoStatus = useQuery(api.assetPhotoImport.status, {});
  const create = useMutation(api.assets.create);
  const generateUploadUrl = useMutation(api.invoices.generateUploadUrl);
  const saveInvoice = useMutation(api.invoices.save);
  const markPhotoApplied = useMutation(api.assetPhotoImport.markApplied);

  const [step, setStep] = useState<NewAssetStep>(() => (startWithPhoto ? { kind: "standalone" } : { kind: "pick" }));
  const selectedStockItemId = step.kind === "inventory" ? step.stockItemId : null;
  const [creatingStock, setCreatingStock] = useState(false);
  const [suggestedStockName, setSuggestedStockName] = useState("");
  const [stockQuery, setStockQuery] = useState("");
  const [stockCategory, setStockCategory] = useState("all");
  const [stockFilter, setStockFilter] = useState<StockFilter>("all");
  const prefilledForId = useRef<string | null>(null);
  const tagPrefilledForId = useRef<string | null>(null);
  const assetTagInputRef = useRef<HTMLInputElement>(null);
  const prevStepKey = useRef<string>(startWithPhoto ? "standalone" : "pick");

  const [assetTag, setAssetTag] = useState("");
  const [name, setName] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [locationId, setLocationId] = useState("");
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [serials, setSerials] = useState<AssetSerialDraft[]>([{ serialRaw: "", isPrimary: true }]);
  const [photoExtractionId, setPhotoExtractionId] = useState<Id<"assetPhotoExtractions"> | null>(null);
  const [attachPhoto, setAttachPhoto] = useState(true);
  const [touchedPhotoFields, setTouchedPhotoFields] = useState<Set<AssetPhotoDraftField>>(() => new Set());
  const [uncertainFields, setUncertainFields] = useState<Set<AssetPhotoDraftField>>(() => new Set());
  const [duplicateConfirmedSig, setDuplicateConfirmedSig] = useState<string | null>(null);
  const [condition, setCondition] = useState<(typeof ASSET_CONDITIONS)[number]>("good");
  const [status, setStatus] = useState<(typeof editableStatuses)[number]>("in_stock");
  const [ownership, setOwnership] = useState<AssetOwnership>("owned");
  const [purchaseDate, setPurchaseDate] = useState("");
  const [purchaseCost, setPurchaseCost] = useState("");
  const [purchaseCurrency, setPurchaseCurrency] = useState("");
  const [vendor, setVendor] = useState("");
  const [costCenter, setCostCenter] = useState("");
  const [warranty, setWarranty] = useState("");
  const [notes, setNotes] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceFile, setInvoiceFile] = useState<File | null>(null);
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [extra, setExtra] = useState<ExtraField[]>([]);
  const [pending, setPending] = useState(false);

  const stockDetail = useQuery(
    api.stock.get,
    selectedStockItemId ? { stockItemId: selectedStockItemId as never } : "skip",
  );
  const suggestedTags = useQuery(
    api.stock.suggestAssetTags,
    selectedStockItemId ? { stockItemId: selectedStockItemId as never, count: 1 } : "skip",
  );
  const category = useQuery(api.categories.get, categoryId ? { categoryId: categoryId as never } : "skip");
  const activeLocations = useMemo(
    () => (locations?.locations ?? []).filter((location) => !location.isArchived),
    [locations],
  );
  const serialCheckInput = useMemo(
    () => serials.map((row) => row.serialRaw.trim()).filter((raw) => normalizeSerial(raw).length > 0),
    [serials],
  );
  const serialCheckKey = useDebounced(serialCheckInput.join("\n"), 250);
  const serialCheckArgs = useMemo(
    () => (serialCheckKey ? { serials: serialCheckKey.split("\n") } : "skip"),
    [serialCheckKey],
  );
  const serialCheck = useQuery(api.assetPhotoImport.checkSerials, serialCheckArgs);
  const duplicateMatches = useMemo(
    () =>
      (serialCheck?.matches ?? []).map((group) => ({
        serialRaw: group.serialRaw,
        serialNormalized: group.serialNormalized,
        assets: group.assets.map((asset) => ({ ...asset, assetId: String(asset.assetId) })),
      })),
    [serialCheck?.matches],
  );
  const duplicateSig = useMemo(() => duplicateSerialSignature(duplicateMatches), [duplicateMatches]);

  const markFieldTouched = useCallback((field: AssetPhotoDraftField) => {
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
  }, []);

  const markFieldUncertain = useCallback((field: AssetPhotoDraftField, uncertain: boolean) => {
    setUncertainFields((prev) => {
      const next = new Set(prev);
      if (uncertain) next.add(field);
      else next.delete(field);
      return next;
    });
  }, []);

  // Auto-select the single in-scope location for location-scoped callers when none is chosen yet.
  useEffect(() => {
    if (!photoStatus?.scopedLocationRequired || locationId || activeLocations.length !== 1) return;
    setLocationId(activeLocations[0]!.id);
  }, [photoStatus?.scopedLocationRequired, locationId, activeLocations]);

  const handlePhotoAutoApply = useCallback((next: AssetPhotoDraft, applied: AssetPhotoDraftField[]) => {
    if (applied.includes("name")) setName(next.name);
    if (applied.includes("make")) setMake(next.make);
    if (applied.includes("model")) setModel(next.model);
    if (applied.includes("categoryId")) {
      setCategoryId(next.categoryId);
      setCustom({});
    }
    if (applied.includes("serials")) setSerials(normalizeSerialDraftList(next.serials));
  }, []);

  const photoDraft: AssetPhotoDraft = useMemo(
    () => ({ name, make, model, categoryId, serials }),
    [name, make, model, categoryId, serials],
  );

  const assetCategories = useMemo(
    () => (categories?.categories ?? []).filter((item) => !item.isArchived && item.kind !== "stock"),
    [categories],
  );
  const assetCategoryIds = useMemo(() => new Set(assetCategories.map((item) => item.id)), [assetCategories]);
  const bothCategories = useMemo(
    () => (categories?.categories ?? []).filter((item) => !item.isArchived && item.kind === "both"),
    [categories],
  );
  const stockRows = useMemo(
    () =>
      (stockList?.items ?? []).filter(
        (item) => item.categoryId !== null && assetCategoryIds.has(item.categoryId),
      ),
    [stockList, assetCategoryIds],
  );
  const inventoryCategories = useMemo(
    () => [...new Set(stockRows.map((row) => row.categoryName).filter((value): value is string => Boolean(value)))].sort(),
    [stockRows],
  );
  const stockTotals = useMemo(() => {
    let units = 0;
    let inStock = 0;
    let low = 0;
    let out = 0;
    for (const row of stockRows) {
      units += row.onHand;
      if (row.onHand > 0) inStock += 1;
      const level = stockLevel(row.onHand, row.effectiveReorderPoint);
      if (level === "low") low += 1;
      if (level === "out") out += 1;
    }
    return { units, inStock, low, out };
  }, [stockRows]);
  const visibleStockRows = useMemo(() => {
    const term = stockQuery.trim().toLowerCase();
    return stockRows
      .filter((row) => {
        if (stockFilter === "all") return true;
        if (stockFilter === "in_stock") return row.onHand > 0;
        return stockLevel(row.onHand, row.effectiveReorderPoint) === stockFilter;
      })
      .filter((row) => (stockCategory === "all" ? true : row.categoryName === stockCategory))
      .filter(
        (row) =>
          !term ||
          row.sku.toLowerCase().includes(term) ||
          row.name.toLowerCase().includes(term) ||
          (row.categoryName ?? "").toLowerCase().includes(term),
      )
      .sort((left, right) => left.sku.localeCompare(right.sku));
  }, [stockRows, stockFilter, stockCategory, stockQuery]);

  // Move focus to the first form input when entering the asset details step.
  const stepKey = step.kind === "inventory" ? `inventory:${step.stockItemId}` : step.kind;
  useEffect(() => {
    if (step.kind !== "pick" && prevStepKey.current !== stepKey) {
      const frame = requestAnimationFrame(() => assetTagInputRef.current?.focus());
      prevStepKey.current = stepKey;
      return () => cancelAnimationFrame(frame);
    }
    prevStepKey.current = stepKey;
  }, [step.kind, stepKey]);

  // Pre-fill asset fields once per selected inventory item.
  useEffect(() => {
    if (!selectedStockItemId || !stockDetail || prefilledForId.current === selectedStockItemId) return;
    prefilledForId.current = selectedStockItemId;
    setName(stockDetail.name);
    const matchingAssetCategory =
      stockDetail.categoryId && assetCategories.some((cat) => cat.id === stockDetail.categoryId)
        ? stockDetail.categoryId
        : "";
    setCategoryId(matchingAssetCategory);
    setCustom({});
    setCondition((stockDetail.condition as (typeof ASSET_CONDITIONS)[number] | null) ?? "good");
    if (stockDetail.unitCostMinor !== null && stockDetail.unitCurrency) {
      setPurchaseCost((stockDetail.unitCostMinor / 100).toFixed(2));
      setPurchaseCurrency(stockDetail.unitCurrency);
    } else {
      setPurchaseCost("");
      setPurchaseCurrency("");
    }
    const stockedLocation = stockDetail.balances.find((balance) => balance.quantity > 0);
    setLocationId(stockedLocation ? stockedLocation.locationId : "");
  }, [selectedStockItemId, stockDetail, assetCategories]);

  // Pre-fill the suggested asset tag once per selected inventory item if the user hasn't typed one yet.
  useEffect(() => {
    if (!selectedStockItemId || !suggestedTags || tagPrefilledForId.current === selectedStockItemId) return;
    tagPrefilledForId.current = selectedStockItemId;
    if (suggestedTags[0] && !assetTag.trim()) {
      setAssetTag(suggestedTags[0]);
    }
  }, [selectedStockItemId, suggestedTags, assetTag]);

  function selectStockItem(id: string) {
    if (id === selectedStockItemId) return;
    prefilledForId.current = null;
    tagPrefilledForId.current = null;
    setAssetTag("");
    setStep({ kind: "inventory", stockItemId: id });
  }

  function startStandalone() {
    prefilledForId.current = null;
    tagPrefilledForId.current = null;
    setAssetTag("");
    setName("");
    setCategoryId("");
    setLocationId(photoStatus?.scopedLocationRequired && activeLocations.length === 1 ? activeLocations[0]!.id : "");
    setCondition("good");
    setPurchaseCost("");
    setPurchaseCurrency("");
    setCustom({});
    setStep({ kind: "standalone" });
  }

  function backToPicker() {
    prefilledForId.current = null;
    tagPrefilledForId.current = null;
    setStep({ kind: "pick" });
  }

  function pickStockFilter(next: StockFilter) {
    setStockFilter((current) => (current === next && next !== "all" ? "all" : next));
  }

  function openCreateStock(initialName = "") {
    setSuggestedStockName(initialName);
    setCreatingStock(true);
  }

  if (access === undefined || categories === undefined || locations === undefined || stockList === undefined) {
    return <PageSkeleton variant="list" label="Loading inventory…" />;
  }
  if (!access.permissions.includes("assets.write")) {
    return (
      <Alert>
        <AlertTitle>You cannot create assets</AlertTitle>
        <AlertDescription>Creating an asset requires permission to write the catalog.</AlertDescription>
      </Alert>
    );
  }

  const canWriteInventory = access.permissions.includes("inventory.write");
  const fields = (category?.fields ?? []).filter((field) => !field.isArchived);
  const selectedSummary = selectedStockItemId
    ? stockList.items.find((item) => item.id === selectedStockItemId) ?? null
    : null;
  const totalOnHand = stockDetail
    ? stockDetail.balances.reduce((sum, balance) => sum + balance.quantity, 0)
    : (selectedSummary?.onHand ?? 0);
  const onHandAtLocation = locationId && stockDetail
    ? (stockDetail.balances.find((balance) => balance.locationId === locationId)?.quantity ?? 0)
    : 0;
  const locationHint = !selectedStockItemId
    ? null
    : locationId
      ? onHandAtLocation >= 1
        ? `${onHandAtLocation} on hand here. 1 unit will be pulled from inventory.`
        : "0 on hand here. The asset will link to this item without changing stock."
      : totalOnHand > 0
        ? "Choose a location with stock on hand to pull 1 unit from inventory."
        : "No stock on hand. The asset will link to this item without changing stock.";

  if (step.kind === "pick") {
    return (
      <>
        <Page>
          <PageHeader
            breadcrumbs={[
              <Link to="/assets" className="hover:text-foreground hover:underline">
                Assets
              </Link>,
              "New asset",
            ]}
            title="New asset"
            description="Step 1 of 2 · Pick stocked hardware below to pull and tag, or create a standalone asset."
            actions={
              <>
                <Button type="button" variant="outline" asChild>
                  <Link to="/assets">Cancel</Link>
                </Button>
                {canWriteInventory ? (
                  <Button type="button" variant="outline" onClick={() => openCreateStock()}>
                    <PackagePlus />
                    New item
                  </Button>
                ) : null}
                {photoStatus?.enabled ? (
                  <Button type="button" variant="outline" onClick={startStandalone}>
                    <Camera />
                    From photo (AI)
                  </Button>
                ) : null}
                <Button type="button" variant="outline" onClick={startStandalone}>
                  <Tag />
                  Standalone asset
                </Button>
              </>
            }
          />
          <NewAssetStepBanner activeStep={1} />
          <ScopeNotice />

          <StatGrid>
            <StatTile
              label="Items"
              value={stockRows.length}
              onClick={() => pickStockFilter("all")}
              active={stockFilter === "all"}
            />
            <StatTile
              label="In stock"
              value={stockTotals.inStock}
              hint={`${stockTotals.units} units on hand`}
              onClick={() => pickStockFilter("in_stock")}
              active={stockFilter === "in_stock"}
            />
            <StatTile
              label="Low stock"
              hint={`At or below reorder point (default ${stockList.defaultReorderPoint})`}
              value={stockTotals.low}
              tone={stockTotals.low > 0 ? "warn" : undefined}
              onClick={() => pickStockFilter("low")}
              active={stockFilter === "low"}
            />
            <StatTile
              label="Out of stock"
              value={stockTotals.out}
              tone={stockTotals.out > 0 ? "bad" : undefined}
              onClick={() => pickStockFilter("out")}
              active={stockFilter === "out"}
            />
          </StatGrid>

          <div className="flex flex-col gap-3">
            <search aria-label="Filter inventory items">
              <Toolbar>
                <SearchInput
                  value={stockQuery}
                  onChange={setStockQuery}
                  placeholder="Search SKU, name, or category"
                  label="Search inventory"
                />
                <FilterSelect
                  ariaLabel="Category"
                  value={stockCategory}
                  onValueChange={setStockCategory}
                  options={[
                    { value: "all", label: "All categories" },
                    ...inventoryCategories.map((catName) => ({ value: catName, label: catName })),
                  ]}
                />
                <FilterSelect
                  ariaLabel="Stock level"
                  value={stockFilter}
                  onValueChange={(value) => setStockFilter(value as StockFilter)}
                  options={[
                    { value: "all", label: "Any level" },
                    { value: "in_stock", label: "In stock" },
                    { value: "low", label: "Low stock" },
                    { value: "out", label: "Out of stock" },
                  ]}
                />
              </Toolbar>
            </search>
            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>SKU</TableHead>
                    <TableHead>Item</TableHead>
                    <TableHead className="hidden md:table-cell">Category</TableHead>
                    <TableHead className="hidden sm:table-cell text-right">Locations</TableHead>
                    <TableHead className="hidden lg:table-cell text-right">Reorder at</TableHead>
                    <TableHead className="text-right">On hand</TableHead>
                    <TableHead className="w-28 text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleStockRows.length === 0 ? (
                    <TableMessage colSpan={7}>
                      <div className="flex flex-col items-center gap-3">
                        <span>
                          {stockRows.length === 0
                            ? "No inventory items in Tagged assets or Assets and stock categories yet."
                            : "Nothing matches these filters."}
                        </span>
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          {canWriteInventory ? (
                            <Button type="button" size="sm" variant="outline" onClick={() => openCreateStock(stockQuery.trim())}>
                              <PackagePlus />
                              {stockQuery.trim() ? `Add "${stockQuery.trim()}" to inventory` : "New item"}
                            </Button>
                          ) : null}
                          <Button type="button" size="sm" onClick={startStandalone}>
                            <Tag />
                            Standalone asset
                          </Button>
                        </div>
                      </div>
                    </TableMessage>
                  ) : (
                    visibleStockRows.map((row) => (
                      <TableRow key={row.id} {...clickableRow(() => selectStockItem(row.id))}>
                        <TableCell className="font-mono text-xs">{row.sku}</TableCell>
                        <TableCell className="max-w-[16rem] truncate font-medium">{row.name}</TableCell>
                        <TableCell className="hidden text-muted-foreground md:table-cell">
                          {row.categoryName ?? "—"}
                        </TableCell>
                        <TableCell className="hidden text-right tabular-nums text-muted-foreground sm:table-cell">
                          {row.locationCount}
                        </TableCell>
                        <TableCell
                          className="hidden text-right tabular-nums text-muted-foreground lg:table-cell"
                          title={row.reorderPoint === null ? "Company default" : "Set for this item"}
                        >
                          {row.effectiveReorderPoint}
                          {row.reorderPoint === null ? <span className="ml-1 text-xs">(default)</span> : null}
                        </TableCell>
                        <TableCell className="text-right">
                          <span className="inline-flex items-center justify-end gap-2">
                            <LevelBadge onHand={row.onHand} reorderPoint={row.effectiveReorderPoint} />
                            <span className="tabular-nums font-medium">{row.onHand}</span>
                            <span className="hidden w-10 text-left text-xs text-muted-foreground lg:inline">
                              {row.unit}
                            </span>
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => selectStockItem(row.id)}
                          >
                            Pull &amp; tag
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </TableFrame>
            {stockList.capped ? (
              <p className="text-sm text-muted-foreground">Showing the first items. Search to narrow the list.</p>
            ) : null}
          </div>
        </Page>

        {canWriteInventory ? (
          <CreateStockItemDialog
            open={creatingStock}
            onOpenChange={setCreatingStock}
            categoryKind="both"
            initialName={suggestedStockName}
            defaultReorderPoint={stockList.defaultReorderPoint}
            categories={bothCategories}
            categoryDescription={
              <>Uses an &ldquo;Assets and stock&rdquo; category so it appears here and pre-fills the asset category.</>
            }
            submitLabel="Create and continue"
            idPrefix="dialog-stock"
            onCreated={({ stockItemId }) => {
              setCreatingStock(false);
              selectStockItem(stockItemId);
            }}
          />
        ) : null}
      </>
    );
  }

  return (
    <form
      className="mx-auto flex w-full max-w-5xl flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (!categoryId) {
            toast.error("Choose a category first.");
            return;
          }
          const purchased = utcDateMs(purchaseDate);
          const warrantyExpiresAt = utcDateMs(warranty);
          if (purchaseDate && purchased === undefined) {
            toast.error("Purchase date must be a real date.");
            return;
          }
          if (warranty && warrantyExpiresAt === undefined) {
            toast.error("Warranty date must be a real date.");
            return;
          }
          const cost = minorUnits(purchaseCost);
          if (purchaseCost.trim() && cost === undefined) {
            toast.error("Purchase cost must be a positive amount with up to two decimal places.");
            return;
          }
          const moneyError = validateMoney(cost, purchaseCurrency);
          if (moneyError) {
            toast.error(moneyError);
            return;
          }
          const built = buildCustomFields(fields, custom);
          if (!built.ok) {
            toast.error(built.error);
            return;
          }
          const extraFields = cleanExtraFields(extra);
          if (!extraFields.ok) {
            toast.error(extraFields.error);
            return;
          }
          if (invoiceNumber.trim() && !invoiceFile) {
            toast.error("Choose the invoice file, or clear the invoice number.");
            return;
          }
          if (invoiceFile) {
            const problem = invoiceFileError(invoiceFile);
            if (problem) {
              toast.error(problem);
              return;
            }
          }
          const submitSerials = buildSubmitSerials(serials);
          const enteredNormalized = new Set(submitSerials.map((row) => normalizeSerial(row.serialRaw)));
          const activeDuplicateMatches = duplicateMatches.filter((group) =>
            enteredNormalized.has(group.serialNormalized),
          );
          if (activeDuplicateMatches.length > 0 && duplicateConfirmedSig !== duplicateSig) {
            toast.error("Review the matching existing equipment below and confirm before creating a duplicate serial.");
            return;
          }
          setPending(true);
          void create({
            assetTag,
            name,
            categoryId: categoryId as never,
            condition,
            status,
            ...(selectedStockItemId ? { stockItemId: selectedStockItemId as never } : {}),
            ...(ownership !== "owned" ? { ownership } : {}),
            serials: submitSerials,
            customFields: built.values,
            ...(extraFields.values.length > 0 ? { extraFields: extraFields.values } : {}),
            ...(locationId ? { locationId: locationId as never } : {}),
            ...(make.trim() ? { make: make.trim() } : {}),
            ...(model.trim() ? { model: model.trim() } : {}),
            ...(vendor.trim() ? { vendor: vendor.trim() } : {}),
            ...(costCenter.trim() ? { costCenter: costCenter.trim() } : {}),
            ...(notes.trim() ? { notes: notes.trim() } : {}),
            ...(purchased !== undefined ? { purchaseDate: purchased } : {}),
            ...(warrantyExpiresAt !== undefined ? { warrantyExpiresAt } : {}),
            ...(cost !== undefined
              ? { purchaseCostMinor: cost, purchaseCurrency: purchaseCurrency.trim().toUpperCase() }
              : {}),
          })
            .then(async (result) => {
              track("asset_created");
              const createdMessage = result.stockDeducted
                ? "Asset created (1 pulled from inventory)"
                : "Asset created";
              if (photoExtractionId) {
                try {
                  await markPhotoApplied({
                    extractionId: photoExtractionId,
                    assetId: result.assetId,
                    attachPhoto,
                  });
                } catch (error) {
                  toast.error(
                    readConvexError(error, "The asset was created, but the equipment photo could not be attached."),
                  );
                }
              }
              const contentType = invoiceFile ? invoiceFileType(invoiceFile) : null;
              if (invoiceFile && contentType) {
                try {
                  const { uploadUrl } = await generateUploadUrl({});
                  const ready = await prepareInvoiceFile(invoiceFile);
                  const storageId = await postInvoiceFile(ready, uploadUrl);
                  const saved = await saveInvoice({
                    storageId,
                    fileName: ready.name,
                    contentType: invoiceFileType(ready) ?? contentType,
                    assetId: result.assetId,
                    ...(invoiceNumber.trim() ? { invoiceNumber: invoiceNumber.trim() } : {}),
                  });
                  if (!saved.ok) {
                    toast.error(saved.message);
                    toast.success(`${createdMessage}. Link the invoice from the asset page.`);
                  } else {
                    toast.success(`${createdMessage}. ${invoiceSaveMessage(saved)}`);
                  }
                } catch (error) {
                  toast.error(readConvexError(error, "The asset was created, but the invoice upload failed."));
                }
              } else {
                toast.success(createdMessage);
              }
              void navigate({ to: "/assets/$assetId", params: { assetId: result.assetId } });
            })
            .catch((error: unknown) => toast.error(readConvexError(error, "Could not create the asset.")))
            .finally(() => setPending(false));
        }}
      >
        <PageHeader
          breadcrumbs={[
            <Link to="/assets" className="hover:text-foreground hover:underline">
              Assets
            </Link>,
            <button type="button" onClick={backToPicker} className="cursor-pointer hover:text-foreground hover:underline">
              New asset
            </button>,
            selectedSummary ? <span className="font-mono">{selectedSummary.sku}</span> : "Standalone",
          ]}
          title="New asset"
          description={
            selectedStockItemId
              ? "Step 2 of 2 · Tag & assign asset. Fields were pre-filled from the selected inventory item."
              : "Step 2 of 2 · Tag & assign standalone gear not tracked in inventory."
          }
          actions={
            <Button type="button" variant="outline" onClick={backToPicker}>
              <ArrowLeft />
              {selectedStockItemId ? "Change item" : "Pull from inventory"}
            </Button>
          }
        />

        <NewAssetStepBanner
          activeStep={2}
          selectedLabel={selectedSummary ? `${selectedSummary.sku} · ${selectedSummary.name}` : "Standalone asset"}
          onPickStep={backToPicker}
        />

        {selectedStockItemId ? (
          <SettingsSection title="Inventory" description="If the chosen location has stock on hand, 1 unit is pulled from inventory automatically.">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-medium">{stockDetail?.name ?? selectedSummary?.name ?? "Inventory item"}</span>
                  {stockDetail?.sku ?? selectedSummary?.sku ? (
                    <span className="font-mono text-xs text-muted-foreground">
                      {stockDetail?.sku ?? selectedSummary?.sku}
                    </span>
                  ) : null}
                </div>
                <p className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  {selectedSummary?.categoryName ? <span>{selectedSummary.categoryName} ·</span> : null}
                  <span className="inline-flex items-center gap-1.5 tabular-nums">
                    {selectedSummary ? (
                      <LevelBadge onHand={totalOnHand} reorderPoint={selectedSummary.effectiveReorderPoint} />
                    ) : null}
                    <span>{totalOnHand} on hand across inventory</span>
                  </span>
                </p>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={backToPicker}>
                Change
              </Button>
            </div>
          </SettingsSection>
        ) : null}

        <AssetPhotoReader
          locationId={locationId}
          categories={assetCategories}
          draft={photoDraft}
          touched={touchedPhotoFields}
          extractionId={photoExtractionId}
          attachPhoto={attachPhoto}
          onAttachPhotoChange={setAttachPhoto}
          onExtractionChange={setPhotoExtractionId}
          onAutoApply={handlePhotoAutoApply}
          onApplyMake={(value, uncertain) => {
            setMake(value);
            markFieldTouched("make");
            markFieldUncertain("make", uncertain);
          }}
          onApplyModel={(value, uncertain) => {
            setModel(value);
            markFieldTouched("model");
            markFieldUncertain("model", uncertain);
          }}
          onApplyCategory={(nextCategoryId, uncertain) => {
            setCategoryId(nextCategoryId);
            setCustom({});
            markFieldTouched("categoryId");
            markFieldUncertain("categoryId", uncertain);
          }}
          onApplySerials={(nextSerials, uncertain) => {
            setSerials(normalizeSerialDraftList(nextSerials));
            markFieldTouched("serials");
            markFieldUncertain("serials", uncertain);
          }}
        />

        <SettingsSection title="Identity" description="The tag is what a label and a scan look up. The name is what people read.">
          <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
            <FieldGroup className="grid gap-3 md:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="new-tag">
                  Asset tag <RequiredMark />
                </FieldLabel>
                <Input
                  ref={assetTagInputRef}
                  id="new-tag"
                  value={assetTag}
                  onChange={(event) => setAssetTag(event.target.value)}
                  required
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  enterKeyHint="next"
                />
              </Field>
                  <Field>
                    <FieldLabel htmlFor="new-name">
                      Name <RequiredMark />
                    </FieldLabel>
                    <Input
                      id="new-name"
                      value={name}
                      onChange={(event) => {
                        setName(event.target.value);
                        markFieldTouched("name");
                      }}
                      required
                      autoComplete="off"
                      enterKeyHint="next"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-category">
                      Category <RequiredMark />
                    </FieldLabel>
                    <div
                      className={cn(
                        uncertainFields.has("categoryId") && "rounded-md ring-2 ring-amber-500/60",
                      )}
                    >
                      <CategoryPicker
                        id="new-category"
                        kind="asset"
                        value={categoryId}
                        onValueChange={(value) => {
                          setCategoryId(value);
                          setCustom({});
                          markFieldTouched("categoryId");
                        }}
                        categories={assetCategories}
                      />
                    </div>
                    {uncertainFields.has("categoryId") ? (
                      <FieldDescription className="text-amber-700 dark:text-amber-300">
                        Uncertain suggestion from photo — confirm the right category.
                      </FieldDescription>
                    ) : null}
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-location">Location</FieldLabel>
                    <LocationPicker
                      id="new-location"
                      value={locationId}
                      onValueChange={setLocationId}
                      placeholder="None"
                      noneLabel="None"
                      locations={activeLocations}
                    />
                    {locationHint ? <FieldDescription>{locationHint}</FieldDescription> : null}
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-make">Make</FieldLabel>
                    <Input
                      id="new-make"
                      value={make}
                      onChange={(event) => {
                        setMake(event.target.value);
                        markFieldTouched("make");
                      }}
                      className={cn(uncertainFields.has("make") && "border-amber-500/70 bg-amber-500/5")}
                      autoComplete="off"
                    />
                    {uncertainFields.has("make") ? (
                      <FieldDescription className="text-amber-700 dark:text-amber-300">
                        Uncertain suggestion from photo — verify before saving.
                      </FieldDescription>
                    ) : null}
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-model">Model</FieldLabel>
                    <Input
                      id="new-model"
                      value={model}
                      onChange={(event) => {
                        setModel(event.target.value);
                        markFieldTouched("model");
                      }}
                      className={cn(uncertainFields.has("model") && "border-amber-500/70 bg-amber-500/5")}
                      autoComplete="off"
                    />
                    {uncertainFields.has("model") ? (
                      <FieldDescription className="text-amber-700 dark:text-amber-300">
                        Uncertain suggestion from photo — verify before saving.
                      </FieldDescription>
                    ) : null}
                  </Field>
                  <Field className="md:col-span-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <FieldLabel htmlFor="new-serial-0">
                        {serials.length > 1 ? "Serial numbers" : "Serial"}
                      </FieldLabel>
                      {serials.length < ASSET_PHOTO_MAX_SERIALS ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setSerials((current) => [...current, { serialRaw: "", isPrimary: false }]);
                            markFieldTouched("serials");
                          }}
                        >
                          <Plus className="size-3.5" />
                          Add another serial
                        </Button>
                      ) : null}
                    </div>
                    <div className="flex flex-col gap-2">
                      {serials.map((row, index) => (
                        <div key={index} className="flex flex-wrap items-center gap-2">
                          <Input
                            id={`new-serial-${index}`}
                            value={row.serialRaw}
                            onChange={(event) => {
                              const nextVal = event.target.value;
                              setSerials((current) =>
                                current.map((item, i) => (i === index ? { ...item, serialRaw: nextVal } : item)),
                              );
                              markFieldTouched("serials");
                            }}
                            placeholder={index === 0 ? "Primary serial number" : "Additional serial number"}
                            className={cn(
                              "min-w-[12rem] flex-1 font-mono",
                              uncertainFields.has("serials") && "border-amber-500/70 bg-amber-500/5",
                            )}
                            autoComplete="off"
                            autoCorrect="off"
                            autoCapitalize="characters"
                            spellCheck={false}
                          />
                          {serials.length > 1 ? (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                variant={row.isPrimary ? "secondary" : "outline"}
                                onClick={() => {
                                  setSerials((current) =>
                                    current.map((item, i) => ({ ...item, isPrimary: i === index })),
                                  );
                                  markFieldTouched("serials");
                                }}
                              >
                                {row.isPrimary ? "Primary" : "Make primary"}
                              </Button>
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                aria-label={`Remove serial ${index + 1}`}
                                onClick={() => {
                                  setSerials((current) =>
                                    normalizeSerialDraftList(current.filter((_, i) => i !== index)),
                                  );
                                  markFieldTouched("serials");
                                }}
                              >
                                <Trash2 className="size-4" />
                              </Button>
                            </>
                          ) : null}
                        </div>
                      ))}
                    </div>
                    {uncertainFields.has("serials") ? (
                      <FieldDescription className="text-amber-700 dark:text-amber-300">
                        One or more serials from the photo were uncertain — double-check characters such as 0/O and 1/I.
                      </FieldDescription>
                    ) : null}
                    {duplicateMatches.length > 0 ? (
                      <Alert className="mt-2 border-amber-500/60 bg-amber-500/5">
                        <AlertTriangle className="size-4 text-amber-600 dark:text-amber-400" />
                        <AlertTitle>Matching serial already exists in Nidus</AlertTitle>
                        <AlertDescription className="flex flex-col gap-2">
                          <p>
                            Check the existing equipment before saving so this device is not added twice.
                          </p>
                          <div className="flex flex-col gap-1.5">
                            {duplicateMatches.map((group) =>
                              group.assets.map((asset) => (
                                <div
                                  key={`${group.serialNormalized}:${asset.assetId}`}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-500/40 bg-background/80 px-2.5 py-1.5 text-xs"
                                >
                                  <span>
                                    <span className="font-mono font-medium">{group.serialRaw}</span> →{" "}
                                    <span className="font-mono font-medium">{asset.assetTag}</span> · {asset.name}
                                    {asset.locationName ? ` · ${asset.locationName}` : ""} ·{" "}
                                    {asset.isArchived
                                      ? "Archived"
                                      : (ASSET_STATUS_LABELS[asset.status as AssetStatus] ?? asset.status)}
                                  </span>
                                  <Link
                                    to="/assets/$assetId"
                                    params={{ assetId: asset.assetId }}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4"
                                  >
                                    Open asset
                                    <ExternalLink className="size-3" />
                                  </Link>
                                </div>
                              )),
                            )}
                          </div>
                          <CheckField
                            id="new-asset-duplicate-confirm"
                            label="I reviewed the existing equipment above and still want to create a new asset"
                            checked={duplicateConfirmedSig === duplicateSig}
                            onCheckedChange={(checked) =>
                              setDuplicateConfirmedSig(checked ? duplicateSig : null)
                            }
                          />
                        </AlertDescription>
                      </Alert>
                    ) : null}
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-condition">Condition</FieldLabel>
                    <OptionSelect
                      id="new-condition"
                      value={condition}
                      onValueChange={(value) => setCondition(value as typeof condition)}
                      options={ASSET_CONDITIONS.map((value) => ({ value, label: ASSET_CONDITION_LABELS[value] }))}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-status">Status</FieldLabel>
                    <OptionSelect
                      id="new-status"
                      value={status}
                      onValueChange={(value) => setStatus(value as typeof status)}
                      options={editableStatuses.map((value) => ({ value, label: ASSET_STATUS_LABELS[value] }))}
                    />
                  </Field>
                </FieldGroup>
              </div>
            </SettingsSection>

            <SettingsSection
              title="Ownership and purchase"
              description="Cost and currency are saved together. Leave both blank if you do not have them yet."
            >
              <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
                <FieldGroup className="grid gap-3 md:grid-cols-2">
                  <OwnershipField id="new-ownership" value={ownership} onValueChange={setOwnership} />
                  <Field>
                    <FieldLabel htmlFor="new-purchased">Purchase date</FieldLabel>
                    <Input id="new-purchased" type="date" value={purchaseDate} onChange={(event) => setPurchaseDate(event.target.value)} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-warranty">Warranty ends</FieldLabel>
                    <Input id="new-warranty" type="date" value={warranty} onChange={(event) => setWarranty(event.target.value)} />
                    <WarrantyPresetButtons baseDate={purchaseDate} onPick={setWarranty} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-cost">{costLabel(ownership)}</FieldLabel>
                    <Input
                      id="new-cost"
                      inputMode="decimal"
                      value={purchaseCost}
                      onChange={(event) => setPurchaseCost(event.target.value)}
                      placeholder="1299.00"
                      autoComplete="off"
                    />
                    <FieldDescription>Amount in the currency, with up to two decimal places.</FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-currency">Currency</FieldLabel>
                    <Input
                      id="new-currency"
                      value={purchaseCurrency}
                      onChange={(event) => setPurchaseCurrency(event.target.value.toUpperCase())}
                      placeholder="USD"
                      maxLength={3}
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-vendor">Vendor</FieldLabel>
                    <VendorInput id="new-vendor" value={vendor} onChange={(val) => setVendor(val)} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-cost-center">Cost center</FieldLabel>
                    <Input
                      id="new-cost-center"
                      value={costCenter}
                      maxLength={64}
                      autoComplete="off"
                      placeholder="Holder's cost center"
                      onChange={(event) => setCostCenter(event.target.value)}
                    />
                  </Field>
                </FieldGroup>
              </div>
            </SettingsSection>

            {categoryId && category === undefined ? (
              <BlockSkeleton lines={2} label="Loading category fields…" />
            ) : null}
            {fields.length > 0 ? (
              <SettingsSection title="Category fields" description={<>These belong to {category?.name ?? "the category"}.</>}>
                <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
                  <FieldGroup className="grid gap-3 md:grid-cols-2">
                    {fields.map((field) => (
                      <CustomFieldControl
                        key={field.key}
                        field={field}
                        value={shownValue(field, custom)}
                        onChange={(value) => setCustom((current) => ({ ...current, [field.key]: value }))}
                      />
                    ))}
                  </FieldGroup>
                </div>
              </SettingsSection>
            ) : null}

            <SettingsSection
              title="Custom fields"
              description="Anything else worth keeping on this asset, such as the exact desk or drawer it lives in."
            >
              <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
                <ExtraFieldsEditor idPrefix="new-extra" value={extra} onChange={setExtra} />
              </div>
            </SettingsSection>

            <SettingsSection
              title="Invoice"
              description="Optional. The same file or invoice number is stored once and can also be linked to other assets and stock."
            >
              <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
                <FieldGroup className="grid gap-3 md:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="new-invoice-file">Invoice file</FieldLabel>
                    <FilePicker
                      id="new-invoice-file"
                      accept={INVOICE_ACCEPT}
                      buttonLabel="Choose invoice file"
                      hint="PDF, JPEG, PNG, or WebP, up to 25 MB."
                      fileName={invoiceFile?.name ?? null}
                      onFile={setInvoiceFile}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-invoice-number">Invoice number</FieldLabel>
                    <Input
                      id="new-invoice-number"
                      value={invoiceNumber}
                      onChange={(event) => setInvoiceNumber(event.target.value)}
                      placeholder="INV-1042"
                      autoComplete="off"
                    />
                  </Field>
                </FieldGroup>
              </div>
            </SettingsSection>

            <SettingsSection title="Notes">
              <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
                <Field>
                  <FieldLabel htmlFor="new-notes">Notes</FieldLabel>
                  <Textarea id="new-notes" value={notes} onChange={(event) => setNotes(event.target.value)} />
                </Field>
              </div>
            </SettingsSection>

        <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background/95 px-4 py-3 shadow-sm backdrop-blur supports-[backdrop-filter]:bg-background/85">
          <p className="text-xs text-muted-foreground">
            Fields marked <span className="text-destructive">*</span> are required.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" asChild disabled={pending}>
              <Link to="/assets">Cancel</Link>
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Create asset"}
            </Button>
          </div>
        </div>
      </form>
  );
}

function RequiredMark() {
  return (
    <span className="ml-0.5 text-destructive" aria-hidden="true">
      *
    </span>
  );
}

function NewAssetStepBanner({
  activeStep,
  selectedLabel,
  onPickStep,
}: {
  activeStep: 1 | 2;
  selectedLabel?: string;
  onPickStep?: () => void;
}) {
  return (
    <nav
      aria-label="New asset steps"
      className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-4 py-2.5 text-sm"
    >
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "inline-flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
            activeStep === 1
              ? "bg-primary text-primary-foreground"
              : "bg-emerald-600/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300",
          )}
        >
          {activeStep === 2 ? <Check className="size-3" aria-hidden="true" /> : "1"}
        </span>
        {activeStep === 2 && onPickStep ? (
          <button
            type="button"
            onClick={onPickStep}
            className="cursor-pointer font-medium text-muted-foreground hover:text-foreground hover:underline"
          >
            Pick stocked hardware
          </button>
        ) : (
          <span className={cn("font-medium", activeStep === 1 ? "text-foreground" : "text-muted-foreground")}>
            Step 1 of 2 · Pick stocked hardware to tag
          </span>
        )}
        {activeStep === 2 && selectedLabel ? (
          <span className="hidden text-xs text-muted-foreground sm:inline">({selectedLabel})</span>
        ) : null}
      </div>
      <span className="text-muted-foreground/50" aria-hidden="true">
        /
      </span>
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "inline-flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
            activeStep === 2 ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
          )}
        >
          2
        </span>
        <span className={cn("font-medium", activeStep === 2 ? "text-foreground" : "text-muted-foreground")}>
          {activeStep === 2 ? "Step 2 of 2 · Tag & assign asset" : "Tag & assign asset"}
        </span>
      </div>
    </nav>
  );
}
