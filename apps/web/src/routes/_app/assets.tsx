import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import {
  ASSET_OWNERSHIP,
  ASSET_OWNERSHIP_LABELS,
  ASSET_STATUS_LABELS,
  ASSET_STATUSES,
  type AssetOwnership,
  type AssetStatus,
} from "@itam/shared";
import { createFileRoute, Link, Outlet, useMatch, useNavigate } from "@tanstack/react-router";
import { usePaginatedQuery, useQuery } from "convex/react";
import { Camera, ChevronRight, FileDown, FileUp, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { InlineLoading, TableSkeleton } from "~/components/loading";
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
import { AssetStatusBadge, ToneBadge } from "~/components/status-badges";
import { formatDay } from "~/components/projects-kit";
import { Button } from "~/components/ui/button";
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

function AssetsList() {
  const navigate = useNavigate();
  const { status: searchStatus } = Route.useSearch();
  const access = useMyAccess();
  // Bulk import and export cover every location, so a location-scoped person cannot use them (#66).
  const scoped = useScoped();
  const counts = useQuery(api.assets.statusCounts, {});
  const photoStatus = useQuery(api.assetPhotoImport.status, {});
  const [term, setTerm] = useState("");
  const status: AssetStatus | "all" = searchStatus ?? "all";
  const [ownership, setOwnership] = useState<AssetOwnership | "all">("all");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [sort, setSort] = useState<SortState<AssetSortKey>>({ key: "tag", direction: "asc" });
  const setStatus = (next: AssetStatus | "all") => {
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
    },
    { initialNumItems: PAGE_SIZE },
  );
  const canWrite = access?.permissions.includes("assets.write") ?? false;
  const total = counts ? Object.values(counts.counts).reduce((sum, value) => sum + (value ?? 0), 0) : null;
  const pick = (next: AssetStatus | "all") => setStatus(status === next && next !== "all" ? "all" : next);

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

      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput value={term} onChange={setTerm} placeholder="Search tag, serial, make, vendor, cost…" />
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
            onValueChange={(value) => setOwnership(value as AssetOwnership | "all")}
            options={[
              { value: "all", label: "Any ownership" },
              ...ASSET_OWNERSHIP.map((value) => ({ value, label: ASSET_OWNERSHIP_LABELS[value] })),
            ]}
          />
          <CheckField
            id="assets-archived"
            label="Include archived"
            checked={includeArchived}
            onCheckedChange={setIncludeArchived}
          />
        </Toolbar>
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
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
                <TableSkeleton colSpan={8} label="Loading assets…" />
              ) : sortedResults.length === 0 ? (
                <TableMessage colSpan={8}>
                  {term.trim() || status !== "all" || ownership !== "all"
                    ? "No asset matches these filters."
                    : "No assets yet. Use New asset to add a tagged asset."}
                </TableMessage>
              ) : (
                sortedResults.map((asset) => (
                  <TableRow
                    key={asset.id}
                    {...clickableRow(() => void navigate({ to: "/assets/$assetId", params: { assetId: asset.id } }))}
                  >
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
                        <span className="text-muted-foreground" title={`Scheduled for ${formatDay(asset.scheduledCheckout.startDay)}`}>
                          Held for {asset.scheduledCheckout.assigneeName}
                        </span>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground xl:table-cell">{asset.locationName ?? "—"}</TableCell>
                    <TableCell>
                      <ChevronRight className="size-4 text-muted-foreground" />
                    </TableCell>
                  </TableRow>
                ))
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
    </Page>
  );
}
