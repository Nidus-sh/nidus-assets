import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { useMyAccess } from "~/components/access-gate";
import {
  ASSET_ASSIGNMENT_FILTER_LABELS,
  ASSET_ASSIGNMENT_FILTERS,
  ASSET_CONDITION_LABELS,
  ASSET_CONDITIONS,
  ASSET_OWNERSHIP,
  ASSET_OWNERSHIP_LABELS,
  ASSET_STATUS_LABELS,
  ASSET_STATUSES,
  ASSET_WARRANTY_FILTER_LABELS,
  ASSET_WARRANTY_FILTERS,
  BULK_ASSETS_MAX,
  assetLabelPayload,
  readConvexError,
  type AssetAssignmentFilter,
  type AssetCondition,
  type AssetOwnership,
  type AssetSavedViewFilters,
  type AssetStatus,
  type AssetWarrantyFilter,
} from "@itam/shared";
import { createFileRoute, Link, Outlet, useMatch, useNavigate } from "@tanstack/react-router";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import {
  Archive,
  Bookmark,
  Camera,
  ChevronRight,
  ClipboardCheck,
  FileDown,
  FileUp,
  PencilLine,
  Plus,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { InlineLoading, TableSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { ScopeNotice, useScoped } from "~/components/scope-notice";
import { CheckField } from "~/components/check-field";
import {
  FilterSelect,
  Page,
  PageHeader,
  SearchInput,
  SortHeader,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  ariaSortFor,
  clickableRow,
  type SortState,
} from "~/components/page-kit";
import { PrintLabelButton } from "~/components/print-label";
import { AssetStatusBadge, ToneBadge } from "~/components/status-badges";
import { formatDay } from "~/components/projects-kit";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { useDebounced } from "~/lib/use-debounced";

const PAGE_SIZE = 50;

type AssetSortKey = "tag" | "name" | "category" | "status" | "assignee" | "location";

export const Route = createFileRoute("/_app/assets")({
  validateSearch: (search: Record<string, unknown>): { status?: AssetStatus } => {
    const raw = typeof search.status === "string" ? search.status : undefined;
    return raw && (ASSET_STATUSES as readonly string[]).includes(raw) ? { status: raw as AssetStatus } : {};
  },
  component: AssetsPage,
});

function AssetsPage() {
  const detail = useMatch({ from: "/_app/assets/$assetId", shouldThrow: false });
  const creating = useMatch({ from: "/_app/assets/new", shouldThrow: false });
  if (detail || creating) {
    return <Outlet />;
  }
  return <AssetsList />;
}

const BULK_EDITABLE_STATUSES: readonly AssetStatus[] = ["in_stock", "in_repair", "retired", "lost", "pending"];

function AssetsList() {
  const navigate = useNavigate();
  const { status: searchStatus } = Route.useSearch();
  const access = useMyAccess();
  // Bulk import and export cover every location, so a location-scoped person cannot use them (#66).
  const scoped = useScoped();
  const counts = useQuery(api.assets.statusCounts, {});
  const photoStatus = useQuery(api.assetPhotoImport.status, {});
  const savedViews = useQuery(api.savedViews.list, {});
  const categories = useQuery(api.categories.list, {});
  const locations = useQuery(api.locations.list, {});
  const vendorOptions = useQuery(api.vendors.options, {});

  const saveView = useMutation(api.savedViews.save);
  const removeView = useMutation(api.savedViews.remove);
  const bulkUpdate = useMutation(api.assets.bulkUpdate);
  const bulkArchive = useMutation(api.assets.bulkArchive);
  const createAudit = useMutation(api.auditCampaigns.create);

  const [term, setTerm] = useState("");
  const status: AssetStatus | "all" = searchStatus ?? "all";
  const [ownership, setOwnership] = useState<AssetOwnership | "all">("all");
  const [condition, setCondition] = useState<AssetCondition | "all">("all");
  const [categoryId, setCategoryId] = useState<string>("all");
  const [locationId, setLocationId] = useState<string>("all");
  const [vendorId, setVendorId] = useState<string>("all");
  const [warranty, setWarranty] = useState<AssetWarrantyFilter | "all">("all");
  const [assignment, setAssignment] = useState<AssetAssignmentFilter | "all">("all");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [sort, setSort] = useState<SortState<AssetSortKey>>({ key: "tag", direction: "asc" });

  // Selection & dialogs
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [viewName, setViewName] = useState("");
  const [viewShared, setViewShared] = useState(false);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [bulkStatus, setBulkStatus] = useState<string>("__keep__");
  const [bulkCondition, setBulkCondition] = useState<string>("__keep__");
  const [bulkLocationId, setBulkLocationId] = useState<string>("__keep__");
  const [bulkCategoryId, setBulkCategoryId] = useState<string>("__keep__");
  const [bulkVendorId, setBulkVendorId] = useState<string>("__keep__");
  const [bulkCostCenter, setBulkCostCenter] = useState<string>("");
  const [bulkClearCostCenter, setBulkClearCostCenter] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);

  const setStatus = (next: AssetStatus | "all") => {
    setActiveViewId(null);
    void navigate({
      to: "/assets",
      search: next === "all" ? {} : { status: next },
      replace: true,
    });
  };

  const query = useDebounced(term.trim());
  const {
    results,
    status: pageStatus,
    loadMore,
  } = usePaginatedQuery(
    api.assets.listPage,
    {
      query,
      includeArchived,
      ...(status === "all" ? {} : { status }),
      ...(ownership === "all" ? {} : { ownership }),
      ...(condition === "all" ? {} : { condition }),
      ...(categoryId === "all" ? {} : { categoryId: categoryId as Id<"categories"> }),
      ...(locationId === "all" ? {} : { locationId: locationId as Id<"locations"> }),
      ...(vendorId === "all" ? {} : { vendorId: vendorId as Id<"vendors"> }),
      ...(warranty === "all" ? {} : { warranty }),
      ...(assignment === "all" ? {} : { assignment }),
    },
    { initialNumItems: PAGE_SIZE },
  );

  const canWrite = access?.permissions.includes("assets.write") ?? false;
  const canArchive = access?.permissions.includes("assets.archive") ?? false;
  const total = counts ? Object.values(counts.counts).reduce((sum, value) => sum + (value ?? 0), 0) : null;
  const pick = (next: AssetStatus | "all") => setStatus(status === next && next !== "all" ? "all" : next);

  const activeFacetCount = [
    ownership !== "all",
    condition !== "all",
    categoryId !== "all",
    locationId !== "all",
    vendorId !== "all",
    warranty !== "all",
    assignment !== "all",
    includeArchived,
  ].filter(Boolean).length;

  const hasAnyFilter = Boolean(term.trim()) || status !== "all" || activeFacetCount > 0;

  function resetFilters() {
    setTerm("");
    setOwnership("all");
    setCondition("all");
    setCategoryId("all");
    setLocationId("all");
    setVendorId("all");
    setWarranty("all");
    setAssignment("all");
    setIncludeArchived(false);
    setActiveViewId(null);
    void navigate({ to: "/assets", search: {}, replace: true });
  }

  function applySavedView(view: NonNullable<typeof savedViews>["views"][number]) {
    const f = view.filters;
    setTerm(f.query ?? "");
    setOwnership(f.ownership ?? "all");
    setCondition(f.condition ?? "all");
    setCategoryId(f.categoryId ?? "all");
    setLocationId(f.locationId ?? "all");
    setVendorId(f.vendorId ?? "all");
    setWarranty(f.warranty ?? "all");
    setAssignment(f.assignment ?? "all");
    setIncludeArchived(Boolean(f.includeArchived));
    setActiveViewId(view.id);
    if (f.condition || f.categoryId || f.locationId || f.vendorId || f.warranty || f.assignment) {
      setMoreFiltersOpen(true);
    }
    void navigate({ to: "/assets", search: f.status ? { status: f.status } : {}, replace: true });
  }

  function currentFiltersObject(): AssetSavedViewFilters {
    return {
      ...(term.trim() ? { query: term.trim() } : {}),
      ...(status !== "all" ? { status } : {}),
      ...(ownership !== "all" ? { ownership } : {}),
      ...(condition !== "all" ? { condition } : {}),
      ...(categoryId !== "all" ? { categoryId } : {}),
      ...(locationId !== "all" ? { locationId } : {}),
      ...(vendorId !== "all" ? { vendorId } : {}),
      ...(warranty !== "all" ? { warranty } : {}),
      ...(assignment !== "all" ? { assignment } : {}),
      ...(includeArchived ? { includeArchived: true } : {}),
    };
  }

  const sortedResults = useMemo(() => {
    const factor = sort.direction === "asc" ? 1 : -1;
    const compare = (left: string | null | undefined, right: string | null | undefined) => {
      const a = (left ?? "").trim();
      const b = (right ?? "").trim();
      if (!a && !b) return 0;
      if (!a) return 1;
      if (!b) return -1;
      return a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }) * factor;
    };
    return [...results].sort((left, right) => {
      let diff = 0;
      switch (sort.key) {
        case "tag":
          diff = compare(left.assetTag, right.assetTag);
          break;
        case "name":
          diff = compare(left.name, right.name);
          break;
        case "category":
          diff = compare(left.categoryName, right.categoryName);
          break;
        case "status":
          diff = compare(
            left.isArchived ? "Archived" : ASSET_STATUS_LABELS[left.status],
            right.isArchived ? "Archived" : ASSET_STATUS_LABELS[right.status],
          );
          break;
        case "assignee":
          diff = compare(
            left.assigneeName ?? left.scheduledCheckout?.assigneeName,
            right.assigneeName ?? right.scheduledCheckout?.assigneeName,
          );
          break;
        case "location":
          diff = compare(left.locationName, right.locationName);
          break;
      }
      if (diff !== 0) return diff;
      return left.assetTag.localeCompare(right.assetTag, undefined, { sensitivity: "base", numeric: true });
    });
  }, [results, sort]);

  const selectedAssets = useMemo(() => {
    const set = new Set(selectedIds);
    return sortedResults.filter((a) => set.has(a.id));
  }, [sortedResults, selectedIds]);

  const selectedLabels = useMemo(
    () =>
      selectedAssets.map((a) => ({
        payload: assetLabelPayload(a.assetTag),
        code: a.assetTag,
        name: a.name,
        model: [a.make, a.model].filter(Boolean).join(" ") || undefined,
        serial: a.primarySerial ?? undefined,
      })),
    [selectedAssets],
  );

  const selectedAssignedIds = useMemo(
    () => selectedAssets.filter((a) => a.assigneeId || a.assigneePersonId).map((a) => a.id),
    [selectedAssets],
  );

  const allLoadedSelected =
    sortedResults.length > 0 && sortedResults.slice(0, BULK_ASSETS_MAX).every((a) => selectedIds.includes(a.id));

  function toggleOne(id: string) {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= BULK_ASSETS_MAX) {
        toast.warning(`Select up to ${BULK_ASSETS_MAX} assets at a time.`);
        return prev;
      }
      return [...prev, id];
    });
  }

  function toggleAllLoaded() {
    if (allLoadedSelected) {
      setSelectedIds([]);
      return;
    }
    setSelectedIds(sortedResults.slice(0, BULK_ASSETS_MAX).map((a) => a.id));
  }

  async function onBulkEditSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (selectedAssets.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await bulkUpdate({
        assetIds: selectedAssets.map((a) => a.id as Id<"assets">),
        ...(bulkStatus !== "__keep__" ? { status: bulkStatus as AssetStatus } : {}),
        ...(bulkCondition !== "__keep__" ? { condition: bulkCondition as AssetCondition } : {}),
        ...(bulkLocationId !== "__keep__" ? { locationId: bulkLocationId as Id<"locations"> } : {}),
        ...(bulkCategoryId !== "__keep__" ? { categoryId: bulkCategoryId as Id<"categories"> } : {}),
        ...(bulkVendorId === "__clear__"
          ? { vendorId: null, vendor: "" }
          : bulkVendorId !== "__keep__"
            ? { vendorId: bulkVendorId as Id<"vendors"> }
            : {}),
        ...(bulkClearCostCenter
          ? { costCenter: null }
          : bulkCostCenter.trim()
            ? { costCenter: bulkCostCenter.trim() }
            : {}),
      });
      toast.success(
        res.skipped.length > 0
          ? `Updated ${res.updated} assets (${res.skipped.length} skipped).`
          : `Updated ${res.updated} ${res.updated === 1 ? "asset" : "assets"}.`,
      );
      setBulkEditOpen(false);
      setSelectedIds([]);
      setBulkStatus("__keep__");
      setBulkCondition("__keep__");
      setBulkLocationId("__keep__");
      setBulkCategoryId("__keep__");
      setBulkVendorId("__keep__");
      setBulkCostCenter("");
      setBulkClearCostCenter(false);
    } catch (error) {
      toast.error(readConvexError(error, "Could not update selected assets."));
    } finally {
      setBulkBusy(false);
    }
  }

  const assetCategories = (categories?.categories ?? []).filter((c) => c.kind !== "stock");

  return (
    <Page>
      <PageHeader
        title="Assets"
        description="Tagged equipment the company owns or leases, where it is, and who has it."
        actions={
          <>
            {scoped ? null : (
              <Button asChild variant="outline">
                <Link to="/exports" search={{ kind: "assets" }}>
                  <FileDown />
                  Export CSV
                </Link>
              </Button>
            )}
            {canWrite ? (
              <>
                {scoped ? null : (
                  <Button asChild variant="outline">
                    <Link to="/import" search={{ kind: "assets" }}>
                      <FileUp />
                      Import CSV
                    </Link>
                  </Button>
                )}
                {photoStatus?.enabled ? (
                  <Button asChild variant="outline">
                    <Link to="/assets/new" search={{ photo: true }}>
                      <Camera />
                      From photo
                    </Link>
                  </Button>
                ) : null}
                <Button asChild>
                  <Link to="/assets/new">
                    <Plus />
                    New asset
                  </Link>
                </Button>
              </>
            ) : null}
          </>
        }
      />
      <ScopeNotice />

      <StatGrid>
        <StatTile label="Active assets" value={total} onClick={() => pick("all")} active={status === "all"} />
        <StatTile
          label="Assigned"
          value={counts?.counts.assigned ?? null}
          onClick={() => pick("assigned")}
          active={status === "assigned"}
        />
        <StatTile
          label="In stock"
          value={counts?.counts.in_stock ?? null}
          onClick={() => pick("in_stock")}
          active={status === "in_stock"}
        />
        <StatTile
          label="In repair"
          value={counts?.counts.in_repair ?? null}
          tone={(counts?.counts.in_repair ?? 0) > 0 ? "warn" : undefined}
          onClick={() => pick("in_repair")}
          active={status === "in_repair"}
        />
      </StatGrid>

      {savedViews && savedViews.views.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
            <Bookmark className="size-3.5" />
            Views:
          </span>
          {savedViews.views.map((view) => (
            <div key={view.id} className="inline-flex items-center rounded-md border bg-card">
              <button
                type="button"
                onClick={() => applySavedView(view)}
                className={`px-2.5 py-1 text-xs font-medium transition-colors ${
                  activeViewId === view.id ? "bg-primary text-primary-foreground rounded-l-md" : "hover:bg-accent"
                }`}
              >
                {view.name}
                {view.shared ? " · Team" : ""}
              </button>
              {view.canDelete ? (
                <button
                  type="button"
                  aria-label={`Delete view ${view.name}`}
                  onClick={() =>
                    void removeView({ viewId: view.id })
                      .then(() => {
                        if (activeViewId === view.id) setActiveViewId(null);
                        toast.success("Saved view deleted.");
                      })
                      .catch((e: unknown) => toast.error(readConvexError(e, "Could not delete view.")))
                  }
                  className="px-1.5 py-1 text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="size-3" />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput
            value={term}
            onChange={(v) => {
              setActiveViewId(null);
              setTerm(v);
            }}
            placeholder="Search tag, serial, make, vendor, cost…"
          />
          <FilterSelect
            ariaLabel="Status"
            value={status}
            onValueChange={(value) => setStatus(value as AssetStatus | "all")}
            options={[
              { value: "all", label: "Any status" },
              ...ASSET_STATUSES.map((value) => ({ value, label: ASSET_STATUS_LABELS[value] })),
            ]}
          />
          <FilterSelect
            ariaLabel="Ownership"
            value={ownership}
            onValueChange={(value) => {
              setActiveViewId(null);
              setOwnership(value as AssetOwnership | "all");
            }}
            options={[
              { value: "all", label: "Any ownership" },
              ...ASSET_OWNERSHIP.map((value) => ({ value, label: ASSET_OWNERSHIP_LABELS[value] })),
            ]}
          />
          <Button
            type="button"
            variant={moreFiltersOpen || activeFacetCount > 0 ? "secondary" : "outline"}
            size="sm"
            onClick={() => setMoreFiltersOpen((v) => !v)}
          >
            <SlidersHorizontal />
            Filters{activeFacetCount > 0 ? ` (${activeFacetCount})` : ""}
          </Button>
          {hasAnyFilter ? (
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => setSaveViewOpen(true)}>
                <Bookmark />
                Save view
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={resetFilters}>
                <X />
                Clear
              </Button>
            </>
          ) : null}
        </Toolbar>

        {moreFiltersOpen ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/20 p-3">
            <FilterSelect
              ariaLabel="Category"
              value={categoryId}
              onValueChange={(v) => {
                setActiveViewId(null);
                setCategoryId(v);
              }}
              options={[
                { value: "all", label: "Any category" },
                ...assetCategories.map((c) => ({ value: c.id, label: c.name })),
              ]}
            />
            <FilterSelect
              ariaLabel="Location"
              value={locationId}
              onValueChange={(v) => {
                setActiveViewId(null);
                setLocationId(v);
              }}
              options={[
                { value: "all", label: "Any location" },
                ...(locations?.locations ?? []).map((l) => ({ value: l.id, label: l.path })),
              ]}
            />
            <FilterSelect
              ariaLabel="Vendor"
              value={vendorId}
              onValueChange={(v) => {
                setActiveViewId(null);
                setVendorId(v);
              }}
              options={[
                { value: "all", label: "Any vendor" },
                ...(vendorOptions ?? []).map((v) => ({ value: v.id, label: v.name })),
              ]}
            />
            <FilterSelect
              ariaLabel="Condition"
              value={condition}
              onValueChange={(v) => {
                setActiveViewId(null);
                setCondition(v as AssetCondition | "all");
              }}
              options={[
                { value: "all", label: "Any condition" },
                ...ASSET_CONDITIONS.map((c) => ({ value: c, label: ASSET_CONDITION_LABELS[c] })),
              ]}
            />
            <FilterSelect
              ariaLabel="Warranty"
              value={warranty}
              onValueChange={(v) => {
                setActiveViewId(null);
                setWarranty(v as AssetWarrantyFilter | "all");
              }}
              options={[
                { value: "all", label: "Any warranty" },
                ...ASSET_WARRANTY_FILTERS.map((w) => ({ value: w, label: ASSET_WARRANTY_FILTER_LABELS[w] })),
              ]}
            />
            <FilterSelect
              ariaLabel="Assignment"
              value={assignment}
              onValueChange={(v) => {
                setActiveViewId(null);
                setAssignment(v as AssetAssignmentFilter | "all");
              }}
              options={[
                { value: "all", label: "Assigned or free" },
                ...ASSET_ASSIGNMENT_FILTERS.map((a) => ({ value: a, label: ASSET_ASSIGNMENT_FILTER_LABELS[a] })),
              ]}
            />
            <CheckField
              id="assets-archived"
              label="Include archived"
              checked={includeArchived}
              onCheckedChange={(v) => {
                setActiveViewId(null);
                setIncludeArchived(v);
              }}
            />
          </div>
        ) : null}

        {selectedAssets.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3.5 py-2.5">
            <span className="text-sm font-medium">
              {selectedAssets.length} {selectedAssets.length === 1 ? "asset" : "assets"} selected
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <PrintLabelButton labels={selectedLabels} label={`Print labels (${selectedLabels.length})`} />
              {canWrite ? (
                <Button type="button" variant="outline" size="sm" onClick={() => setBulkEditOpen(true)}>
                  <PencilLine />
                  Bulk edit
                </Button>
              ) : null}
              {canWrite && !scoped && selectedAssignedIds.length > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={bulkBusy}
                  onClick={async () => {
                    setBulkBusy(true);
                    try {
                      const dueDay = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
                      const res = await createAudit({
                        name: `Spot check (${selectedAssignedIds.length} assets)`,
                        dueDay,
                        assetIds: selectedAssignedIds as Id<"assets">[],
                        sendEmails: true,
                      });
                      toast.success(`Launched self-audit for ${res.totalItems} assigned assets.`);
                      setSelectedIds([]);
                      void navigate({ to: "/audits/$campaignId", params: { campaignId: res.campaignId } });
                    } catch (e) {
                      toast.error(readConvexError(e, "Could not start self-audit."));
                    } finally {
                      setBulkBusy(false);
                    }
                  }}
                >
                  <ClipboardCheck />
                  Self-audit ({selectedAssignedIds.length})
                </Button>
              ) : null}
              {canArchive ? (
                <ConfirmDialog
                  destructive
                  title={`Archive ${selectedAssets.length} selected assets?`}
                  description="Unheld assets without scheduled checkouts will be archived. Assigned or held assets are skipped safely."
                  confirmLabel="Archive eligible"
                  trigger={
                    <Button type="button" variant="outline" size="sm" className="text-destructive">
                      <Archive />
                      Archive
                    </Button>
                  }
                  onConfirm={async () => {
                    try {
                      const res = await bulkArchive({
                        assetIds: selectedAssets.map((a) => a.id as Id<"assets">),
                      });
                      toast.success(
                        res.skipped.length > 0
                          ? `Archived ${res.archived} assets (${res.skipped.length} skipped).`
                          : `Archived ${res.archived} assets.`,
                      );
                      setSelectedIds([]);
                    } catch (e) {
                      toast.error(readConvexError(e, "Could not archive selected assets."));
                      return false;
                    }
                  }}
                />
              ) : null}
              <Button type="button" variant="ghost" size="sm" onClick={() => setSelectedIds([])}>
                Clear
              </Button>
            </div>
          </div>
        ) : null}

        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    aria-label="Select all loaded assets"
                    checked={allLoadedSelected}
                    onCheckedChange={toggleAllLoaded}
                  />
                </TableHead>
                <TableHead aria-sort={ariaSortFor(sort, "tag")}>
                  <SortHeader column="tag" sort={sort} onSort={setSort}>
                    Tag
                  </SortHeader>
                </TableHead>
                <TableHead aria-sort={ariaSortFor(sort, "name")}>
                  <SortHeader column="name" sort={sort} onSort={setSort}>
                    Name
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden lg:table-cell">Model</TableHead>
                <TableHead className="hidden md:table-cell" aria-sort={ariaSortFor(sort, "category")}>
                  <SortHeader column="category" sort={sort} onSort={setSort}>
                    Category
                  </SortHeader>
                </TableHead>
                <TableHead aria-sort={ariaSortFor(sort, "status")}>
                  <SortHeader column="status" sort={sort} onSort={setSort}>
                    Status
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden sm:table-cell" aria-sort={ariaSortFor(sort, "assignee")}>
                  <SortHeader column="assignee" sort={sort} onSort={setSort}>
                    With
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden xl:table-cell" aria-sort={ariaSortFor(sort, "location")}>
                  <SortHeader column="location" sort={sort} onSort={setSort}>
                    Location
                  </SortHeader>
                </TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageStatus === "LoadingFirstPage" ? (
                <TableSkeleton colSpan={9} label="Loading assets…" />
              ) : sortedResults.length === 0 ? (
                <TableMessage colSpan={9}>
                  {hasAnyFilter
                    ? "No asset matches these filters."
                    : "No assets yet. Use New asset to add a tagged asset."}
                </TableMessage>
              ) : (
                sortedResults.map((asset) => {
                  const checked = selectedIds.includes(asset.id);
                  return (
                    <TableRow
                      key={asset.id}
                      {...clickableRow(() => void navigate({ to: "/assets/$assetId", params: { assetId: asset.id } }))}
                    >
                      <TableCell
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                      >
                        <Checkbox
                          aria-label={`Select ${asset.assetTag}`}
                          checked={checked}
                          onCheckedChange={() => toggleOne(asset.id)}
                        />
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        <Link
                          to="/assets/$assetId"
                          params={{ assetId: asset.id }}
                          className="font-mono text-xs font-medium text-foreground underline-offset-4 hover:underline"
                        >
                          {asset.assetTag}
                        </Link>
                      </TableCell>
                      <TableCell className="max-w-[14rem] truncate font-medium">{asset.name}</TableCell>
                      <TableCell className="hidden max-w-[14rem] truncate text-muted-foreground lg:table-cell">
                        {[asset.make, asset.model].filter(Boolean).join(" ") || "—"}
                      </TableCell>
                      <TableCell className="hidden text-muted-foreground md:table-cell">
                        {asset.categoryName}
                        {asset.ownership === "owned" ? null : (
                          <ToneBadge className="ml-2">{asset.ownershipLabel}</ToneBadge>
                        )}
                      </TableCell>
                      <TableCell>
                        <span className="flex flex-wrap items-center gap-1.5">
                          <AssetStatusBadge status={asset.status} archived={asset.isArchived} />
                          {asset.scheduledCheckout ? <ToneBadge tone="warn">Held</ToneBadge> : null}
                        </span>
                      </TableCell>
                      <TableCell className="hidden max-w-[12rem] truncate sm:table-cell">
                        {asset.assigneeName ? (
                          asset.assigneeName
                        ) : asset.scheduledCheckout ? (
                          <span
                            className="text-muted-foreground"
                            title={`Scheduled for ${formatDay(asset.scheduledCheckout.startDay)}`}
                          >
                            Held for {asset.scheduledCheckout.assigneeName}
                          </span>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="hidden text-muted-foreground xl:table-cell">
                        {asset.locationName ?? "—"}
                      </TableCell>
                      <TableCell>
                        <ChevronRight className="size-4 text-muted-foreground" />
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </TableFrame>
        {pageStatus === "CanLoadMore" ? (
          <div className="flex flex-col items-center gap-1">
            <Button variant="outline" onClick={() => loadMore(PAGE_SIZE)}>
              Load more
            </Button>
            <p className="text-xs text-muted-foreground">Showing {results.length}. Search or filter to jump ahead.</p>
          </div>
        ) : pageStatus === "LoadingMore" ? (
          <InlineLoading>Loading more…</InlineLoading>
        ) : null}
      </div>

      {/* Save view dialog */}
      <Dialog open={saveViewOpen} onOpenChange={setSaveViewOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Save asset view</DialogTitle>
            <DialogDescription>Save your current filters so you can jump back to this slice in one click.</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const res = await saveView({
                  name: viewName,
                  shared: viewShared,
                  filtersJson: JSON.stringify(currentFiltersObject()),
                });
                setActiveViewId(res.viewId);
                setViewName("");
                setViewShared(false);
                setSaveViewOpen(false);
                toast.success("View saved.");
              } catch (err) {
                toast.error(readConvexError(err, "Could not save view."));
              }
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="sv-name">View name</FieldLabel>
                <Input
                  id="sv-name"
                  required
                  placeholder="Expiring laptops"
                  value={viewName}
                  onChange={(e) => setViewName(e.target.value)}
                />
              </Field>
              {savedViews?.canShare ? (
                <CheckField
                  id="sv-shared"
                  label="Share with everyone in this company"
                  checked={viewShared}
                  onCheckedChange={setViewShared}
                />
              ) : null}
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setSaveViewOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!viewName.trim()}>
                Save view
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Bulk edit dialog */}
      <Dialog open={bulkEditOpen} onOpenChange={setBulkEditOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Bulk edit {selectedAssets.length} assets</DialogTitle>
            <DialogDescription>
              Only fields you change are updated. Assigned assets skip status changes so custody stays accurate.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void onBulkEditSubmit(e)} className="flex flex-col gap-4">
            <FieldGroup>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="be-status">Status</FieldLabel>
                  <OptionSelect
                    id="be-status"
                    value={bulkStatus}
                    onValueChange={setBulkStatus}
                    options={[
                      { value: "__keep__", label: "Keep unchanged" },
                      ...BULK_EDITABLE_STATUSES.map((s) => ({ value: s, label: ASSET_STATUS_LABELS[s] })),
                    ]}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="be-cond">Condition</FieldLabel>
                  <OptionSelect
                    id="be-cond"
                    value={bulkCondition}
                    onValueChange={setBulkCondition}
                    options={[
                      { value: "__keep__", label: "Keep unchanged" },
                      ...ASSET_CONDITIONS.map((c) => ({ value: c, label: ASSET_CONDITION_LABELS[c] })),
                    ]}
                  />
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="be-loc">Move to location</FieldLabel>
                  <OptionSelect
                    id="be-loc"
                    value={bulkLocationId}
                    onValueChange={setBulkLocationId}
                    options={[
                      { value: "__keep__", label: "Keep unchanged" },
                      ...(locations?.locations ?? []).map((l) => ({ value: l.id, label: l.path })),
                    ]}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="be-cat">Category</FieldLabel>
                  <OptionSelect
                    id="be-cat"
                    value={bulkCategoryId}
                    onValueChange={setBulkCategoryId}
                    options={[
                      { value: "__keep__", label: "Keep unchanged" },
                      ...assetCategories.map((c) => ({ value: c.id, label: c.name })),
                    ]}
                  />
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="be-vendor">Vendor</FieldLabel>
                  <OptionSelect
                    id="be-vendor"
                    value={bulkVendorId}
                    onValueChange={setBulkVendorId}
                    options={[
                      { value: "__keep__", label: "Keep unchanged" },
                      { value: "__clear__", label: "Clear vendor" },
                      ...(vendorOptions ?? []).map((v) => ({ value: v.id, label: v.name })),
                    ]}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="be-cc">Cost center</FieldLabel>
                  <Input
                    id="be-cc"
                    placeholder="Leave blank to keep"
                    disabled={bulkClearCostCenter}
                    value={bulkCostCenter}
                    onChange={(e) => setBulkCostCenter(e.target.value)}
                  />
                </Field>
              </div>
              <CheckField
                id="be-cc-clear"
                label="Clear cost center on selected assets"
                checked={bulkClearCostCenter}
                onCheckedChange={setBulkClearCostCenter}
              />
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setBulkEditOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={bulkBusy}>
                {bulkBusy ? "Updating…" : `Update ${selectedAssets.length} assets`}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
