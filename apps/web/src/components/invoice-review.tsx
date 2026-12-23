import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { formatMinor, isoDateToUtc, readConvexError, type InvoiceExtraction, type InvoiceExtractionLine } from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import { CheckCircle2, ListPlus, Plus, RotateCw, Sparkles, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { OptionSelect } from "~/components/option-select";
import { CategoryPicker, LocationPicker } from "~/components/catalog-pickers";
import { ItemSearchPicker } from "~/components/item-search-picker";
import { Section, formatDate } from "~/components/page-kit";
import { WarrantyPresetButtons } from "~/components/warranty-presets";
import { ToneBadge } from "~/components/status-badges";
import { SwitchField } from "~/components/switch-field";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import {
  draftProblem,
  initialDrafts,
  manualLine,
  skuFromPart,
  unitsFor,
  type LineAction,
  type LineDraft,
  type LineMatch,
} from "~/lib/invoice-review";
import { DEVICE_READ_BY, desktop } from "~/lib/desktop";

type InvoiceSummary = {
  hasPurchaseOrder?: boolean;
  id: Id<"invoices">;
  invoiceNumber: string | null;
  amountMinor: number | null;
  currency: string | null;
  invoiceDate: number | null;
  vendor: string | null;
  /** The file, for reading it on this computer (the Mac desktop app). */
  url?: string | null;
  contentType?: string;
};

/**
 * Whether this computer can read invoices itself: the Mac desktop app with
 * Apple Intelligence. Null while checking, or in a browser.
 */
function useDeviceReader() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const reader = desktop()?.invoiceReader;
    if (!reader) return;
    let cancelled = false;
    void reader
      .status()
      .then((status) => {
        if (!cancelled) setReady(status.available);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return ready;
}

/** One line under review: what was read (or a blank one added by hand), its matches, and the person's choices. */
type Row = { key: string; manual: boolean; line: InvoiceExtractionLine; match: LineMatch; draft: LineDraft };

/**
 * Turns an invoice into assets and stock. The invoice is read with the company's AI (when set up), or lines are
 * added by hand; either way the person confirms each line: create new assets or stock items, or search for and
 * link ones already in Nidus. Nothing is created until "Create and link", and every item is linked to the invoice.
 */
export function InvoiceReview({ invoice, canWriteAssets, canWriteStock }: { invoice: InvoiceSummary; canWriteAssets: boolean; canWriteStock: boolean }) {
  const state = useQuery(api.invoiceImport.latest, { invoiceId: invoice.id });
  const start = useMutation(api.invoiceImport.start);
  const saveDeviceRead = useMutation(api.invoiceImport.saveDeviceRead);
  const [starting, setStarting] = useState(false);
  const [manual, setManual] = useState(false);
  const [deviceProgress, setDeviceProgress] = useState<string | null>(null);
  const canWrite = canWriteAssets || canWriteStock;
  // The Mac desktop app reads on this computer with Apple Intelligence: no company AI key, and the file stays here.
  const deviceReady = useDeviceReader() && !!invoice.url;
  const categories = useQuery(api.categories.list, deviceReady && canWrite ? {} : "skip");

  if (state === undefined || state === null) return null;
  const extraction = state.extraction;
  if (!canWrite && !extraction) return null;

  async function readOnDevice() {
    const reader = desktop()?.invoiceReader;
    if (!reader || !invoice.url) return;
    const names = (kinds: string[]) => (categories?.categories ?? []).filter((c) => !c.isArchived && kinds.includes(c.kind)).map((c) => c.name);
    const stopProgress = reader.onProgress((line) => setDeviceProgress(line));
    setDeviceProgress("Reading the text…");
    try {
      const outcome = await reader.read({
        url: invoice.url,
        contentType: invoice.contentType ?? "application/pdf",
        assetCategories: names(["asset", "both"]),
        stockCategories: names(["stock", "both"]),
      });
      if (!outcome.ok) {
        toast.error(outcome.message);
        return;
      }
      await saveDeviceRead({ invoiceId: invoice.id, readBy: DEVICE_READ_BY, read: outcome.read });
    } catch (error: unknown) {
      toast.error(readConvexError(error, "The invoice could not be read on this computer."));
    } finally {
      stopProgress();
      setDeviceProgress(null);
    }
  }

  function read() {
    setStarting(true);
    setManual(false);
    const reading = deviceReady
      ? readOnDevice()
      : start({ invoiceId: invoice.id }).catch((error: unknown) => toast.error(readConvexError(error, "Could not start reading the invoice.")));
    void reading.finally(() => setStarting(false));
  }

  if (deviceProgress) {
    return (
      <Section title="Reading the invoice">
        <p className="flex items-center gap-2 rounded-lg border px-4 py-6 text-sm text-muted-foreground">
          <Spinner />
          {deviceProgress} Apple Intelligence reads it on this Mac; the file isn't sent anywhere.
        </p>
      </Section>
    );
  }

  const canRead = state.enabled || deviceReady;
  const readButton = (label: string) =>
    canWrite && canRead ? (
      <Button type="button" variant="outline" size="sm" disabled={starting} onClick={read}>
        {starting ? <Spinner /> : label === "Read invoice" ? <Sparkles /> : <RotateCw />}
        {label}
      </Button>
    ) : null;
  const byHandButton = (label: string) =>
    canWrite ? (
      <Button type="button" variant="outline" size="sm" onClick={() => setManual(true)}>
        <ListPlus />
        {label}
      </Button>
    ) : null;

  if (invoice.hasPurchaseOrder && extraction?.status !== "reading") {
    return (
      <Section title="Ordered items" actions={readButton(extraction ? "Read again" : "Read invoice")}
        description="Receive these items from the purchase order so they enter inventory only once.">
        {extraction?.status === "failed" ? <p className="text-sm text-destructive">{extraction.error}</p> : null}
      </Section>
    );
  }
  if (manual && extraction?.status !== "reading") {
    return (
      <ReviewForm
        key="manual"
        extractionId={null}
        invoice={invoice}
        result={{
          vendor: invoice.vendor,
          invoiceNumber: invoice.invoiceNumber,
          invoiceDate: invoice.invoiceDate,
          currency: invoice.currency,
          totalMinor: invoice.amountMinor,
          lines: [],
        }}
        matches={[]}
        canWriteAssets={canWriteAssets}
        canWriteStock={canWriteStock}
        actions={
          <Button type="button" variant="ghost" size="sm" onClick={() => setManual(false)}>
            Cancel
          </Button>
        }
        readBy={null}
        onFinished={() => setManual(false)}
      />
    );
  }

  if (!extraction) {
    return (
      <Section
        title="Add this invoice's items"
        description={
          canRead
            ? "Read the file to pull out its line items, or add them by hand. Then create new assets and stock, or link ones already in Nidus."
            : "Add the assets and stock this invoice covers: create new ones, or search for ones already in Nidus. Everything is linked to this invoice."
        }
        actions={
          <>
            {byHandButton("Add items by hand")}
            {readButton("Read invoice")}
          </>
        }
      >
        <span />
      </Section>
    );
  }

  if (extraction.status === "reading") {
    return (
      <Section title="Reading the invoice">
        <p className="flex items-center gap-2 rounded-lg border px-4 py-6 text-sm text-muted-foreground">
          <Spinner />
          Pulling out the vendor, totals, and line items{extraction.readBy ? ` with ${readerLabel(extraction.readBy)}` : ""}. This
          usually takes under a minute.
        </p>
      </Section>
    );
  }

  if (extraction.status === "failed" || !extraction.result) {
    return (
      <Section
        title="Add this invoice's items"
        actions={
          <>
            {byHandButton("Add items by hand")}
            {readButton("Try again")}
          </>
        }
      >
        <Alert variant="destructive">
          <AlertTitle>The invoice could not be read</AlertTitle>
          <AlertDescription>{extraction.error ?? "Try again, or add the items by hand."}</AlertDescription>
        </Alert>
      </Section>
    );
  }

  if (extraction.status === "applied") {
    const summary = extraction.appliedSummary as { assets?: number; stockLines?: number; linked?: number } | null;
    return (
      <Section
        title="Invoice items"
        actions={
          <>
            {byHandButton("Add more items")}
            {readButton("Read again")}
          </>
        }
      >
        <p className="flex items-center gap-2 rounded-lg border px-4 py-3 text-sm">
          <CheckCircle2 className="size-4 text-primary" />
          Confirmed {formatDate(extraction.createdAt)}: {summary?.assets ?? 0} assets created, {summary?.linked ?? 0} existing assets
          linked, {summary?.stockLines ?? 0} stock lines received.
        </p>
      </Section>
    );
  }

  return (
    <ReviewForm
      key={extraction.id}
      extractionId={extraction.id}
      invoice={invoice}
      result={extraction.result}
      matches={extraction.matches as LineMatch[]}
      canWriteAssets={canWriteAssets}
      canWriteStock={canWriteStock}
      actions={readButton("Read again")}
      readBy={extraction.readBy}
      onFinished={() => undefined}
    />
  );
}

function ReviewForm({
  extractionId,
  invoice,
  result,
  matches,
  canWriteAssets,
  canWriteStock,
  actions,
  readBy,
  onFinished,
}: {
  /** Null when the lines are added by hand, with no read behind them. */
  extractionId: Id<"invoiceExtractions"> | null;
  invoice: InvoiceSummary;
  result: InvoiceExtraction;
  matches: LineMatch[];
  canWriteAssets: boolean;
  canWriteStock: boolean;
  actions: React.ReactNode;
  readBy: string | null;
  onFinished: () => void;
}) {
  const categories = useQuery(api.categories.list, {});
  const locations = useQuery(api.locations.list, {});
  const createAsset = useMutation(api.assets.create);
  const link = useMutation(api.invoices.link);
  const createStock = useMutation(api.stock.create);
  const moveStock = useMutation(api.stock.move);
  const setUnitCost = useMutation(api.stock.setUnitCost);
  const setDetails = useMutation(api.invoices.setDetails);
  const markApplied = useMutation(api.invoiceImport.markApplied);

  /** Keys stock receipts so a retry never receives twice, read or by hand. */
  const sessionKey = useRef(extractionId ?? `hand-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  const nextManual = useRef(0);
  const [rows, setRows] = useState<Row[]>(() => {
    const drafts = initialDrafts(result, matches);
    const read = result.lines.map((line, index) => ({
      key: `read:${index}`,
      manual: false,
      line,
      match: matches[index] ?? { existingAssets: [], stockItem: null, categoryId: null },
      draft: drafts[index]!,
    }));
    if (read.length > 0 || extractionId) return read;
    // By hand: start with one line of whichever kind this person can add.
    return [{ key: "hand:start", manual: true, ...manualLine(canWriteAssets ? "asset" : "stock") }];
  });
  const [locationId, setLocationId] = useState("");
  const missingDetails =
    extractionId !== null &&
    ((result.vendor && !invoice.vendor) ||
      (result.totalMinor !== null && invoice.amountMinor === null) ||
      (result.invoiceDate !== null && invoice.invoiceDate === null));
  const [fillDetails, setFillDetails] = useState(Boolean(missingDetails));
  const [busy, setBusy] = useState(false);
  /** Lines (and asset units) already created, so a retry after an error does not repeat them. */
  const [done, setDone] = useState<Record<string, true>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  const assetCategories = useMemo(
    () => (categories?.categories ?? []).filter((row) => row.kind !== "stock" && !row.isArchived),
    [categories],
  );
  const stockCategories = useMemo(
    () => (categories?.categories ?? []).filter((row) => row.kind !== "asset" && !row.isArchived),
    [categories],
  );
  const activeLocations = (locations?.locations ?? []).filter((row) => !row.isArchived);
  const open = rows.filter((row) => !done[`line:${row.key}`]);
  const needsLocation = open.some((row) => row.draft.action === "receive_existing" || row.draft.action === "receive_new");
  const pending = open.filter((row) => row.draft.action !== "skip").length;

  function update(key: string, patch: Partial<LineDraft>) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, draft: { ...row.draft, ...patch } } : row)));
  }

  function addLine(kind: "asset" | "stock") {
    nextManual.current += 1;
    setRows((current) => [...current, { key: `hand:${nextManual.current}`, manual: true, ...manualLine(kind) }]);
  }

  async function apply() {
    const problems: Record<string, string> = {};
    for (const row of open) {
      const problem = draftProblem(row.draft);
      if (problem) problems[row.key] = problem;
    }
    if (needsLocation && !locationId) {
      toast.error("Choose where the stock is received.");
      return;
    }
    if (Object.keys(problems).length > 0) {
      setErrors(problems);
      toast.error("Fix the highlighted lines first.");
      return;
    }
    setBusy(true);
    setErrors({});
    const finished: Record<string, true> = { ...done };
    const failed: Record<string, string> = {};
    const counts = { assets: 0, linked: 0, stockLines: 0 };
    const currency = result.currency;
    for (const { key: rowKey, line, draft } of rows) {
      if (finished[`line:${rowKey}`] || draft.action === "skip") continue;
      try {
        if (draft.action === "create_assets") {
          const warrantyExpiresAt = draft.warrantyExpires ? isoDateToUtc(draft.warrantyExpires) : null;
          for (const [unitIndex, unit] of draft.units.entries()) {
            const key = `unit:${rowKey}:${unitIndex}`;
            if (finished[key]) continue;
            const created = await createAsset({
              assetTag: unit.tag.trim(),
              categoryId: draft.categoryId as Id<"categories">,
              name: draft.name.trim(),
              condition: "new",
              status: "in_stock",
              serials: unit.serial.trim() ? [{ serialRaw: unit.serial.trim(), isPrimary: true }] : [],
              customFields: [],
              ...(line.manufacturer ? { make: line.manufacturer } : {}),
              ...(line.model ? { model: line.model } : {}),
              ...(locationId ? { locationId: locationId as Id<"locations"> } : {}),
              ...(result.invoiceDate !== null ? { purchaseDate: result.invoiceDate } : {}),
              ...(warrantyExpiresAt !== null ? { warrantyExpiresAt, warrantySource: "invoice" as const } : {}),
              ...(line.unitPriceMinor !== null && currency ? { purchaseCostMinor: line.unitPriceMinor, purchaseCurrency: currency } : {}),
              ...(result.vendor ? { vendor: result.vendor } : {}),
            });
            await link({ invoiceId: invoice.id, assetId: created.assetId });
            finished[key] = true;
            counts.assets += 1;
          }
        } else if (draft.action === "link_assets") {
          for (const asset of draft.linkAssets) {
            const key = `link:${rowKey}:${asset.id}`;
            if (finished[key]) continue;
            await link({ invoiceId: invoice.id, assetId: asset.id as Id<"assets"> });
            finished[key] = true;
            counts.linked += 1;
          }
        } else {
          let stockItemId = draft.stockItem?.id as Id<"stockItems">;
          const quantity = Number(draft.quantity);
          if (draft.action === "receive_new") {
            const createKey = `stock:${rowKey}`;
            if (!finished[createKey]) {
              const created = await createStock({
                sku: draft.sku.trim(),
                name: draft.name.trim(),
                ...(draft.categoryId ? { categoryId: draft.categoryId as Id<"categories"> } : {}),
                ...(draft.setUnitCost && line.unitPriceMinor !== null && currency
                  ? { unitCostMinor: line.unitPriceMinor, unitCurrency: currency }
                  : {}),
              });
              stockItemId = created.stockItemId;
              // A retry receives into the item just made instead of making it again.
              finished[createKey] = true;
              update(rowKey, { action: "receive_existing", stockItem: { id: stockItemId, code: draft.sku.trim().toUpperCase(), name: draft.name.trim() } });
            }
          } else if (draft.setUnitCost && line.unitPriceMinor !== null && currency) {
            // A location-scoped person cannot change item-wide costs; receiving still goes ahead.
            await setUnitCost({ stockItemId, unitCostMinor: line.unitPriceMinor, unitCurrency: currency }).catch(() => undefined);
          }
          await moveStock({
            stockItemId,
            movementType: "receipt",
            quantity,
            toLocationId: locationId as Id<"locations">,
            reason: `Invoice ${result.invoiceNumber ?? invoice.invoiceNumber ?? ""}`.trim(),
            idempotencyKey: `invoice-read:${sessionKey.current}:${rowKey}`,
            // The receipt records its invoice, so the month-end report can trace issued stock back to it.
            invoiceId: invoice.id,
          });
          await link({ invoiceId: invoice.id, stockItemId });
          counts.stockLines += 1;
        }
        finished[`line:${rowKey}`] = true;
      } catch (error) {
        failed[rowKey] = readConvexError(error, "Could not create this line.");
      }
    }
    setDone(finished);
    if (Object.keys(failed).length > 0) {
      setErrors(failed);
      setBusy(false);
      toast.error("Some lines were not created. Fix them and press Create again; finished lines are not repeated.");
      return;
    }
    try {
      if (fillDetails) {
        const useTotal = invoice.amountMinor === null && result.totalMinor !== null && result.currency;
        await setDetails({
          invoiceId: invoice.id,
          amountMinor: useTotal ? result.totalMinor : invoice.amountMinor,
          currency: useTotal ? result.currency : invoice.currency,
          invoiceDate: invoice.invoiceDate ?? result.invoiceDate,
          vendor: invoice.vendor ?? result.vendor,
        }).catch(() => undefined);
      }
      if (extractionId) {
        await markApplied({ extractionId, summaryJson: JSON.stringify(counts) });
      }
      toast.success(
        `Created ${counts.assets} assets, linked ${counts.linked} existing assets, and received ${counts.stockLines} stock lines.`,
      );
      onFinished();
    } catch (error) {
      toast.error(readConvexError(error, "Items were created, but the review could not be closed."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      title={extractionId ? "Review what was read" : "Add items by hand"}
      description={
        extractionId
          ? `Check each line. Nothing is created until you press Create and link.${readBy ? ` Read by ${readerLabel(readBy)}.` : ""}`
          : "Add a line for each thing on the invoice. Search for items already in Nidus, or create new ones. Nothing is created until you press Create and link."
      }
      actions={actions}
    >
      <div className="flex flex-col gap-4 rounded-lg border p-4">
        {extractionId ? (
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
            <span>
              <span className="text-muted-foreground">Vendor </span>
              {result.vendor ?? "—"}
            </span>
            <span>
              <span className="text-muted-foreground">Number </span>
              {result.invoiceNumber ?? "—"}
            </span>
            <span>
              <span className="text-muted-foreground">Date </span>
              {result.invoiceDate !== null ? formatDate(result.invoiceDate) : "—"}
            </span>
            <span>
              <span className="text-muted-foreground">Total </span>
              {result.totalMinor !== null && result.currency ? formatMinor(result.totalMinor, result.currency) : "—"}
            </span>
          </div>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="review-location">Receive at</FieldLabel>
            <LocationPicker
              id="review-location"
              value={locationId}
              onValueChange={setLocationId}
              placeholder={needsLocation ? "Choose a location" : "No location"}
              noneLabel="No location"
              locations={activeLocations}
            />
          </Field>
          {missingDetails ? (
            <div className="flex items-end">
              <SwitchField
                id="review-fill"
                label="Fill in the invoice's vendor, date, and total"
                checked={fillDetails}
                onCheckedChange={setFillDetails}
              />
            </div>
          ) : null}
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="rounded-lg border px-4 py-6 text-center text-sm text-muted-foreground">
          No line items were found on this invoice. Add them below.
        </p>
      ) : (
        rows.map((row) => (
          <LineCard
            key={row.key}
            row={row}
            currency={result.currency}
            invoiceDate={result.invoiceDate ?? invoice.invoiceDate}
            done={Boolean(done[`line:${row.key}`])}
            error={errors[row.key] ?? null}
            assetCategories={assetCategories}
            stockCategories={stockCategories}
            canWriteAssets={canWriteAssets}
            canWriteStock={canWriteStock}
            onChange={(patch) => update(row.key, patch)}
            onRemove={() => setRows((current) => current.filter((other) => other.key !== row.key))}
          />
        ))
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {canWriteAssets ? (
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => addLine("asset")}>
              <Plus />
              Add asset line
            </Button>
          ) : null}
          {canWriteStock ? (
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => addLine("stock")}>
              <Plus />
              Add stock line
            </Button>
          ) : null}
        </div>
        <Button type="button" disabled={busy || pending === 0} onClick={() => void apply()}>
          {busy ? <Spinner /> : <CheckCircle2 />}
          Create and link
        </Button>
      </div>
    </Section>
  );
}

const ACTION_LABELS: Record<LineAction, string> = {
  create_assets: "Create new assets",
  link_assets: "Link existing assets",
  receive_existing: "Receive into an existing stock item",
  receive_new: "Create a new stock item",
  skip: "Skip",
};

function LineCard({
  row,
  currency,
  invoiceDate,
  done,
  error,
  assetCategories,
  stockCategories,
  canWriteAssets,
  canWriteStock,
  onChange,
  onRemove,
}: {
  row: Row;
  currency: string | null;
  invoiceDate: number | null;
  done: boolean;
  error: string | null;
  assetCategories: Array<{ id: string; name: string }>;
  stockCategories: Array<{ id: string; name: string }>;
  canWriteAssets: boolean;
  canWriteStock: boolean;
  onChange: (patch: Partial<LineDraft>) => void;
  onRemove: () => void;
}) {
  const { line, match, draft, manual } = row;
  const actions: LineAction[] = [
    ...(canWriteAssets ? (["create_assets", "link_assets"] as const) : []),
    ...(canWriteStock ? (["receive_existing", "receive_new"] as const) : []),
    ...(manual ? [] : (["skip"] as const)),
  ];
  const price = line.unitPriceMinor !== null && currency ? formatMinor(line.unitPriceMinor, currency) : null;
  const isAssetAction = draft.action === "create_assets" || draft.action === "link_assets";

  /** Switches the line's action, carrying over what still fits. */
  function choose(action: LineAction, extra: Partial<LineDraft> = {}) {
    const categories = action === "create_assets" ? assetCategories : stockCategories;
    onChange({
      action,
      ...(action === "create_assets" && draft.units.length === 0 ? { units: manual ? [{ tag: "", serial: "" }] : unitsFor(line, match) } : {}),
      ...(action === "receive_existing" && !draft.stockItem && match.stockItem
        ? { stockItem: { id: match.stockItem.id, code: match.stockItem.sku, name: match.stockItem.name } }
        : {}),
      ...((action === "receive_new" || action === "create_assets") && draft.categoryId && !categories.some((row) => row.id === draft.categoryId)
        ? { categoryId: "" }
        : {}),
      ...extra,
    });
  }

  /** "Create new" from a search: the typed text becomes the name (or SKU, when it looks like one). */
  function createFromSearch(kind: "asset" | "stock", typed: string) {
    if (kind === "asset") {
      choose("create_assets", typed && !draft.name.trim() ? { name: typed.slice(0, 120) } : {});
      return;
    }
    const sku = skuFromPart(typed);
    const looksLikeSku = Boolean(sku) && !/\s/.test(typed);
    choose("receive_new", {
      ...(looksLikeSku && !draft.sku ? { sku } : {}),
      ...(!looksLikeSku && typed && !draft.name.trim() ? { name: typed.slice(0, 120) } : {}),
    });
  }

  return (
    <div className={`flex flex-col gap-3 rounded-lg border p-4 ${error ? "border-destructive" : ""} ${done ? "opacity-60" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-medium">{manual ? (isAssetAction ? "Asset" : "Stock") : line.description}</div>
          <div className="text-sm text-muted-foreground">
            {manual
              ? "Added by hand"
              : [
                  `Qty ${line.quantity}`,
                  price ? `${price} each` : null,
                  line.partNumber ? `Part ${line.partNumber}` : null,
                  line.serialNumbers.length ? `${line.serialNumbers.length} serial${line.serialNumbers.length === 1 ? "" : "s"}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {manual ? null : (
            <ToneBadge tone={line.kind === "asset" ? "info" : line.kind === "stock" ? "good" : "neutral"}>
              {line.kind === "asset" ? "Asset" : line.kind === "stock" ? "Stock" : "Not inventory"}
            </ToneBadge>
          )}
          {done ? (
            <ToneBadge tone="good">Done</ToneBadge>
          ) : (
            <>
              <OptionSelect
                ariaLabel={`What to do with ${manual ? "this line" : line.description}`}
                className="w-64"
                value={draft.action}
                onValueChange={(value) => choose(value as LineAction)}
                options={actions.map((action) => ({ value: action, label: ACTION_LABELS[action] }))}
              />
              {manual ? (
                <Button type="button" variant="ghost" size="icon" aria-label="Remove this line" onClick={onRemove}>
                  <Trash2 />
                </Button>
              ) : null}
            </>
          )}
        </div>
      </div>

      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      {!done && draft.action === "link_assets" ? (
        <div className="flex flex-col gap-2">
          {draft.linkAssets.length > 0 ? (
            <ul className="divide-y rounded-lg border text-sm">
              {draft.linkAssets.map((asset) => (
                <li key={asset.id} className="flex items-center gap-3 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{asset.name}</div>
                    <div className="font-mono text-xs text-muted-foreground">{asset.code}</div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-8"
                    aria-label={`Do not link ${asset.code}`}
                    onClick={() => onChange({ linkAssets: draft.linkAssets.filter((row) => row.id !== asset.id) })}
                  >
                    <X />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          <ItemSearchPicker
            kind="asset"
            selected={null}
            placeholder={draft.linkAssets.length > 0 ? "Add another asset" : "Search for the asset to link"}
            initialSearch={line.serialNumbers[0] ?? ""}
            excludeIds={draft.linkAssets.map((row) => row.id)}
            onPick={(hit) => onChange({ linkAssets: [...draft.linkAssets, hit] })}
            onCreate={(typed) => createFromSearch("asset", typed)}
          />
          <p className="text-xs text-muted-foreground">
            {match.existingAssets.length > 0 ? "Assets whose serials are on this line were found for you. " : ""}
            Not in Nidus yet? Choose “Create new asset” at the bottom of the search.
          </p>
        </div>
      ) : null}

      {!done && draft.action === "create_assets" ? (
        <div className="flex flex-col gap-3">
          {match.existingAssets.length > 0 ? (
            <p className="text-sm text-muted-foreground">
              Skipped serials already in Nidus: {match.existingAssets.map((row) => `${row.serial} → ${row.assetTag}`).join(", ")}.
            </p>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel>Name</FieldLabel>
              <Input
                value={draft.name}
                maxLength={120}
                placeholder="Dell Latitude 7450"
                onChange={(event) => onChange({ name: event.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel>Category</FieldLabel>
              <CategoryPicker
                kind="asset"
                ariaLabel={`Category for ${line.description}`}
                value={draft.categoryId}
                onValueChange={(value) => onChange({ categoryId: value })}
                categories={assetCategories}
                suggestedName={line.categoryName}
                canCreate={canWriteAssets}
              />
            </Field>
          </div>
          <Field>
            <FieldLabel>Warranty ends (optional)</FieldLabel>
            <Input
              type="date"
              value={draft.warrantyExpires}
              onChange={(event) => onChange({ warrantyExpires: event.target.value })}
            />
            <WarrantyPresetButtons
              baseDate={invoiceDate}
              label="From invoice date:"
              onPick={(value) => onChange({ warrantyExpires: value })}
            />
          </Field>
          <div className="flex flex-col gap-2">
            {draft.units.map((unit, unitIndex) => (
              <div key={unitIndex} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2">
                <Input
                  aria-label={`Asset tag ${unitIndex + 1}`}
                  placeholder="Asset tag"
                  value={unit.tag}
                  onChange={(event) =>
                    onChange({ units: draft.units.map((row, at) => (at === unitIndex ? { ...row, tag: event.target.value } : row)) })
                  }
                />
                <Input
                  aria-label={`Serial ${unitIndex + 1}`}
                  placeholder="Serial (optional)"
                  value={unit.serial}
                  onChange={(event) =>
                    onChange({ units: draft.units.map((row, at) => (at === unitIndex ? { ...row, serial: event.target.value } : row)) })
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove unit ${unitIndex + 1}`}
                  onClick={() => onChange({ units: draft.units.filter((_, at) => at !== unitIndex) })}
                >
                  <Trash2 />
                </Button>
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" variant="outline" size="sm" onClick={() => onChange({ units: [...draft.units, { tag: "", serial: "" }] })}>
                <Plus />
                Add unit
              </Button>
              <button
                type="button"
                className="text-xs text-primary underline-offset-4 hover:underline"
                onClick={() => choose("link_assets")}
              >
                Already in Nidus? Link existing assets instead
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {!done && (draft.action === "receive_existing" || draft.action === "receive_new") ? (
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem]">
          {draft.action === "receive_existing" ? (
            <Field className="sm:col-span-2">
              <FieldLabel>Stock item</FieldLabel>
              <ItemSearchPicker
                kind="stock"
                selected={draft.stockItem}
                initialSearch={line.partNumber ?? ""}
                onPick={(hit) => onChange({ stockItem: hit })}
                onCreate={(typed) => createFromSearch("stock", typed)}
              />
              {match.stockItem && !match.stockItem.exactSku && draft.stockItem?.id === match.stockItem.id ? (
                <span className="text-xs text-muted-foreground">Suggested by name. Check it is the same item.</span>
              ) : (
                <span className="text-xs text-muted-foreground">Not in Nidus yet? Choose “Create new stock item” at the bottom of the search.</span>
              )}
            </Field>
          ) : (
            <>
              <Field>
                <FieldLabel>SKU</FieldLabel>
                <Input value={draft.sku} placeholder="CBL-USBC-1M" onChange={(event) => onChange({ sku: event.target.value.toUpperCase() })} />
              </Field>
              <Field>
                <FieldLabel>Name</FieldLabel>
                <Input value={draft.name} maxLength={120} onChange={(event) => onChange({ name: event.target.value })} />
              </Field>
            </>
          )}
          <Field>
            <FieldLabel>Quantity</FieldLabel>
            <Input inputMode="numeric" value={draft.quantity} onChange={(event) => onChange({ quantity: event.target.value })} />
          </Field>
          {draft.action === "receive_new" ? (
            <Field className="sm:col-span-2">
              <FieldLabel>Category (optional)</FieldLabel>
              <CategoryPicker
                kind="stock"
                ariaLabel={`Category for ${line.description}`}
                value={draft.categoryId}
                onValueChange={(value) => onChange({ categoryId: value })}
                placeholder="None"
                noneLabel="None"
                categories={stockCategories}
                suggestedName={line.categoryName}
                canCreate={canWriteStock}
              />
              <button
                type="button"
                className="self-start text-xs text-primary underline-offset-4 hover:underline"
                onClick={() => choose("receive_existing")}
              >
                Already in Nidus? Search existing stock items instead
              </button>
            </Field>
          ) : null}
          {price ? (
            <div className="flex items-end sm:col-span-3">
              <SwitchField
                id={`review-unit-cost-${row.key}`}
                label={`Set the unit cost to ${price}`}
                checked={draft.setUnitCost}
                onCheckedChange={(checked) => onChange({ setUnitCost: checked })}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** "anthropic:claude-opus-5-5" → "anthropic claude-opus-5-5"; reads done in the Apple app say so. */
function readerLabel(readBy: string) {
  return readBy.startsWith("apple:") ? "Apple Intelligence on a device" : readBy.replace(":", " ");
}
