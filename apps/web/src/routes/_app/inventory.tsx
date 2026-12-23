import { Kits } from "~/components/kits";
import { useFeature } from "~/lib/features";
import { FieldReports } from "~/components/record-fields";
import { useStockFields } from "~/components/stock-fields";
import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import { readConvexError, stockLevel } from "@itam/shared";
import { createFileRoute, Link, Outlet, redirect, useMatch, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ArrowLeftRight, ChevronRight, FileDown, FileUp, PackagePlus } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { BlockSkeleton, TableSkeleton } from "~/components/loading";
import { ScopeNotice, useScoped } from "~/components/scope-notice";
import { DiscrepancyReview } from "~/components/discrepancy-review";
import { OfflineCountPanel } from "~/components/offline-count-panel";
import { FilterSelect, PageHeader, SearchInput, StatGrid, StatTile, formatWhen } from "~/components/page-kit";
import { LevelBadge } from "~/components/stock-level";
import { MoneyFields, moneyDraft, readMoney } from "~/components/money-fields";
import { StockTransferForm } from "~/components/stock-transfer-form";
import { CategoryPicker } from "~/components/catalog-pickers";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";

export const Route = createFileRoute("/_app/inventory")({
  /** Old `?item=` links (from before items had their own page) redirect there. */
  validateSearch: (search: Record<string, unknown>): { item?: string } =>
    typeof search.item === "string" && search.item ? { item: search.item } : {},
  beforeLoad: ({ search }) => {
    if (search.item) {
      throw redirect({ to: "/inventory/$itemId", params: { itemId: search.item }, replace: true });
    }
  },
  component: InventoryRoute,
});

type StockFilter = "all" | "low" | "out";
type StockRow = {
  id: string;
  sku: string;
  name: string;
  unit: string;
  categoryName: string | null;
  onHand: number;
  locationCount: number;
  reorderPoint: number | null;
  effectiveReorderPoint: number;
};

function InventoryRoute() {
  const detail = useMatch({ from: "/_app/inventory/$itemId", shouldThrow: false });
  return detail ? <Outlet /> : <InventoryPage />;
}

function InventoryPage() {
  const access = useMyAccess();
  // Bulk import and export cover every location, so a location-scoped person cannot use them (#66).
  const scoped = useScoped();
  const items = useQuery(api.stock.list, {});
  const locations = useQuery(api.locations.list, {});
  const openDiscrepancies = useQuery(api.discrepancies.list, { status: "open" });
  const canWrite = access?.permissions.includes("inventory.write") ?? false;
  const receipts = useFeature("receipts");
  const showKits = receipts && (canWrite || access?.permissions.includes("assets.assign"));
  const canWriteAssets = access?.permissions.includes("assets.write") ?? false;
  const canCount = canWrite || canWriteAssets;
  const [tab, setTab] = useState("stock");
  const [filter, setFilter] = useState<StockFilter>("all");
  const navigate = useNavigate();
  const openItem = (itemId: string) => void navigate({ to: "/inventory/$itemId", params: { itemId } });
  const [creating, setCreating] = useState(false);
  const [transferring, setTransferring] = useState(false);

  const rows: StockRow[] = items?.items ?? [];
  const totals = useMemo(() => {
    let units = 0;
    let low = 0;
    let out = 0;
    for (const row of rows) {
      units += row.onHand;
      const level = stockLevel(row.onHand, row.effectiveReorderPoint);
      if (level === "low") low += 1;
      if (level === "out") out += 1;
    }
    return { units, low, out };
  }, [rows]);
  const reviewCount = openDiscrepancies?.discrepancies.length ?? 0;

  function showFilter(next: StockFilter) {
    setFilter(next);
    setTab("stock");
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Inventory"
        description="Consumables and spares, counted by location."
        actions={
          <div className="flex flex-wrap gap-2">
            {scoped ? null : (
              <Button asChild variant="outline">
                <Link to="/exports" search={{ kind: "stock" }}>
                  <FileDown />
                  Export CSV
                </Link>
              </Button>
            )}
            {canWrite ? (
              <>
                {scoped ? null : (
                  <Button asChild variant="outline">
                    <Link to="/import" search={{ kind: "stock" }}>
                      <FileUp />
                      Import CSV
                    </Link>
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  disabled={!items || !locations}
                  onClick={() => setTransferring(true)}
                >
                  <ArrowLeftRight />
                  Transfer
                </Button>
                <Button type="button" onClick={() => setCreating(true)}>
                  <PackagePlus />
                  New item
                </Button>
              </>
            ) : null}
          </div>
        }
      />
      <ScopeNotice />

      <StatGrid>
        <StatTile label="Items" value={items ? rows.length : null} onClick={() => showFilter("all")} active={tab === "stock" && filter === "all"} />
        <StatTile label="Units on hand" value={items ? totals.units : null} />
        <StatTile
          label="Low stock"
          hint={items ? `At or below reorder point (default ${items.defaultReorderPoint})` : undefined}
          value={items ? totals.low : null}
          tone={totals.low > 0 ? "warn" : undefined}
          onClick={() => showFilter("low")}
          active={tab === "stock" && filter === "low"}
        />
        <StatTile
          label="Out of stock"
          value={items ? totals.out : null}
          tone={totals.out > 0 ? "bad" : undefined}
          onClick={() => showFilter("out")}
          active={tab === "stock" && filter === "out"}
        />
      </StatGrid>

      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <TabsList className="w-full justify-start overflow-x-auto overflow-y-hidden [scrollbar-width:none] sm:w-auto">
          <TabsTrigger value="stock">Stock</TabsTrigger>
          {showKits ? <TabsTrigger value="kits">Kits</TabsTrigger> : null}
          <TabsTrigger value="review">
            Review
            {reviewCount > 0 ? (
              <Badge variant="secondary" className="ml-1 px-1.5 tabular-nums">
                {reviewCount}
              </Badge>
            ) : null}
          </TabsTrigger>
          {canCount ? <TabsTrigger value="counts">Counts</TabsTrigger> : null}
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>

        <TabsContent value="stock">
          <StockTable
            rows={rows}
            loading={items === undefined}
            capped={items?.capped ?? false}
            filter={filter}
            onFilterChange={setFilter}
            onOpen={openItem}
          />
        </TabsContent>

        {showKits ? <TabsContent value="kits"><Kits /></TabsContent> : null}
        <TabsContent value="review">
          <DiscrepancyReview canAdjust={canWrite} canDismissStock={canWrite} canDismissOther={canCount} />
        </TabsContent>

        {canCount ? (
          <TabsContent value="counts" className="flex flex-col gap-4">
            <OfflineCountPanel />
            <CountSessions />
          </TabsContent>
        ) : null}

        <TabsContent value="activity">
          <ActivityTable />
        </TabsContent>
      </Tabs>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New stock item</DialogTitle>
            <DialogDescription>Starts at zero. Record a receipt to add units.</DialogDescription>
          </DialogHeader>
          <CreateStockForm defaultReorderPoint={items?.defaultReorderPoint ?? null} onCreated={() => setCreating(false)} />
        </DialogContent>
      </Dialog>

      <Dialog open={transferring} onOpenChange={setTransferring}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Transfer stock</DialogTitle>
            <DialogDescription>
              The confirmed quantity is what moves. A difference from the expected quantity goes to Review.
            </DialogDescription>
          </DialogHeader>
          {items && locations ? <StockTransferForm embedded items={items.items} locations={locations.locations} /> : null}
        </DialogContent>
      </Dialog>
      <FieldReports kind="stockItems" />
    </div>
  );
}


function StockTable({
  rows,
  loading,
  capped,
  filter,
  onFilterChange,
  onOpen,
}: {
  rows: StockRow[];
  loading: boolean;
  capped: boolean;
  filter: StockFilter;
  onFilterChange: (filter: StockFilter) => void;
  onOpen: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const categories = useMemo(
    () => [...new Set(rows.map((row) => row.categoryName).filter((name): name is string => Boolean(name)))].sort(),
    [rows],
  );
  const term = query.trim().toLowerCase();
  const visible = rows
    .filter((row) => (filter === "all" ? true : stockLevel(row.onHand, row.effectiveReorderPoint) === filter))
    .filter((row) => (category === "all" ? true : row.categoryName === category))
    .filter((row) => !term || row.sku.toLowerCase().includes(term) || row.name.toLowerCase().includes(term))
    .sort((left, right) => left.sku.localeCompare(right.sku));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={query} onChange={setQuery} placeholder="Search SKU, name, or details" label="Search stock" />
        <FilterSelect
          ariaLabel="Category"
          value={category}
          onValueChange={setCategory}
          options={[{ value: "all", label: "All categories" }, ...categories.map((name) => ({ value: name, label: name }))]}
        />
        <FilterSelect
          ariaLabel="Stock level"
          value={filter}
          onValueChange={(value) => onFilterChange(value as StockFilter)}
          options={[
            { value: "all", label: "Any level" },
            { value: "low", label: "Low stock" },
            { value: "out", label: "Out of stock" },
          ]}
        />
      </div>
      <div className="rounded-lg border">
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
            {loading ? (
              <TableSkeleton colSpan={7} label="Loading stock…" />
            ) : visible.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                  {rows.length === 0 ? "No stock items yet." : "Nothing matches these filters."}
                </TableCell>
              </TableRow>
            ) : (
              visible.map((row) => (
                <TableRow
                  key={row.id}
                  className="cursor-pointer"
                  tabIndex={0}
                  onClick={() => onOpen(row.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onOpen(row.id);
                    }
                  }}
                >
                  <TableCell className="font-mono text-xs">{row.sku}</TableCell>
                  <TableCell className="max-w-[16rem] truncate font-medium">{row.name}</TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell">{row.categoryName ?? "—"}</TableCell>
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
                      <span className="hidden w-10 text-left text-xs text-muted-foreground lg:inline">{row.unit}</span>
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
      </div>
      {capped ? <p className="text-sm text-muted-foreground">Showing the first items. Search to narrow the list.</p> : null}
    </div>
  );
}

function CountSessions() {
  const sessions = useQuery(api.counts.list, {});
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-sm font-medium">Synced counts</h2>
        <p className="text-sm text-muted-foreground">Counts record variances. On-hand changes only when an adjustment is approved in Review.</p>
      </div>
      <div className="rounded-lg border p-4">
        {sessions === undefined ? (
          <BlockSkeleton bordered={false} lines={2} label="Loading counts…" />
        ) : sessions.sessions.length === 0 ? (
          <p className="text-sm text-muted-foreground">No synced counts yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Session</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Counted by</TableHead>
                <TableHead className="text-right">When</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sessions.sessions.map((session) => (
                <TableRow key={session.id}>
                  <TableCell className="font-mono text-xs">{session.clientSessionKey}</TableCell>
                  <TableCell className="capitalize">{session.status}</TableCell>
                  <TableCell>{session.startedByName}</TableCell>
                  <TableCell className="text-right text-muted-foreground">
                    {formatWhen(session.syncedAt ?? session.openedAt)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </section>
  );
}

function ActivityTable() {
  const activity = useQuery(api.operations.list, {});
  const rows: Array<{ id: string; kind: string; what: ReactNode; where: string; who: string; at: number }> = [];
  for (const row of activity?.stockTransfers ?? []) {
    rows.push({
      id: row.id,
      kind: "Stock transfer",
      what: <span><span className="font-mono text-xs">{row.sku}</span> × {row.quantity}</span>,
      where: `${row.fromPath ?? "—"} → ${row.toPath ?? "—"}`,
      who: row.actorName,
      at: row.createdAt,
    });
  }
  for (const row of activity?.assetTransfers ?? []) {
    rows.push({
      id: row.id,
      kind: "Asset move",
      what: (
        <span>
          <span className="font-mono text-xs">{row.assetTag}</span>
          {row.assigneeName ? <span className="text-muted-foreground"> · with {row.assigneeName}</span> : null}
        </span>
      ),
      where: `${row.fromPath ?? "—"} → ${row.toPath ?? "—"}`,
      who: row.actorName,
      at: row.createdAt,
    });
  }
  for (const row of activity?.adjustments ?? []) {
    rows.push({
      id: row.id,
      kind: "Adjustment",
      what: <span><span className="font-mono text-xs">{row.sku}</span> × {row.quantity}</span>,
      where: "—",
      who: row.actorName,
      at: row.createdAt,
    });
  }
  rows.sort((left, right) => right.at - left.at);
  return (
    <div className="rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Type</TableHead>
            <TableHead>What</TableHead>
            <TableHead className="hidden md:table-cell">Where</TableHead>
            <TableHead className="hidden sm:table-cell">By</TableHead>
            <TableHead className="text-right">When</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {activity === undefined ? (
            <TableSkeleton colSpan={5} label="Loading activity…" />
          ) : rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                No transfers or adjustments yet.
              </TableCell>
            </TableRow>
          ) : (
            rows.map((row) => (
              <TableRow key={`${row.kind}-${row.id}`}>
                <TableCell>
                  <Badge variant="outline">{row.kind}</Badge>
                </TableCell>
                <TableCell>{row.what}</TableCell>
                <TableCell className="hidden text-muted-foreground md:table-cell">{row.where}</TableCell>
                <TableCell className="hidden sm:table-cell">{row.who}</TableCell>
                <TableCell className="text-right text-muted-foreground">{formatWhen(row.at)}</TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}

function CreateStockForm({
  defaultReorderPoint,
  onCreated,
}: {
  defaultReorderPoint: number | null;
  onCreated: () => void;
}) {
  const create = useMutation(api.stock.create);
  const categories = useQuery(api.categories.list, {});
  const stockCategories = (categories?.categories ?? []).filter((row) => !row.isArchived && row.kind !== "asset");
  const [categoryId, setCategoryId] = useState("");
  const custom = useStockFields(categoryId);
  const [sku, setSku] = useState("");
  const [name, setName] = useState("");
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
        if (reorderInvalid) return;
        const cost = readMoney(unitCost, "Unit cost");
        if (!cost.ok) {
          toast.error(cost.error);
          return;
        }
        const result = custom.read();
        if (!result.ok) {
          toast.error(result.error);
          return;
        }
        setBusy(true);
        void create({
          customFields: result.values,
          sku,
          name,
          ...(unit.trim() ? { unit: unit.trim() } : {}),
          ...(categoryId ? { categoryId: categoryId as never } : {}),
          ...(reorderTrimmed ? { reorderPoint: Number(reorderTrimmed) } : {}),
          ...(cost.value ? { unitCostMinor: cost.value.minor, unitCurrency: cost.value.currency } : {}),
        })
          .then(() => {
            toast.success("Stock item created");
            onCreated();
          })
          .catch((error: unknown) => toast.error(readConvexError(error, "Could not create the item.")))
          .finally(() => setBusy(false));
      }}
    >
      <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
        <Field>
          <FieldLabel htmlFor="sku">SKU</FieldLabel>
          <Input id="sku" value={sku} onChange={(event) => setSku(event.target.value)} placeholder="CBL-USBC-1M" required />
        </Field>
        <Field>
          <FieldLabel htmlFor="stock-name">Name</FieldLabel>
          <Input id="stock-name" value={name} onChange={(event) => setName(event.target.value)} required />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="stock-category">Category</FieldLabel>
        <CategoryPicker
          id="stock-category"
          kind="stock"
          value={categoryId}
          onValueChange={setCategoryId}
          placeholder="None"
          noneLabel="None"
          categories={stockCategories}
        />
      </Field>
      {custom.controls}
      <div className="grid gap-4 sm:grid-cols-[10rem_10rem]">
        <Field>
          <FieldLabel htmlFor="stock-unit">Unit</FieldLabel>
          <Input id="stock-unit" value={unit} onChange={(event) => setUnit(event.target.value)} placeholder="each" />
        </Field>
        <Field>
          <FieldLabel htmlFor="stock-reorder">Reorder at</FieldLabel>
          <Input
            id="stock-reorder"
            inputMode="numeric"
            value={reorderPoint}
            aria-invalid={reorderInvalid || undefined}
            onChange={(event) => setReorderPoint(event.target.value)}
            placeholder={defaultReorderPoint === null ? "Default" : `Default (${defaultReorderPoint})`}
          />
        </Field>
      </div>
      <div className="sm:max-w-[20.75rem]">
        <MoneyFields id="stock-cost" label="Unit cost (optional)" value={unitCost} onChange={setUnitCost} placeholder="12.99" />
      </div>
      <div className="flex justify-end">
        <Button type="submit" disabled={busy || reorderInvalid}>
          Create item
        </Button>
      </div>
    </form>
  );
}
