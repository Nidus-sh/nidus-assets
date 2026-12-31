import { RecordFields } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import {
  MAX_REORDER_POINT,
  STOCK_MOVEMENT_LABELS,
  STOCK_MOVEMENT_TYPES,
  formatMinor,
  readConvexError,
  stockLabelPayload,
  stockLevel,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import { AssetInvoices } from "~/components/asset-invoices";
import { MoneyFields, moneyDraft, readMoney } from "~/components/money-fields";
import { extraFieldRows } from "~/components/extra-fields-editor";
import { useScoped } from "~/components/scope-notice";
import { StockEditForm } from "~/components/stock-edit-form";
import { CheckField } from "~/components/check-field";
import { OptionSelect } from "~/components/option-select";
import { LocationPicker } from "~/components/catalog-pickers";
import type { LocationOption } from "~/components/location-picker";
import { NoAccountBadge, PersonPicker, type PickedPerson } from "~/components/person-picker";
import {
  DetailList,
  Page,
  PageHeader,
  Section,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  formatWhen,
} from "~/components/page-kit";
import { PrintLabelButton } from "~/components/print-label";
import { ScanLabel } from "~/components/scan-label";
import { LevelBadge } from "~/components/stock-level";
import { ToneBadge } from "~/components/status-badges";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { ProjectSelect } from "~/components/projects-kit";
import { useFeature } from "~/lib/features";

export const Route = createFileRoute("/_app/inventory/$itemId")({
  component: StockItemPage,
});

function StockItemPage() {
  const { itemId } = Route.useParams();
  return <StockItemDetail key={itemId} itemId={itemId} />;
}

function StockItemDetail({ itemId }: { itemId: string }) {
  const navigate = useNavigate();
  const access = useMyAccess();
  const detail = useQuery(api.stock.get, { stockItemId: itemId as never });
  const locations = useQuery(api.locations.list, {});
  const categories = useQuery(api.categories.list, {});
  const canWrite = access?.permissions.includes("inventory.write") ?? false;
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [editingReorder, setEditingReorder] = useState(false);
  const [editingCost, setEditingCost] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);
  const [tab, setTab] = useState("overview");
  // Item details are shared by every location, so a location-scoped person cannot edit them (#66).
  const scoped = useScoped();
  const canEditDetails = canWrite && !scoped;

  if (detail === undefined) {
    return <PageSkeleton variant="detail" label="Loading stock item…" />;
  }
  if (detail === null) {
    return <p className="text-sm text-muted-foreground">This stock item was not found in your company.</p>;
  }

  const onHand = detail.balances.reduce((sum, row) => sum + row.quantity, 0);
  const balances = [...detail.balances].sort((left, right) => right.quantity - left.quantity);
  const stockedAt = balances.filter((row) => row.quantity > 0).length;
  const movements = [...detail.movements].sort((left, right) => right.createdAt - left.createdAt);
  const level = stockLevel(onHand, detail.effectiveReorderPoint);
  const unitLabel = detail.unit === "each" ? "units" : detail.unit;
  const categoryName =
    categories?.categories.find((category: { id: string; name: string }) => category.id === detail.categoryId)?.name ?? null;

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link to="/inventory" className="hover:text-foreground hover:underline">
            Inventory
          </Link>,
          <span className="font-mono">{detail.sku}</span>,
        ]}
        title={detail.name}
        description={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            {detail.isArchived ? <ToneBadge tone="neutral">Removed</ToneBadge> : null}
            <LevelBadge onHand={onHand} reorderPoint={detail.effectiveReorderPoint} />
            {detail.conditionLabel ? (
              <ToneBadge tone={detail.condition === "damaged" || detail.condition === "poor" ? "warn" : "neutral"}>
                {detail.conditionLabel}
              </ToneBadge>
            ) : null}
            <span className="text-muted-foreground">{detail.description ?? `Counted in ${unitLabel}.`}</span>
          </span>
        }
        actions={
          <>
            {canEditDetails && !detail.isArchived ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setTab("overview");
                  setEditingDetails(true);
                }}
              >
                <Pencil />
                Edit
              </Button>
            ) : null}
            <PrintLabelButton labels={[{ payload: stockLabelPayload(detail.sku), name: detail.name }]} />
            {canWrite && !detail.isArchived ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="icon" aria-label="More actions">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => setEditingReorder(true)}>
                    <Pencil />
                    Set reorder point
                  </DropdownMenuItem>
                  {canEditDetails ? (
                    <DropdownMenuItem onSelect={() => setEditingCost(true)}>
                      <Pencil />
                      Set unit cost
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => setConfirmRemove(true)}>
                    <Trash2 />
                    Remove item
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </>
        }
      />

      <StatGrid>
        <StatTile
          label="On hand"
          value={onHand}
          hint={unitLabel}
          tone={level === "out" ? "bad" : level === "low" ? "warn" : undefined}
        />
        <StatTile label="Locations" value={stockedAt} hint={stockedAt === 1 ? "has stock" : "have stock"} />
        <StatTile
          label="Reorder at"
          value={<span className="text-lg">{detail.effectiveReorderPoint} or fewer</span>}
          hint={detail.reorderPoint === null ? "Company default" : "Set for this item"}
          {...(canWrite && !detail.isArchived ? { onClick: () => setEditingReorder(true) } : {})}
        />
        <StatTile
          label="Last movement"
          value={<span className="truncate text-lg">{movements[0] ? formatWhen(movements[0].createdAt) : "—"}</span>}
          hint={movements[0] ? STOCK_MOVEMENT_LABELS[movements[0].movementType] : undefined}
        />
      </StatGrid>

      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
          <TabsTrigger value="invoices">Invoices</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="flex min-w-0 flex-col gap-6">
              <Section title={editingDetails ? "Edit details" : "Details"}>
                {editingDetails && canEditDetails && !detail.isArchived ? (
                  <StockEditForm item={detail} onDone={() => setEditingDetails(false)} />
                ) : (
                  <DetailList
                    items={[
                      ["SKU", <span className="font-mono">{detail.sku}</span>],
                      ["Category", categoryName],
                      ["Unit", detail.unit],
                      ["Condition", detail.conditionLabel ?? "Not set"],
                      [
                        "Unit cost",
                        detail.unitCostMinor !== null && detail.unitCurrency ? (
                          <span className="tabular-nums">
                            {formatMinor(detail.unitCostMinor, detail.unitCurrency)}
                            <span className="text-muted-foreground">
                              {" "}
                              · {formatMinor(detail.unitCostMinor * Math.max(0, onHand), detail.unitCurrency)} on hand
                            </span>
                          </span>
                        ) : canEditDetails && !detail.isArchived ? (
                          <button type="button" className="text-primary hover:underline" onClick={() => setEditingCost(true)}>
                            Set unit cost
                          </button>
                        ) : (
                          "Not set"
                        ),
                      ],
                      ["Description", detail.description],
                      ...extraFieldRows(detail.fieldRows),
                      ...extraFieldRows(detail.extraFields),
                    ]}
                  />
                )}
              </Section>
              <Section title="Stock by location">
                <TableFrame>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Location</TableHead>
                        <TableHead className="text-right">On hand</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {balances.length === 0 ? (
                        <TableMessage colSpan={2}>Not stocked at any location yet.</TableMessage>
                      ) : (
                        balances.map((row) => (
                          <TableRow key={row.locationId}>
                            <TableCell>{row.locationName ?? "Unknown location"}</TableCell>
                            <TableCell className="text-right tabular-nums font-medium">{row.quantity}</TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </TableFrame>
              </Section>
              <RecordFields key={itemId} kind="stockItems" id={itemId} />
            </div>
            <div className="flex min-w-0 flex-col gap-6">
              {canWrite && !detail.isArchived ? (
                <Section title="Record a movement">
                  <MoveForm
                    stockItemId={detail.id}
                    locations={locations?.locations ?? []}
                    canIssueAsAssets={detail.tracksAsAssets && detail.canIssueAsAssets}
                  />
                </Section>
              ) : null}
              <Section title="Label">
                <ScanLabel title="Stock label" payload={stockLabelPayload(detail.sku)} />
              </Section>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="history">
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Movement</TableHead>
                  <TableHead className="hidden md:table-cell">Reason</TableHead>
                  <TableHead className="hidden sm:table-cell">By</TableHead>
                  <TableHead className="text-right">Quantity</TableHead>
                  <TableHead className="text-right">When</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {movements.length === 0 ? (
                  <TableMessage colSpan={5}>No movements yet.</TableMessage>
                ) : (
                  movements.map((movement) => (
                    <TableRow key={movement.id}>
                      <TableCell>
                        <span className="font-medium">{STOCK_MOVEMENT_LABELS[movement.movementType]}</span>
                        <span className="text-muted-foreground">
                          {movementPlace(movement.fromLocationName, movement.toLocationName)}
                        </span>
                        {movement.recipient ? (
                          <span className="ml-1 inline-flex items-center gap-1 text-muted-foreground">
                            · to {movement.recipient.name}
                            <NoAccountBadge kind={movement.recipient.kind} />
                          </span>
                        ) : null}
                        {movement.issuedToLocationName ? (
                          <span className="ml-1 text-muted-foreground">
                            · {movement.recipient ? "at" : "to"} {movement.issuedToLocationName}
                          </span>
                        ) : null}
                        {movement.assets.length > 0 ? (
                          <span className="ml-1 text-muted-foreground">
                            · as{" "}
                            {movement.assets.map((asset, index) => (
                              <span key={asset.id}>
                                {index > 0 ? ", " : ""}
                                <Link
                                  to="/assets/$assetId"
                                  params={{ assetId: asset.id }}
                                  className="font-mono text-primary hover:underline"
                                >
                                  {asset.assetTag}
                                </Link>
                              </span>
                            ))}
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell className="hidden text-muted-foreground md:table-cell">{movement.reason ?? "—"}</TableCell>
                      <TableCell className="hidden sm:table-cell">{movement.actorName ?? "—"}</TableCell>
                      <TableCell
                        className={`text-right tabular-nums font-medium ${movement.quantity < 0 ? "text-muted-foreground" : ""}`}
                      >
                        {signedQuantity(movement.movementType, movement.quantity)}
                      </TableCell>
                      <TableCell className="text-right text-muted-foreground">{formatWhen(movement.createdAt)}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
          {movements.length >= 20 ? (
            <p className="mt-2 text-sm text-muted-foreground">Showing the 20 most recent movements.</p>
          ) : null}
        </TabsContent>

        <TabsContent value="invoices">
          <AssetInvoices stockItemId={detail.id} canWrite={canWrite} />
        </TabsContent>
      </Tabs>

      <Dialog open={editingReorder} onOpenChange={setEditingReorder}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reorder point</DialogTitle>
            <DialogDescription>
              {detail.sku} shows as low, and joins the low-stock alert, at or below this many {unitLabel} across all
              locations.
            </DialogDescription>
          </DialogHeader>
          {editingReorder ? (
            <ReorderPointForm
              stockItemId={detail.id}
              reorderPoint={detail.reorderPoint}
              companyDefault={detail.defaultReorderPoint}
              onSaved={() => setEditingReorder(false)}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={editingCost} onOpenChange={setEditingCost}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Unit cost</DialogTitle>
            <DialogDescription>
              What one {detail.unit === "each" ? "unit" : detail.unit} of {detail.sku} costs. Stock reports value what is on
              hand with it.
            </DialogDescription>
          </DialogHeader>
          {editingCost ? (
            <UnitCostForm
              stockItemId={detail.id}
              unitCostMinor={detail.unitCostMinor}
              unitCurrency={detail.unitCurrency}
              onSaved={() => setEditingCost(false)}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <RemoveStockItemDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        stockItemId={detail.id}
        sku={detail.sku}
        name={detail.name}
        unit={detail.unit}
        onHand={onHand}
        locationCount={stockedAt}
        onRemoved={() => void navigate({ to: "/inventory" })}
        onRestored={(id) => void navigate({ to: "/inventory/$itemId", params: { itemId: id } })}
      />
    </Page>
  );
}

function UnitCostForm({
  stockItemId,
  unitCostMinor,
  unitCurrency,
  onSaved,
}: {
  stockItemId: string;
  unitCostMinor: number | null;
  unitCurrency: string | null;
  onSaved: () => void;
}) {
  const save = useMutation(api.stock.setUnitCost);
  const [draft, setDraft] = useState(() => moneyDraft(unitCostMinor, unitCurrency));
  const [busy, setBusy] = useState(false);

  function submit(clear: boolean) {
    const read = clear ? { ok: true as const, value: null } : readMoney(draft, "Unit cost");
    if (!read.ok) {
      toast.error(read.error);
      return;
    }
    setBusy(true);
    void save({
      stockItemId: stockItemId as never,
      unitCostMinor: read.value?.minor ?? null,
      ...(read.value ? { unitCurrency: read.value.currency } : {}),
    })
      .then(() => {
        toast.success(read.value ? `Unit cost set to ${formatMinor(read.value.minor, read.value.currency)}.` : "Unit cost cleared.");
        onSaved();
      })
      .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the unit cost.")))
      .finally(() => setBusy(false));
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit(false);
      }}
    >
      <MoneyFields id="unit-cost" label="Cost per unit" value={draft} onChange={setDraft} placeholder="12.99" />
      <div className="flex flex-wrap justify-end gap-2">
        {unitCostMinor !== null ? (
          <Button type="button" variant="outline" disabled={busy} onClick={() => submit(true)}>
            Clear
          </Button>
        ) : null}
        <Button type="submit" disabled={busy}>
          Save
        </Button>
      </div>
    </form>
  );
}

function ReorderPointForm({
  stockItemId,
  reorderPoint,
  companyDefault,
  onSaved,
}: {
  stockItemId: string;
  reorderPoint: number | null;
  companyDefault: number;
  onSaved: () => void;
}) {
  const save = useMutation(api.stock.setReorderPoint);
  const [value, setValue] = useState(reorderPoint === null ? "" : String(reorderPoint));
  const [busy, setBusy] = useState(false);

  function submit(next: number | null) {
    setBusy(true);
    void save({ stockItemId: stockItemId as never, reorderPoint: next })
      .then((result) => {
        toast.success(
          next === null
            ? `Using the company default of ${result.effectiveReorderPoint}.`
            : `Reorder point set to ${result.effectiveReorderPoint}.`,
        );
        onSaved();
      })
      .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the reorder point.")))
      .finally(() => setBusy(false));
  }

  const trimmed = value.trim();
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : null;
  const invalid = trimmed !== "" && (parsed === null || parsed > MAX_REORDER_POINT);

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (invalid) return;
        submit(trimmed === "" ? null : parsed);
      }}
    >
      <Field className="max-w-48">
        <FieldLabel htmlFor="reorder-point">Low at or below</FieldLabel>
        <Input
          id="reorder-point"
          inputMode="numeric"
          value={value}
          placeholder={String(companyDefault)}
          aria-invalid={invalid || undefined}
          onChange={(event) => setValue(event.target.value)}
        />
        <FieldDescription>
          Leave blank to use the company default ({companyDefault}). 0 flags the item only when it runs out.
        </FieldDescription>
      </Field>
      <div className="flex flex-wrap justify-end gap-2">
        {reorderPoint !== null ? (
          <Button type="button" variant="outline" disabled={busy} onClick={() => submit(null)}>
            Use company default
          </Button>
        ) : null}
        <Button type="submit" disabled={busy || invalid}>
          Save
        </Button>
      </div>
    </form>
  );
}

/** The ledger stores issues and write-offs as negative; a transfer is the amount moved. */
function signedQuantity(type: (typeof STOCK_MOVEMENT_TYPES)[number], quantity: number) {
  if (type === "transfer") return String(quantity);
  if (quantity < 0) return `−${Math.abs(quantity)}`;
  return `+${quantity}`;
}

function movementPlace(from: string | null, to: string | null) {
  if (from && to) return ` · ${from} → ${to}`;
  if (from) return ` · from ${from}`;
  if (to) return ` · to ${to}`;
  return "";
}

function RemoveStockItemDialog({
  open,
  onOpenChange,
  stockItemId,
  sku,
  name,
  unit,
  onHand,
  locationCount,
  onRemoved,
  onRestored,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  stockItemId: string;
  sku: string;
  name: string;
  unit: string;
  onHand: number;
  locationCount: number;
  onRemoved: () => void;
  onRestored: (stockItemId: string) => void;
}) {
  const archive = useMutation(api.stock.archive);
  const restore = useMutation(api.stock.restore);
  const units = `${onHand} ${unit === "each" ? (onHand === 1 ? "unit" : "units") : unit}`;

  function remove() {
    void archive({ stockItemId: stockItemId as never, ...(onHand > 0 ? { writeOffRemaining: true } : {}) })
      .then((result) => {
        onRemoved();
        toast.success(result.writtenOff > 0 ? `${sku} removed. ${result.writtenOff} written off.` : `${sku} removed.`, {
          action: {
            label: "Undo",
            onClick: () => {
              void restore({ stockItemId: stockItemId as never })
                .then(() => {
                  toast.success(
                    result.writtenOff > 0 ? `${sku} is back. Record a receipt to put the units back.` : `${sku} is back.`,
                  );
                  onRestored(stockItemId);
                })
                .catch((error: unknown) => toast.error(readConvexError(error, "Could not restore the item.")));
            },
          },
        });
      })
      .catch((error: unknown) => toast.error(readConvexError(error, "Could not remove the item.")));
  }

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            {onHand > 0
              ? `${units} at ${locationCount} ${locationCount === 1 ? "location" : "locations"} will be written off as an adjustment, then the item leaves the stock list.`
              : "The item leaves the stock list."}{" "}
            Its history, invoices, and audit trail are kept. You can undo right after.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={remove}>
            {onHand > 0 ? `Write off ${onHand} and remove` : "Remove item"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Most units one issue can turn into assets (stock.ts ISSUE_AS_ASSETS_MAX). */
const ISSUE_AS_ASSETS_MAX = 25;

type UnitRow = { assetTag: string; serial: string; tagEdited: boolean };

/** "2 assets", or "3 assets (1 new, 2 you already had)" when some existed. */
function issuedAssetsLabel(total: number, created: number | null) {
  const noun = total === 1 ? "1 asset" : `${total} assets`;
  if (created === null || created === total) {
    return noun;
  }
  const existing = total - created;
  return created === 0
    ? `${noun} you already had`
    : `${noun} (${created} new, ${existing} you already had)`;
}

function MoveForm({
  stockItemId,
  locations,
  canIssueAsAssets,
}: {
  stockItemId: string;
  locations: readonly LocationOption[];
  /** The category is "Asset and stock" and the viewer may create and assign assets. */
  canIssueAsAssets: boolean;
}) {
  const move = useMutation(api.stock.move);
  const [movementType, setMovementType] = useState<(typeof STOCK_MOVEMENT_TYPES)[number]>("receipt");
  const [quantity, setQuantity] = useState("1");
  const [fromLocationId, setFromLocationId] = useState("");
  const [toLocationId, setToLocationId] = useState("");
  const [recipient, setRecipient] = useState<PickedPerson | null>(null);
  const [issuedToLocationId, setIssuedToLocationId] = useState("");
  const [requestReceipt, setRequestReceipt] = useState(false);
  const [projectId, setProjectId] = useState("");
  const projectsOn = useFeature("projects");
  const navigate = useNavigate();
  const [asAssets, setAsAssets] = useState(true);
  const [units, setUnits] = useState<UnitRow[]>([]);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const trimmedQuantity = quantity.trim();
  const parsedQuantity = trimmedQuantity === "" ? Number.NaN : Number(trimmedQuantity);
  const quantityValid =
    movementType === "adjustment"
      ? Number.isSafeInteger(parsedQuantity) && parsedQuantity !== 0 && Math.abs(parsedQuantity) <= 1_000_000
      : Number.isSafeInteger(parsedQuantity) && parsedQuantity >= 1 && parsedQuantity <= 1_000_000;
  const unitCount = Math.floor(parsedQuantity);
  const issuingAsAssets = canIssueAsAssets && movementType === "issue" && asAssets;
  const unitsValid = Number.isInteger(unitCount) && unitCount >= 1 && unitCount <= ISSUE_AS_ASSETS_MAX;
  const suggested = useQuery(
    api.stock.suggestAssetTags,
    issuingAsAssets && unitsValid ? { stockItemId: stockItemId as never, count: unitCount } : "skip",
  );
  useEffect(() => {
    if (!issuingAsAssets || !unitsValid) {
      return;
    }
    setUnits((rows) =>
      Array.from({ length: unitCount }, (_, index) => {
        const row = rows[index];
        if (row?.tagEdited) {
          return row;
        }
        return { assetTag: suggested?.[index] ?? row?.assetTag ?? "", serial: row?.serial ?? "", tagEdited: false };
      }),
    );
  }, [issuingAsAssets, unitsValid, unitCount, suggested]);
  const updateUnit = (index: number, patch: Partial<UnitRow>) =>
    setUnits((rows) => rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  const wantsReceipt = movementType === "issue" && Boolean(recipient) && requestReceipt;
  const needsFrom = movementType === "issue" || movementType === "transfer";
  const needsTo = movementType !== "issue";
  const ledgerTypes = STOCK_MOVEMENT_TYPES.filter((value) => value !== "transfer" && value !== "count");
  const missingFrom = needsFrom && !fromLocationId;
  const missingTo = needsTo && !toLocationId;
  const missingRecipient = issuingAsAssets && !recipient;
  const missingAssetTags =
    issuingAsAssets && (!unitsValid || units.slice(0, unitCount).some((row) => !row.assetTag.trim()));
  const disabledReason = missingFrom
    ? "Choose a source location to record this movement."
    : missingTo
      ? "Choose a destination location to record this movement."
      : !quantityValid
        ? movementType === "adjustment"
          ? "Enter a non-zero whole number."
          : "Enter a positive whole number."
        : missingRecipient
          ? "Choose who received it to issue it as assets."
          : missingAssetTags
            ? unitsValid
              ? "Give each unit an asset tag."
              : `Issue 1 to ${ISSUE_AS_ASSETS_MAX} units as assets at a time.`
            : null;
  return (
    <form
      className="grid gap-3 rounded-lg border bg-card p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        if (disabledReason) {
          toast.error(disabledReason);
          return;
        }
        setBusy(true);
        void move({
          stockItemId: stockItemId as never,
          movementType,
          quantity: parsedQuantity,
          ...(needsFrom && fromLocationId ? { fromLocationId: fromLocationId as never } : {}),
          ...(needsTo && toLocationId ? { toLocationId: toLocationId as never } : {}),
          ...(movementType === "issue" && recipient
            ? recipient.userId
              ? { recipientUserId: recipient.userId }
              : { recipientPersonId: recipient.personId! }
            : {}),
          ...(movementType === "issue" && issuedToLocationId ? { issuedToLocationId: issuedToLocationId as never } : {}),
          ...(wantsReceipt ? { requestReceipt: true } : {}),
          ...(movementType === "issue" && projectId ? { projectId: projectId as never } : {}),
          ...(issuingAsAssets
            ? {
                asAssets: units.slice(0, unitCount).map((row) => ({
                  assetTag: row.assetTag.trim(),
                  ...(row.serial.trim() ? { serial: row.serial.trim() } : {}),
                })),
                idempotencyKey,
              }
            : {}),
        })
          .then((result) => {
            setIdempotencyKey(crypto.randomUUID());
            setUnits([]);
            setQuantity("1");
            setRecipient(null);
            setIssuedToLocationId("");
            setRequestReceipt(false);
            setProjectId("");
            const receiptId = result.receiptId;
            if (receiptId) {
              toast.success(
                result.assetIds.length > 0
                  ? `Issued as ${issuedAssetsLabel(result.assetIds.length, result.assetsCreated)}. A receipt to sign is on its way to them.`
                  : "Issued. A receipt to sign is on its way to them.",
                {
                  action: {
                    label: "Open receipt",
                    onClick: () => void navigate({ to: "/receipts/$receiptId", params: { receiptId } }),
                  },
                },
              );
              return;
            }
            if (result.assetIds.length > 0) {
              toast.success(`Issued as ${issuedAssetsLabel(result.assetIds.length, result.assetsCreated)}, assigned to them.`);
              return;
            }
            toast.success("Movement recorded");
          })
          .catch((error: unknown) => toast.error(readConvexError(error, "Movement failed.")))
          .finally(() => setBusy(false));
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field>
          <FieldLabel htmlFor="move-type">Type</FieldLabel>
          <OptionSelect
            id="move-type"
            value={movementType}
            onValueChange={(value) => setMovementType(value as typeof movementType)}
            options={ledgerTypes.map((value) => ({ value, label: STOCK_MOVEMENT_LABELS[value] }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="qty">Quantity</FieldLabel>
          <Input id="qty" inputMode="numeric" value={quantity} onChange={(event) => setQuantity(event.target.value)} />
        </Field>
      </div>
      {needsFrom ? (
        <Field>
          <FieldLabel htmlFor="move-from">From</FieldLabel>
          <LocationPicker
            id="move-from"
            value={fromLocationId}
            onValueChange={setFromLocationId}
            placeholder="Choose a location"
            canCreate={false}
            locations={locations}
          />
        </Field>
      ) : null}
      {movementType === "issue" ? (
        <Field>
          <FieldLabel htmlFor="move-recipient">{issuingAsAssets ? "Issued to a person" : "Issued to a person (optional)"}</FieldLabel>
          <PersonPicker
            id="move-recipient"
            value={recipient}
            clearable
            onChange={(person) => {
              setRecipient(person);
              if (!person) setRequestReceipt(false);
            }}
            placeholder="Nobody in particular"
          />
          {recipient?.kind === "directory" ? (
            <p className="text-xs text-muted-foreground">No Nidus sign-in. Recorded against their directory entry; no account is created.</p>
          ) : null}
          {recipient ? (
            <CheckField
              id="move-receipt"
              checked={requestReceipt}
              onCheckedChange={setRequestReceipt}
              label="Email them a receipt to sign"
            />
          ) : null}
        </Field>
      ) : null}
      {movementType === "issue" && canIssueAsAssets ? (
        <Field>
          <CheckField
            id="move-as-assets"
            checked={asAssets}
            onCheckedChange={setAsAssets}
            label="Create an asset for each unit"
          />
          <p className="text-xs text-muted-foreground">
            Each unit becomes an asset assigned to them. Add the serial so discovery links the device automatically. To
            hand over an asset you already have, type or scan its tag or serial in that row.
          </p>
          {asAssets && unitsValid ? (
            <div className="grid gap-2">
              {units.slice(0, unitCount).map((row, index) => (
                <div key={index} className="grid grid-cols-2 gap-2">
                  <Input
                    aria-label={`Asset tag for unit ${index + 1}`}
                    placeholder="Asset tag"
                    className="font-mono"
                    value={row.assetTag}
                    onChange={(event) => updateUnit(index, { assetTag: event.target.value, tagEdited: true })}
                  />
                  <Input
                    aria-label={`Serial for unit ${index + 1}`}
                    placeholder="Serial"
                    className="font-mono"
                    value={row.serial}
                    onChange={(event) => updateUnit(index, { serial: event.target.value })}
                  />
                </div>
              ))}
            </div>
          ) : asAssets ? (
            <p className="text-xs text-destructive">Issue 1 to {ISSUE_AS_ASSETS_MAX} units at a time as assets.</p>
          ) : null}
        </Field>
      ) : null}
      {movementType === "issue" ? (
        <Field>
          <FieldLabel htmlFor="move-issued-location">Issued to a location (optional)</FieldLabel>
          <LocationPicker
            id="move-issued-location"
            value={issuedToLocationId}
            onValueChange={setIssuedToLocationId}
            placeholder="Nowhere in particular"
            noneLabel="Nowhere in particular"
            locations={locations}
          />
          <p className="text-xs text-muted-foreground">Where it is used, like a conference room or site. It leaves stock either way.</p>
        </Field>
      ) : null}
      {movementType === "issue" && projectsOn ? (
        <Field>
          <FieldLabel htmlFor="move-project">For a project (optional)</FieldLabel>
          <ProjectSelect id="move-project" value={projectId} onValueChange={setProjectId} />
        </Field>
      ) : null}
      {needsTo ? (
        <Field>
          <FieldLabel htmlFor="move-to">To</FieldLabel>
          <LocationPicker id="move-to" value={toLocationId} onValueChange={setToLocationId} placeholder="Select" locations={locations} />
        </Field>
      ) : null}
      <div className="flex flex-col gap-1.5">
        {disabledReason ? <p className="text-xs text-muted-foreground">{disabledReason}</p> : null}
        <div className="flex justify-end">
          <Button type="submit" disabled={busy || Boolean(disabledReason)}>
            {busy ? <Spinner /> : null}
            Record movement
          </Button>
        </div>
      </div>
    </form>
  );
}
