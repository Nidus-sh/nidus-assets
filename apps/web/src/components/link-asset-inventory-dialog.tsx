import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import { readConvexError, type AssetOwnership } from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import { ArrowLeft, Check, PackagePlus, Unlink } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { CategoryPicker, LocationPicker } from "~/components/catalog-pickers";
import { CheckField } from "~/components/check-field";
import { BlockSkeleton } from "~/components/loading";
import { MoneyFields, moneyDraft, readMoney } from "~/components/money-fields";
import { SearchInput } from "~/components/page-kit";
import { LevelBadge } from "~/components/stock-level";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";

type StockAction = "none" | "add" | "pull";

export function LinkAssetInventoryDialog({
  open,
  onOpenChange,
  assetId,
  assetTag,
  assetName,
  assetLocationId,
  assetOwnership,
  currentStockItem,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assetId: Id<"assets">;
  assetTag: string;
  assetName: string;
  assetLocationId: Id<"locations"> | null;
  assetOwnership: AssetOwnership;
  currentStockItem: { id: Id<"stockItems">; sku: string; name: string } | null;
}) {
  const access = useMyAccess();
  const stockList = useQuery(api.stock.list, open ? {} : "skip");
  const categories = useQuery(api.categories.list, open ? {} : "skip");
  const locations = useQuery(api.locations.list, open ? {} : "skip");
  const linkInventory = useMutation(api.assets.linkInventory);

  const [selectedId, setSelectedId] = useState<string>(currentStockItem?.id ?? "");
  const [search, setSearch] = useState("");
  const [stockAction, setStockAction] = useState<StockAction>("none");
  const [locationId, setLocationId] = useState<string>(assetLocationId ?? "");
  const [markOwned, setMarkOwned] = useState(false);
  const [creatingStock, setCreatingStock] = useState(false);
  const [busy, setBusy] = useState(false);

  const stockDetail = useQuery(
    api.stock.get,
    open && selectedId ? { stockItemId: selectedId as never } : "skip",
  );

  // Reset form state each time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setSelectedId(currentStockItem?.id ?? "");
    setSearch("");
    setStockAction("none");
    setLocationId(assetLocationId ?? "");
    setMarkOwned(false);
    setCreatingStock(false);
  }, [open, currentStockItem?.id, assetLocationId]);

  const canWriteInventory = access?.permissions.includes("inventory.write") ?? false;

  const assetCategoryIds = useMemo(
    () =>
      new Set(
        (categories?.categories ?? [])
          .filter((item) => !item.isArchived && item.kind !== "stock")
          .map((item) => item.id),
      ),
    [categories],
  );
  const bothCategories = useMemo(
    () => (categories?.categories ?? []).filter((item) => !item.isArchived && item.kind === "both"),
    [categories],
  );
  const activeLocations = useMemo(
    () => (locations?.locations ?? []).filter((location) => !location.isArchived),
    [locations],
  );

  const eligibleItems = useMemo(() => {
    const items = (stockList?.items ?? []).filter(
      (item) =>
        (item.categoryId !== null && assetCategoryIds.has(item.categoryId)) ||
        item.id === currentStockItem?.id,
    );
    const term = search.trim().toLowerCase();
    return items
      .filter(
        (item) =>
          !term ||
          item.sku.toLowerCase().includes(term) ||
          item.name.toLowerCase().includes(term) ||
          (item.categoryName ?? "").toLowerCase().includes(term),
      )
      .sort((left, right) => left.sku.localeCompare(right.sku));
  }, [stockList, assetCategoryIds, currentStockItem?.id, search]);

  const onHandAtLocation =
    locationId && stockDetail
      ? (stockDetail.balances.find((balance) => balance.locationId === locationId)?.quantity ?? 0)
      : 0;

  // When switching to "pull", default to a stocked location if the current location has 0 on hand.
  function chooseStockAction(next: StockAction) {
    setStockAction(next);
    if (next === "pull" && stockDetail) {
      const currentQty = locationId
        ? (stockDetail.balances.find((balance) => balance.locationId === locationId)?.quantity ?? 0)
        : 0;
      if (currentQty < 1) {
        const stocked = stockDetail.balances.find((balance) => balance.quantity > 0);
        if (stocked) setLocationId(stocked.locationId);
      }
    }
  }

  function submitLink() {
    if (!selectedId) {
      toast.error("Choose an inventory item first.");
      return;
    }
    if ((stockAction === "add" || stockAction === "pull") && !locationId) {
      toast.error("Choose a location for the inventory adjustment.");
      return;
    }
    if (stockAction === "pull" && stockDetail && onHandAtLocation < 1) {
      toast.error("That location has 0 on hand to pull.");
      return;
    }
    setBusy(true);
    void linkInventory({
      assetId,
      stockItemId: selectedId as never,
      stockAction,
      ...(stockAction !== "none" && locationId ? { locationId: locationId as never } : {}),
      ...(assetOwnership !== "owned" && markOwned ? { markOwned: true } : {}),
    })
      .then((result) => {
        const parts = ["Connected to inventory"];
        if (result.stockChanged === "add") parts.push("added 1 to inventory");
        else if (result.stockChanged === "pull") parts.push("pulled 1 from inventory");
        if (result.markedOwned) parts.push("marked as Owned");
        toast.success(`${parts.join(" · ")}.`);
        onOpenChange(false);
      })
      .catch((error: unknown) => toast.error(readConvexError(error, "Could not connect to inventory.")))
      .finally(() => setBusy(false));
  }

  function disconnect() {
    setBusy(true);
    void linkInventory({ assetId, stockItemId: null })
      .then(() => {
        toast.success("Disconnected from inventory. Stock counts were not changed.");
        onOpenChange(false);
      })
      .catch((error: unknown) => toast.error(readConvexError(error, "Could not disconnect from inventory.")))
      .finally(() => setBusy(false));
  }

  const loading =
    access === undefined || stockList === undefined || categories === undefined || locations === undefined;
  const pullUnavailable = stockAction === "pull" && Boolean(stockDetail) && (!locationId || onHandAtLocation < 1);
  const submitLabel =
    stockAction === "add"
      ? "Connect and add 1"
      : stockAction === "pull"
        ? "Connect and pull 1"
        : currentStockItem
          ? "Save link"
          : "Connect to inventory";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{creatingStock ? "New inventory item" : currentStockItem ? "Inventory link" : "Connect to inventory"}</DialogTitle>
          <DialogDescription>
            {creatingStock
              ? `Create an Assets and stock SKU for ${assetTag}, then choose whether to adjust inventory.`
              : `Link ${assetTag} (${assetName}) to an inventory SKU, and choose whether to change stock on hand.`}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <BlockSkeleton bordered={false} lines={4} label="Loading inventory…" />
        ) : creatingStock && canWriteInventory ? (
          <InlineCreateInventoryForm
            initialName={search.trim() || assetName}
            defaultReorderPoint={stockList.defaultReorderPoint}
            categories={bothCategories}
            onBack={() => setCreatingStock(false)}
            onCreated={(stockItemId) => {
              setSelectedId(stockItemId);
              setCreatingStock(false);
            }}
          />
        ) : (
          <form
            className="flex flex-col gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              submitLink();
            }}
          >
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium">Inventory item</span>
                {canWriteInventory ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => setCreatingStock(true)}>
                    <PackagePlus />
                    New item
                  </Button>
                ) : null}
              </div>
              <search aria-label="Search inventory items">
                <SearchInput
                  value={search}
                  onChange={setSearch}
                  placeholder="Search SKU, name, or category"
                  label="Search inventory"
                  className="sm:max-w-none"
                />
              </search>
              <div className="max-h-56 divide-y overflow-y-auto rounded-md border">
                {eligibleItems.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 px-4 py-6 text-center text-sm text-muted-foreground">
                    <span>
                      {search.trim()
                        ? `No stocked asset item matching "${search.trim()}".`
                        : "No Assets and stock items yet."}
                    </span>
                    {canWriteInventory ? (
                      <Button type="button" size="sm" variant="outline" onClick={() => setCreatingStock(true)}>
                        <PackagePlus />
                        New item
                      </Button>
                    ) : null}
                  </div>
                ) : (
                  eligibleItems.map((item) => {
                    const active = selectedId === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSelectedId(item.id)}
                        className={cn(
                          "flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/50",
                          active && "bg-accent/60",
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Check className={cn("size-4 shrink-0 text-primary", active ? "opacity-100" : "opacity-0")} />
                          <div className="min-w-0">
                            <div className="truncate font-medium">{item.name}</div>
                            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                              <span className="font-mono">{item.sku}</span>
                              {item.categoryName ? <span>· {item.categoryName}</span> : null}
                            </div>
                          </div>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-2 text-xs tabular-nums text-muted-foreground">
                          <LevelBadge onHand={item.onHand} reorderPoint={item.effectiveReorderPoint} />
                          <span>{item.onHand} on hand</span>
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium">Inventory count</legend>
              <label
                htmlFor="link-stock-none"
                className={cn(
                  "flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm transition-colors hover:bg-muted/40",
                  stockAction === "none" && "border-primary bg-accent/30",
                )}
              >
                <input
                  id="link-stock-none"
                  type="radio"
                  name="stock-action"
                  value="none"
                  checked={stockAction === "none"}
                  onChange={() => chooseStockAction("none")}
                  className="mt-0.5 accent-primary"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="font-medium">Don&apos;t change inventory count</span>
                  <span className="text-xs text-muted-foreground">
                    Link only. Best when shelf stock is already accurate or a bought-out device stays in use.
                  </span>
                </span>
              </label>

              {canWriteInventory ? (
                <label
                  htmlFor="link-stock-add"
                  className={cn(
                    "flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm transition-colors hover:bg-muted/40",
                    stockAction === "add" && "border-primary bg-accent/30",
                  )}
                >
                  <input
                    id="link-stock-add"
                    type="radio"
                    name="stock-action"
                    value="add"
                    checked={stockAction === "add"}
                    onChange={() => chooseStockAction("add")}
                    className="mt-0.5 accent-primary"
                  />
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium">Add 1 unit to inventory</span>
                    <span className="text-xs text-muted-foreground">
                      Records a +1 receipt at the chosen location (for example, buying out a leased item and putting it into stock).
                    </span>
                  </span>
                </label>
              ) : null}

              <label
                htmlFor="link-stock-pull"
                className={cn(
                  "flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm transition-colors hover:bg-muted/40",
                  stockAction === "pull" && "border-primary bg-accent/30",
                )}
              >
                <input
                  id="link-stock-pull"
                  type="radio"
                  name="stock-action"
                  value="pull"
                  checked={stockAction === "pull"}
                  onChange={() => chooseStockAction("pull")}
                  className="mt-0.5 accent-primary"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="font-medium">Pull 1 unit from inventory</span>
                  <span className="text-xs text-muted-foreground">
                    Deducts 1 from stock on hand (for example, if this asset was added standalone by mistake).
                  </span>
                </span>
              </label>
            </fieldset>

            {stockAction !== "none" ? (
              <Field>
                <FieldLabel htmlFor="link-stock-location">
                  {stockAction === "add" ? "Add to location" : "Pull from location"}
                </FieldLabel>
                <LocationPicker
                  id="link-stock-location"
                  value={locationId}
                  onValueChange={setLocationId}
                  placeholder="Choose a location"
                  locations={activeLocations}
                  loading={locations === undefined}
                />
                {selectedId && stockDetail && locationId ? (
                  <FieldDescription>
                    {stockAction === "add"
                      ? `${onHandAtLocation} on hand here → becomes ${onHandAtLocation + 1}.`
                      : onHandAtLocation >= 1
                        ? `${onHandAtLocation} on hand here → becomes ${onHandAtLocation - 1}.`
                        : "0 on hand at this location. Choose a stocked location or link without changing count."}
                  </FieldDescription>
                ) : null}
              </Field>
            ) : null}

            {assetOwnership !== "owned" ? (
              <CheckField
                id="link-mark-owned"
                checked={markOwned}
                onCheckedChange={setMarkOwned}
                label="Mark asset as Owned (lease buyout)"
              />
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
              <div>
                {currentStockItem ? (
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={disconnect}>
                    <Unlink />
                    Disconnect
                  </Button>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={busy || !selectedId || pullUnavailable}>
                  {busy ? "Saving…" : submitLabel}
                </Button>
              </div>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function InlineCreateInventoryForm({
  initialName,
  defaultReorderPoint,
  categories,
  onBack,
  onCreated,
}: {
  initialName: string;
  defaultReorderPoint: number | null;
  categories: Array<{ id: string; name: string }>;
  onBack: () => void;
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

  return (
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
          <FieldLabel htmlFor="link-new-sku">SKU</FieldLabel>
          <Input
            id="link-new-sku"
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
          <FieldLabel htmlFor="link-new-name">Name</FieldLabel>
          <Input
            id="link-new-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            autoComplete="off"
          />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="link-new-category">Category</FieldLabel>
        <CategoryPicker
          id="link-new-category"
          kind="both"
          value={categoryId}
          onValueChange={setCategoryId}
          placeholder="Choose a category"
          noneLabel="None"
          categories={categories}
        />
        <FieldDescription>
          Choose an &ldquo;Assets and stock&rdquo; category so this SKU stays available for assets.
        </FieldDescription>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="link-new-unit">Unit</FieldLabel>
          <Input id="link-new-unit" value={unit} onChange={(event) => setUnit(event.target.value)} placeholder="each" />
        </Field>
        <Field>
          <FieldLabel htmlFor="link-new-reorder">Reorder at</FieldLabel>
          <Input
            id="link-new-reorder"
            inputMode="numeric"
            value={reorderPoint}
            aria-invalid={reorderInvalid || undefined}
            onChange={(event) => setReorderPoint(event.target.value)}
            placeholder={defaultReorderPoint === null ? "Default" : `Default (${defaultReorderPoint})`}
          />
        </Field>
      </div>
      <MoneyFields id="link-new-cost" label="Unit cost (optional)" value={unitCost} onChange={setUnitCost} placeholder="1299.00" />
      <div className="flex justify-between gap-2 pt-1">
        <Button type="button" variant="outline" onClick={onBack} disabled={busy}>
          <ArrowLeft />
          Back
        </Button>
        <Button type="submit" disabled={busy || reorderInvalid}>
          {busy ? "Creating…" : "Create and select"}
        </Button>
      </div>
    </form>
  );
}
