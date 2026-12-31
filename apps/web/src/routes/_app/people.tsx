import { FieldReports } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import { createFileRoute, Link, Outlet, useMatch, useNavigate } from "@tanstack/react-router";
import { usePaginatedQuery, useQuery } from "convex/react";
import { ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { InlineLoading, PageSkeleton, TableSkeleton } from "~/components/loading";
import { DirectoryPeopleList } from "~/components/directory-people-list";
import { Initials } from "~/components/initials";
import {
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
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { useDebounced } from "~/lib/use-debounced";

const PAGE_SIZE = 50;

export const Route = createFileRoute("/_app/people")({
  component: PeoplePage,
});

const LIFECYCLE_LABELS = {
  active: "Active",
  offboarding: "Offboarding",
  offboarded: "Offboarded",
} as const;
type Lifecycle = keyof typeof LIFECYCLE_LABELS;
type PeopleSortKey = "name" | "department" | "status" | "assets";

function PeoplePage() {
  const detail = useMatch({ from: "/_app/people/$userId", shouldThrow: false });
  const directoryDetail = useMatch({ from: "/_app/people/directory/$personId", shouldThrow: false });
  const isChildRoute = Boolean(detail || directoryDetail);
  const facets = useQuery(api.directory.facets, isChildRoute ? "skip" : {});
  if (isChildRoute) {
    return <Outlet />;
  }
  if (facets === undefined) {
    return <PageSkeleton variant="list" label="Loading people…" />;
  }
  // Companies with a synced Entra directory get the full directory; others keep the account list.
  if (facets.hasDirectory) {
    return <DirectoryPeopleList facets={facets} />;
  }
  return <PeopleList />;
}

function PeopleList() {
  const navigate = useNavigate();
  const stats = useQuery(api.people.stats, {});
  const [search, setSearch] = useState("");
  const [lifecycle, setLifecycle] = useState<Lifecycle | "">("");
  const [sort, setSort] = useState<SortState<PeopleSortKey>>({ key: "name", direction: "asc" });
  const term = useDebounced(search.trim());
  const {
    results: visible,
    status: pageStatus,
    loadMore,
  } = usePaginatedQuery(
    api.people.listPage,
    { ...(term ? { search: term } : {}), ...(lifecycle ? { lifecycle } : {}) },
    { initialNumItems: PAGE_SIZE },
  );
  const plus = stats?.capped ? "+" : "";
  const pick = (value: Lifecycle | "") => setLifecycle((current) => (current === value ? "" : value));

  const sorted = useMemo(() => {
    const dir = sort.direction === "asc" ? 1 : -1;
    return [...visible].sort((left, right) => {
      switch (sort.key) {
        case "name":
          return left.displayName.localeCompare(right.displayName) * dir;
        case "department":
          return (left.department ?? "").localeCompare(right.department ?? "") * dir;
        case "status":
          return LIFECYCLE_LABELS[left.lifecycle].localeCompare(LIFECYCLE_LABELS[right.lifecycle]) * dir;
        case "assets":
          return (left.activeAssignmentCount - right.activeAssignmentCount) * dir;
      }
    });
  }, [visible, sort]);

  return (
    <Page>
      <PageHeader
        title="People"
        description="Everyone in this company. Manage passwords and direct roles under Administration → Users."
      />
      <StatGrid>
        <StatTile
          label="People"
          value={stats ? `${stats.total}${plus}` : null}
          onClick={() => setLifecycle("")}
          active={lifecycle === ""}
        />
        <StatTile label="Holding assets" value={stats ? `${stats.holding}${plus}` : null} />
        <StatTile
          label="Offboarding"
          value={stats?.offboarding ?? null}
          tone={(stats?.offboarding ?? 0) > 0 ? "warn" : undefined}
          onClick={() => pick("offboarding")}
          active={lifecycle === "offboarding"}
        />
        <StatTile
          label="Offboarded"
          value={stats?.offboarded ?? null}
          onClick={() => pick("offboarded")}
          active={lifecycle === "offboarded"}
        />
      </StatGrid>
      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput value={search} onChange={setSearch} placeholder="Search name or email" />
        </Toolbar>
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead aria-sort={ariaSortFor(sort, "name")}>
                  <SortHeader column="name" sort={sort} onSort={setSort}>
                    Name
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden md:table-cell" aria-sort={ariaSortFor(sort, "department")}>
                  <SortHeader column="department" sort={sort} onSort={setSort}>
                    Department
                  </SortHeader>
                </TableHead>
                <TableHead aria-sort={ariaSortFor(sort, "status")}>
                  <SortHeader column="status" sort={sort} onSort={setSort}>
                    Status
                  </SortHeader>
                </TableHead>
                <TableHead className="text-right" aria-sort={ariaSortFor(sort, "assets")}>
                  <SortHeader column="assets" sort={sort} onSort={setSort} defaultDirection="desc" align="right">
                    Assets
                  </SortHeader>
                </TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageStatus === "LoadingFirstPage" ? (
                <TableSkeleton colSpan={5} label="Loading people…" />
              ) : sorted.length === 0 ? (
                <TableMessage colSpan={5}>No people match these filters.</TableMessage>
              ) : (
                sorted.map((person) => (
                  <TableRow
                    key={person.id}
                    {...clickableRow(() => void navigate({ to: "/people/$userId", params: { userId: person.id } }))}
                  >
                    <TableCell>
                      <div className="flex items-center gap-3">
                        <Initials name={person.displayName} />
                        <div className="min-w-0">
                          <Link
                            to="/people/$userId"
                            params={{ userId: person.id }}
                            className="block truncate font-medium hover:underline"
                          >
                            {person.displayName}
                          </Link>
                          <div className="truncate text-xs text-muted-foreground">
                            {person.email ?? person.userPrincipalName ?? "—"}
                          </div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground md:table-cell">{person.department ?? "—"}</TableCell>
                    <TableCell>
                      <span className="flex flex-wrap gap-1">
                        <ToneBadge
                          tone={person.lifecycle === "active" ? "good" : person.lifecycle === "offboarding" ? "warn" : "muted"}
                        >
                          {LIFECYCLE_LABELS[person.lifecycle]}
                        </ToneBadge>
                        {person.returnRequestedCount > 0 ? (
                          <ToneBadge tone="bad">{person.returnRequestedCount} to return</ToneBadge>
                        ) : null}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{person.activeAssignmentCount}</TableCell>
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
          <Button variant="outline" className="self-center" onClick={() => loadMore(PAGE_SIZE)}>
            Load more
          </Button>
        ) : pageStatus === "LoadingMore" ? (
          <InlineLoading>Loading more…</InlineLoading>
        ) : null}
      </div>
      <FieldReports kind="users" />
    </Page>
  );
}
