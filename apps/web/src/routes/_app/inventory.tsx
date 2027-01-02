import { Kits } from "~/components/kits";
import { useFeature } from "~/lib/features";
import { FieldReports } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import { stockLevel } from "@itam/shared";
import { createFileRoute, Link, Outlet, redirect, useMatch, useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { ArrowLeftRight, ChevronRight, FileDown, FileUp, PackagePlus } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { BlockSkeleton, TableSkeleton } from "~/components/loading";
import { ScopeNotice, useScoped } from "~/components/scope-notice";
import { DiscrepancyReview } from "~/components/discrepancy-review";
import { OfflineCountPanel } from "~/components/offline-count-panel";
import {
  FilterSelect,
  Page,
  PageHeader,
  SearchInput,
  Section,
  SortHeader,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  ariaSortFor,
  clickableRow,
  formatWhen,
  type SortState,
} from "~/components/page-kit";
import { CreateStockItemDialog } from "~/components/stock-create-form";
import { LevelBadge } from "~/components/stock-level";
import { StockTransferForm } from "~/components/stock-transfer-form";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { useDebounced } from "~/lib/use-debounced";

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
type StockSortKey = "sku" | "name" | "category" | "locations" | "reorder" | "onHand";
type StockRow = {
  id: string;
  sku: string;
  name: string;
  unit: string;
  description: string | null;
  categoryName: string | null;
  conditionLabel: string | null;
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
  const [creating, setCreating] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const items = useQuery(api.stock.list, {});
  const locations = useQuery(api.locations.list, transferring ? {} : "skip");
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
    <Page>
      <PageHeader
        title="Inventory"
        description="Consumables and spares, counted by location."
        actions={
          <>
            {scoped ? null : (
              <>
                <Button asChild variant="outline">
                  <Link to="/inventory/forecast">Demand forecast</Link>
                </Button>
                <Button asChild variant="outline">
                  <Link to="/exports" search={{ kind: "stock" }}>
                    <FileDown />
                    Export CSV
                  </Link>
                </Button>
              </>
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
                  disabled={!items}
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
          </>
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
        <TabsList>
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

        <TabsContent value="stock" className="flex flex-col gap-6">
          <StockTable
            rows={rows}
            loading={items === undefined}
            capped={items?.capped ?? false}
            filter={filter}
            onFilterChange={setFilter}
            onOpen={openItem}
          />
          <FieldReports kind="stockItems" />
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

      <CreateStockItemDialog
        open={creating}
        onOpenChange={setCreating}
        defaultReorderPoint={items?.defaultReorderPoint ?? null}
        suppressToast
        onCreated={({ stockItemId, sku }) => {
          setCreating(false);
          toast.success(`${sku} created`, {
            action: {
              label: "Open",
              onClick: () => openItem(stockItemId),
            },
          });
        }}
      />

      <Dialog open={transferring} onOpenChange={setTransferring}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Transfer stock</DialogTitle>
            <DialogDescription>
              The confirmed quantity is what moves. A difference from the expected quantity goes to Review.
            </DialogDescription>
          </DialogHeader>
          {items && locations ? (
            <StockTransferForm embedded items={items.items} locations={locations.locations} />
          ) : (
            <BlockSkeleton bordered={false} lines={4} label="Loading locations…" />
          )}
        </DialogContent>
      </Dialog>
    </Page>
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
  const debouncedQuery = useDebounced(query, 200).trim();
  const serverSearch = useQuery(
    api.stock.search,
    capped && debouncedQuery.length > 0 ? { query: debouncedQuery } : "skip",
  );
  const [category, setCategory] = useState("all");
  const [sort, setSort] = useState<SortState<StockSortKey>>({ key: "sku", direction: "asc" });
  const sourceRows = useMemo(() => {
    if (!capped || !debouncedQuery || !serverSearch) return rows;
    const byId = new Map<string, StockRow>();
    for (const row of rows) byId.set(row.id, row);
    for (const row of serverSearch.items) byId.set(row.id, row);
    return [...byId.values()];
  }, [capped, debouncedQuery, rows, serverSearch]);
  const categories = useMemo(
    () => [...new Set(sourceRows.map((row) => row.categoryName).filter((name): name is string => Boolean(name)))].sort(),
    [sourceRows],
  );
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    const factor = sort.direction === "asc" ? 1 : -1;
    const compareText = (left: string | null | undefined, right: string | null | undefined) => {
      const a = (left ?? "").trim();
      const b = (right ?? "").trim();
      if (!a && !b) return 0;
      if (!a) return 1;
      if (!b) return -1;
      return a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }) * factor;
    };
    return sourceRows
      .filter((row) => (filter === "all" ? true : stockLevel(row.onHand, row.effectiveReorderPoint) === filter))
      .filter((row) => (category === "all" ? true : row.categoryName === category))
      .filter(
        (row) =>
          !term ||
          row.sku.toLowerCase().includes(term) ||
          row.name.toLowerCase().includes(term) ||
          (row.categoryName ?? "").toLowerCase().includes(term) ||
          (row.description ?? "").toLowerCase().includes(term) ||
          (row.conditionLabel ?? "").toLowerCase().includes(term),
      )
      .sort((left, right) => {
        let diff = 0;
        switch (sort.key) {
          case "sku":
            diff = compareText(left.sku, right.sku);
            break;
          case "name":
            diff = compareText(left.name, right.name);
            break;
          case "category":
            diff = compareText(left.categoryName, right.categoryName);
            break;
          case "locations":
            diff = (left.locationCount - right.locationCount) * factor;
            break;
          case "reorder":
            diff = (left.effectiveReorderPoint - right.effectiveReorderPoint) * factor;
            break;
          case "onHand":
            diff = (left.onHand - right.onHand) * factor;
            break;
        }
        if (diff !== 0) return diff;
        return left.sku.localeCompare(right.sku, undefined, { sensitivity: "base", numeric: true });
      });
  }, [sourceRows, filter, category, query, sort]);

  return (
    <div className="flex flex-col gap-3">
      <Toolbar>
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder="Search SKU, name, category, or description"
          label="Search stock"
        />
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
      </Toolbar>
      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead aria-sort={ariaSortFor(sort, "sku")}>
                <SortHeader column="sku" sort={sort} onSort={setSort}>
                  SKU
                </SortHeader>
              </TableHead>
              <TableHead aria-sort={ariaSortFor(sort, "name")}>
                <SortHeader column="name" sort={sort} onSort={setSort}>
                  Item
                </SortHeader>
              </TableHead>
              <TableHead className="hidden md:table-cell" aria-sort={ariaSortFor(sort, "category")}>
                <SortHeader column="category" sort={sort} onSort={setSort}>
                  Category
                </SortHeader>
              </TableHead>
              <TableHead className="hidden sm:table-cell text-right" aria-sort={ariaSortFor(sort, "locations")}>
                <SortHeader column="locations" sort={sort} onSort={setSort} align="right" defaultDirection="desc">
                  Locations
                </SortHeader>
              </TableHead>
              <TableHead className="hidden lg:table-cell text-right" aria-sort={ariaSortFor(sort, "reorder")}>
                <SortHeader column="reorder" sort={sort} onSort={setSort} align="right" defaultDirection="desc">
                  Reorder at
                </SortHeader>
              </TableHead>
              <TableHead className="text-right" aria-sort={ariaSortFor(sort, "onHand")}>
                <SortHeader column="onHand" sort={sort} onSort={setSort} align="right" defaultDirection="desc">
                  On hand
                </SortHeader>
              </TableHead>
              <TableHead className="w-8" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableSkeleton colSpan={7} label="Loading stock…" />
            ) : visible.length === 0 ? (
              <TableMessage colSpan={7}>
                {rows.length === 0 ? "No stock items yet." : "Nothing matches these filters."}
              </TableMessage>
            ) : (
              visible.map((row) => (
                <TableRow key={row.id} {...clickableRow(() => onOpen(row.id))}>
                  <TableCell className="font-mono text-xs">
                    <Link
                      to="/inventory/$itemId"
                      params={{ itemId: row.id }}
                      className="font-mono text-xs font-medium text-foreground underline-offset-4 hover:underline"
                    >
                      {row.sku}
                    </Link>
                  </TableCell>
                  <TableCell className="max-w-[16rem] truncate font-medium">
                    <Link
                      to="/inventory/$itemId"
                      params={{ itemId: row.id }}
                      className="underline-offset-4 hover:underline"
                    >
                      {row.name}
                    </Link>
                  </TableCell>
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
      </TableFrame>
      {capped ? (
        <p className="text-sm text-muted-foreground">
          Showing the first 500 items. Search to find items beyond the first 500.
        </p>
      ) : null}
    </div>
  );
}

function CountSessions() {
  const sessions = useQuery(api.counts.list, {});
  return (
    <Section
      title="Synced counts"
      description="Counts record variances. On-hand changes only when an adjustment is approved in Review."
    >
      <TableFrame>
        {sessions === undefined ? (
          <div className="p-4">
            <BlockSkeleton bordered={false} lines={2} label="Loading counts…" />
          </div>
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
              {sessions.sessions.length === 0 ? (
                <TableMessage colSpan={4}>No synced counts yet.</TableMessage>
              ) : (
                sessions.sessions.map((session) => (
                  <TableRow key={session.id}>
                    <TableCell className="font-mono text-xs">{session.clientSessionKey}</TableCell>
                    <TableCell className="capitalize">{session.status}</TableCell>
                    <TableCell>{session.startedByName}</TableCell>
                    <TableCell className="text-right text-muted-foreground">
                      {formatWhen(session.syncedAt ?? session.openedAt)}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        )}
      </TableFrame>
    </Section>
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
    <TableFrame>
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
            <TableMessage colSpan={5}>No transfers or adjustments yet.</TableMessage>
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
    </TableFrame>
  );
}
