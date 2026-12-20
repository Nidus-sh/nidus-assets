import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import {
  ASSET_CONDITIONS,
  ASSET_CONDITION_LABELS,
  ASSET_STATUSES,
  ASSET_STATUS_LABELS,
  cleanExtraFields,
  readConvexError,
  stockLevel,
  validateMoney,
  type AssetOwnership,
  type ExtraField,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ArrowLeft, ChevronRight, PackagePlus, Tag } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { invoiceFileError, invoiceFileType, invoiceSaveMessage, postInvoiceFile, prepareInvoiceFile, INVOICE_ACCEPT } from "~/lib/invoice-file";
import { BlockSkeleton, PageSkeleton } from "~/components/loading";
import { buildCustomFields, CustomFieldControl, minorUnits, shownValue, utcDateMs } from "~/components/category-fields";
import { ExtraFieldsEditor } from "~/components/extra-fields-editor";
import { WarrantyPresetButtons } from "~/components/warranty-presets";
import { costLabel, OwnershipField } from "~/components/asset-edit-form";
import { MoneyFields, moneyDraft, readMoney } from "~/components/money-fields";
import { track } from "~/lib/analytics";
import { OptionSelect } from "~/components/option-select";
import { CategoryPicker, LocationPicker } from "~/components/catalog-pickers";
import { ScopeNotice } from "~/components/scope-notice";
import { LevelBadge } from "~/components/stock-level";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { FilePicker } from "~/components/file-picker";
import { Input } from "~/components/ui/input";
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

export const Route = createFileRoute("/_app/assets/new")({
  head: () => ({ meta: [{ title: "New asset · Nidus" }] }),
  component: NewAssetPage,
});

const editableStatuses = ASSET_STATUSES.filter((status) => status !== "assigned");

type StockFilter = "all" | "in_stock" | "low" | "out";
type NewAssetStep = { kind: "pick" } | { kind: "inventory"; stockItemId: string } | { kind: "standalone" };

function NewAssetPage() {
  const navigate = useNavigate();
  const access = useMyAccess();
  const categories = useQuery(api.categories.list, {});
  const locations = useQuery(api.locations.list, {});
  const stockList = useQuery(api.stock.list, {});
  const create = useMutation(api.assets.create);
  const generateUploadUrl = useMutation(api.invoices.generateUploadUrl);
  const saveInvoice = useMutation(api.invoices.save);

  const [step, setStep] = useState<NewAssetStep>({ kind: "pick" });
  const selectedStockItemId = step.kind === "inventory" ? step.stockItemId : null;
  const [creatingStock, setCreatingStock] = useState(false);
  const [suggestedStockName, setSuggestedStockName] = useState("");
  const [stockQuery, setStockQuery] = useState("");
  const [stockCategory, setStockCategory] = useState("all");
  const [stockFilter, setStockFilter] = useState<StockFilter>("all");
  const prefilledForId = useRef<string | null>(null);
  const tagPrefilledForId = useRef<string | null>(null);
  const assetTagInputRef = useRef<HTMLInputElement>(null);
  const prevStepKey = useRef<string>("pick");

  const [assetTag, setAssetTag] = useState("");
  const [name, setName] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [locationId, setLocationId] = useState("");
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [serial, setSerial] = useState("");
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
    setLocationId("");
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
            eyebrow={
              <Link to="/assets" className="hover:text-foreground hover:underline">
                Assets
              </Link>
            }
            title="New asset"
            description="Pull from stocked hardware below, or create a standalone asset for one-off or fixed gear."
            actions={
              <>
                <Button type="button" variant="outline" asChild>
                  <Link to="/assets">Cancel</Link>
                </Button>
                <Button type="button" variant="outline" onClick={startStandalone}>
                  <Tag />
                  Standalone asset
                </Button>
                {canWriteInventory ? (
                  <Button type="button" onClick={() => openCreateStock()}>
                    <PackagePlus />
                    New item
                  </Button>
                ) : null}
              </>
            }
          />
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
                    <TableHead className="w-8" />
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
                            <Button type="button" size="sm" onClick={() => openCreateStock(stockQuery.trim())}>
                              <PackagePlus />
                              {stockQuery.trim() ? `Add "${stockQuery.trim()}" to inventory` : "New item"}
                            </Button>
                          ) : null}
                          <Button type="button" size="sm" variant="outline" onClick={startStandalone}>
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
                        <TableCell>
                          <ChevronRight className="size-4 text-muted-foreground" />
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
          <NewInventoryItemDialog
            open={creatingStock}
            onOpenChange={setCreatingStock}
            initialName={suggestedStockName}
            defaultReorderPoint={stockList.defaultReorderPoint}
            categories={bothCategories}
            onCreated={(stockItemId) => {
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
          setPending(true);
          void create({
            assetTag,
            name,
            categoryId: categoryId as never,
            condition,
            status,
            ...(selectedStockItemId ? { stockItemId: selectedStockItemId as never } : {}),
            ...(ownership !== "owned" ? { ownership } : {}),
            serials: serial.trim() ? [{ serialRaw: serial.trim(), isPrimary: true }] : [],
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
          eyebrow={
            <span className="flex items-center gap-1">
              <Link to="/assets" className="hover:text-foreground hover:underline">
                Assets
              </Link>
              {selectedSummary ? (
                <>
                  <ChevronRight className="size-3" />
                  <span className="font-mono">{selectedSummary.sku}</span>
                </>
              ) : null}
            </span>
          }
          title="New asset"
          description={
            selectedStockItemId
              ? "Finish the asset details below. Fields were pre-filled from the selected inventory item."
              : "Standalone tagged asset for one-off, fixed, or leased gear not tracked in inventory."
          }
          actions={
            <Button type="button" variant="outline" onClick={backToPicker}>
              <ArrowLeft />
              {selectedStockItemId ? "Change item" : "Pull from inventory"}
            </Button>
          }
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

        <SettingsSection title="Identity" description="The tag is what a label and a scan look up. The name is what people read.">
          <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
            <FieldGroup className="grid gap-3 md:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="new-tag">Asset tag</FieldLabel>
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
                    <FieldLabel htmlFor="new-name">Name</FieldLabel>
                    <Input
                      id="new-name"
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      required
                      autoComplete="off"
                      enterKeyHint="next"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-category">Category</FieldLabel>
                    <CategoryPicker
                      id="new-category"
                      kind="asset"
                      value={categoryId}
                      onValueChange={(value) => {
                        setCategoryId(value);
                        setCustom({});
                      }}
                      categories={assetCategories}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-location">Location</FieldLabel>
                    <LocationPicker
                      id="new-location"
                      value={locationId}
                      onValueChange={setLocationId}
                      placeholder="None"
                      noneLabel="None"
                      locations={locations.locations.filter((location) => !location.isArchived)}
                    />
                    {locationHint ? <FieldDescription>{locationHint}</FieldDescription> : null}
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-make">Make</FieldLabel>
                    <Input id="new-make" value={make} onChange={(event) => setMake(event.target.value)} autoComplete="off" />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-model">Model</FieldLabel>
                    <Input id="new-model" value={model} onChange={(event) => setModel(event.target.value)} autoComplete="off" />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="new-serial">Serial</FieldLabel>
                    <Input
                      id="new-serial"
                      value={serial}
                      onChange={(event) => setSerial(event.target.value)}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                    />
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
                    <Input id="new-vendor" value={vendor} onChange={(event) => setVendor(event.target.value)} autoComplete="organization" />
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

        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : "Create asset"}
          </Button>
          <Button type="button" variant="outline" asChild>
            <Link to="/assets">Cancel</Link>
          </Button>
        </div>
      </form>
  );
}

function NewInventoryItemDialog({
  open,
  onOpenChange,
  initialName,
  defaultReorderPoint,
  categories,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialName: string;
  defaultReorderPoint: number | null;
  categories: Array<{ id: string; name: string; kind?: string }>;
  onCreated: (stockItemId: string) => void;
}) {
  const create = useMutation(api.stock.create);
  const [sku, setSku] = useState("");
  const [name, setName] = useState(initialName);
  const [categoryId, setCategoryId] = useState("");
  const [unit, setUnit] = useState("each");
  const [reorderPoint, setReorderPoint] = useState("");
  const [unitCost, setUnitCost] = useState(() => moneyDraft(null, null));
  const [busy, setBusy] = useState(false);

  const reorderTrimmed = reorderPoint.trim();
  const reorderInvalid = reorderTrimmed !== "" && !/^\d+$/.test(reorderTrimmed);

  function reset(seedName: string) {
    setSku("");
    setName(seedName);
    setCategoryId("");
    setUnit("each");
    setReorderPoint("");
    setUnitCost(moneyDraft(null, null));
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) reset(initialName);
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New inventory item</DialogTitle>
          <DialogDescription>
            Add this item to inventory first. It will be selected automatically so you can finish creating the asset.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (reorderInvalid) return;
            const cost = readMoney(unitCost, "Unit cost");
            if (!cost.ok) {
              toast.error(cost.error);
              return;
            }
            setBusy(true);
            void create({
              sku,
              name,
              ...(unit.trim() ? { unit: unit.trim() } : {}),
              ...(categoryId ? { categoryId: categoryId as never } : {}),
              ...(reorderTrimmed ? { reorderPoint: Number(reorderTrimmed) } : {}),
              ...(cost.value ? { unitCostMinor: cost.value.minor, unitCurrency: cost.value.currency } : {}),
            })
              .then((result) => {
                toast.success("Inventory item created");
                onCreated(result.stockItemId);
              })
              .catch((error: unknown) => toast.error(readConvexError(error, "Could not create the inventory item.")))
              .finally(() => setBusy(false));
          }}
        >
          <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
            <Field>
              <FieldLabel htmlFor="dialog-stock-sku">SKU</FieldLabel>
              <Input
                id="dialog-stock-sku"
                value={sku}
                onChange={(event) => setSku(event.target.value)}
                placeholder="MBP-14-M4"
                required
                autoFocus
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="dialog-stock-name">Name</FieldLabel>
              <Input
                id="dialog-stock-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="MacBook Pro 14"
                required
                autoComplete="off"
              />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="dialog-stock-category">Category</FieldLabel>
            <CategoryPicker
              id="dialog-stock-category"
              kind="both"
              value={categoryId}
              onValueChange={setCategoryId}
              placeholder="Choose a category"
              noneLabel="None"
              categories={categories}
            />
            <FieldDescription>
              Uses an &ldquo;Assets and stock&rdquo; category so it appears here and pre-fills the asset category.
            </FieldDescription>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="dialog-stock-unit">Unit</FieldLabel>
              <Input id="dialog-stock-unit" value={unit} onChange={(event) => setUnit(event.target.value)} placeholder="each" />
            </Field>
            <Field>
              <FieldLabel htmlFor="dialog-stock-reorder">Reorder at</FieldLabel>
              <Input
                id="dialog-stock-reorder"
                inputMode="numeric"
                value={reorderPoint}
                aria-invalid={reorderInvalid || undefined}
                onChange={(event) => setReorderPoint(event.target.value)}
                placeholder={defaultReorderPoint === null ? "Default" : `Default (${defaultReorderPoint})`}
              />
            </Field>
          </div>
          <MoneyFields id="dialog-stock-cost" label="Unit cost (optional)" value={unitCost} onChange={setUnitCost} placeholder="1299.00" />
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || reorderInvalid}>
              {busy ? "Creating…" : "Create and continue"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
