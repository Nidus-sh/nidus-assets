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
import { ChevronRight, FileDown, FileUp, Plus } from "lucide-react";
import { useState } from "react";
import { InlineLoading, TableSkeleton } from "~/components/loading";
import { ScopeNotice, useScoped } from "~/components/scope-notice";
import { CheckField } from "~/components/check-field";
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
import { AssetStatusBadge, ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { useDebounced } from "~/lib/use-debounced";

const PAGE_SIZE = 50;

export const Route = createFileRoute("/_app/assets")({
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
  const access = useMyAccess();
  // Bulk import and export cover every location, so a location-scoped person cannot use them (#66).
  const scoped = useScoped();
  const counts = useQuery(api.assets.statusCounts, {});
  const [term, setTerm] = useState("");
  const [status, setStatus] = useState<AssetStatus | "all">("all");
  const [ownership, setOwnership] = useState<AssetOwnership | "all">("all");
  const [includeArchived, setIncludeArchived] = useState(false);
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
  const pick = (next: AssetStatus | "all") => setStatus((current) => (current === next && next !== "all" ? "all" : next));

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
                <TableHead>Tag</TableHead>
                <TableHead>Name</TableHead>
                <TableHead className="hidden lg:table-cell">Model</TableHead>
                <TableHead className="hidden md:table-cell">Category</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="hidden sm:table-cell">With</TableHead>
                <TableHead className="hidden xl:table-cell">Location</TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageStatus === "LoadingFirstPage" ? (
                <TableSkeleton colSpan={8} label="Loading assets…" />
              ) : results.length === 0 ? (
                <TableMessage colSpan={8}>
                  {term.trim() || status !== "all" || ownership !== "all"
                    ? "No asset matches these filters."
                    : "No assets yet. Use New asset to add a tagged asset."}
                </TableMessage>
              ) : (
                results.map((asset) => (
                  <TableRow
                    key={asset.id}
                    {...clickableRow(() => void navigate({ to: "/assets/$assetId", params: { assetId: asset.id } }))}
                  >
                    <TableCell className="font-mono text-xs">{asset.assetTag}</TableCell>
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
                      <AssetStatusBadge status={asset.status} archived={asset.isArchived} />
                    </TableCell>
                    <TableCell className="hidden max-w-[10rem] truncate sm:table-cell">{asset.assigneeName ?? "—"}</TableCell>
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
