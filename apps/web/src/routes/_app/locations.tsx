import { FieldReports } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import { LOCATION_KINDS, LOCATION_KIND_LABELS, locationLabelPayload, type LocationKind } from "@itam/shared";
import { createFileRoute, Link, Outlet, useMatch, useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { ChevronRight, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { TableSkeleton } from "~/components/loading";
import { LocationForm } from "~/components/location-form";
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
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { treeOrder } from "~/lib/location-tree";
import { cn } from "~/lib/utils";

export const Route = createFileRoute("/_app/locations")({
  head: () => ({ meta: [{ title: "Locations · Nidus" }] }),
  component: LocationsRoute,
});

function LocationsRoute() {
  const detail = useMatch({ from: "/_app/locations/$locationId", shouldThrow: false });
  return detail ? <Outlet /> : <LocationsPage />;
}

type LocationSortKey = "tree" | "name" | "code" | "kind";

function LocationsPage() {
  const locations = useQuery(api.locations.list, {});
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<LocationKind | "">("");
  const [sort, setSort] = useState<SortState<LocationSortKey>>({ key: "tree", direction: "asc" });
  const tree = useMemo(() => treeOrder(locations?.locations ?? []), [locations]);
  const term = search.trim().toLowerCase();
  const filtering = Boolean(term || kind);
  const flat = filtering || sort.key !== "tree";
  const filtered = tree
    .filter((row) => !kind || row.kind === kind)
    .filter((row) => !term || row.name.toLowerCase().includes(term) || (row.code ?? "").toLowerCase().includes(term));
  const visible =
    sort.key === "tree"
      ? filtered
      : [...filtered].sort((left, right) => {
          let cmp = 0;
          if (sort.key === "name") cmp = left.name.localeCompare(right.name);
          else if (sort.key === "code") cmp = (left.code ?? "").localeCompare(right.code ?? "");
          else cmp = (left.kindName ?? LOCATION_KIND_LABELS[left.kind]).localeCompare(right.kindName ?? LOCATION_KIND_LABELS[right.kind]);
          return sort.direction === "asc" ? cmp : -cmp;
        });
  const count = (value: LocationKind) => tree.filter((row) => row.kind === value).length;
  const withoutCode = tree.filter((row) => !row.code).length;
  const labels = tree.flatMap((row) => (row.code ? [{ payload: locationLabelPayload(row.code), name: row.name }] : []));
  const pick = (value: LocationKind) => setKind((now) => (now === value ? "" : value));

  return (
    <Page>
      <PageHeader
        title="Locations"
        description="Offices, rooms, shelves, and bins. Scan a label as LOC: followed by its code."
        actions={
          <>
            {labels.length > 0 ? <PrintLabelButton label="Print all labels" labels={labels} /> : null}
            <Button type="button" onClick={() => setCreating(true)}>
              <Plus />
              New location
            </Button>
          </>
        }
      />

      <StatGrid>
        <StatTile label="Locations" value={locations ? tree.length : null} onClick={() => setKind("")} active={kind === ""} />
        <StatTile label="Offices" value={locations ? count("office") : null} onClick={() => pick("office")} active={kind === "office"} />
        <StatTile label="Rooms" value={locations ? count("room") : null} onClick={() => pick("room")} active={kind === "room"} />
        <StatTile
          label="Without a code"
          value={locations ? withoutCode : null}
          hint="No printable label"
          tone={withoutCode > 0 ? "warn" : undefined}
        />
      </StatGrid>

      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput value={search} onChange={setSearch} placeholder="Search name or code" />
          <FilterSelect
            ariaLabel="Kind"
            value={kind}
            onValueChange={(value) => setKind(value as LocationKind | "")}
            options={[{ value: "", label: "Any kind" }, ...LOCATION_KINDS.map((value) => ({ value, label: LOCATION_KIND_LABELS[value] }))]}
          />
          {sort.key !== "tree" ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setSort({ key: "tree", direction: "asc" })}>
              Tree order
            </Button>
          ) : null}
        </Toolbar>
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead aria-sort={ariaSortFor(sort, "name")}>
                  <SortHeader column="name" sort={sort} onSort={setSort}>
                    Location
                  </SortHeader>
                </TableHead>
                <TableHead aria-sort={ariaSortFor(sort, "code")}>
                  <SortHeader column="code" sort={sort} onSort={setSort}>
                    Code
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden sm:table-cell" aria-sort={ariaSortFor(sort, "kind")}>
                  <SortHeader column="kind" sort={sort} onSort={setSort}>
                    Kind
                  </SortHeader>
                </TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {locations === undefined ? (
                <TableSkeleton colSpan={4} label="Loading locations…" />
              ) : visible.length === 0 ? (
                <TableMessage colSpan={4}>
                  {tree.length === 0 ? "No locations yet. Add an office to start." : "No location matches these filters."}
                </TableMessage>
              ) : (
                visible.map((row) => (
                  <TableRow
                    key={row.id}
                    {...clickableRow(
                      () => void navigate({ to: "/locations/$locationId", params: { locationId: row.id } }),
                      `Open ${row.name}`,
                    )}
                  >
                    <TableCell>
                      <div
                        className="flex min-w-0 flex-col"
                        style={flat ? undefined : { paddingLeft: `${row.depth * 1.25}rem` }}
                      >
                        <Link
                          to="/locations/$locationId"
                          params={{ locationId: row.id }}
                          className={cn("hover:underline", (row.depth === 0 || flat) && "font-medium")}
                        >
                          {row.name}
                        </Link>
                        {flat && row.trail.length > 0 ? (
                          <span className="truncate text-xs text-muted-foreground">{row.trail.join(" / ")}</span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{row.code ?? <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <ToneBadge tone={row.kind === "office" ? "info" : "neutral"}>{row.kindName ?? LOCATION_KIND_LABELS[row.kind]}</ToneBadge>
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
      </div>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New location</DialogTitle>
            <DialogDescription>Codes are unique in this company. Nest a room, shelf, or bin under its parent.</DialogDescription>
          </DialogHeader>
          <LocationForm locations={tree} onSaved={() => setCreating(false)} />
        </DialogContent>
      </Dialog>
      <FieldReports kind="locations" />
    </Page>
  );
}
