import { FieldReports } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import { readConvexError } from "@itam/shared";
import { useMyAccess } from "~/components/access-gate";
import type { FunctionReturnType } from "convex/server";
import { Link, useNavigate } from "@tanstack/react-router";
import { useConvex, usePaginatedQuery } from "convex/react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ChevronRight, Download } from "lucide-react";
import { InlineLoading, TableSkeleton } from "~/components/loading";
import { Initials } from "~/components/initials";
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
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { csvCell, hiddenNotice } from "~/lib/people-visibility";
import { useDebounced } from "~/lib/use-debounced";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";

type Facets = FunctionReturnType<typeof api.directory.facets>;
type Status = "active" | "disabled" | "departed";
type UserType = "Member" | "Guest";
type DirectorySortKey = "name" | "jobTitle" | "department" | "costCenter" | "manager" | "status";

const STATUS_LABELS: Record<Status, string> = { active: "Active", disabled: "Disabled", departed: "Departed" };

function StatusBadge({
  status,
  assets,
  guest,
  unlicensed,
}: {
  status: Status;
  assets: number;
  guest?: boolean;
  unlicensed?: boolean;
}) {
  return (
    <span className="flex flex-wrap gap-1">
      <ToneBadge tone={status === "active" ? "good" : status === "disabled" ? "warn" : "muted"}>{STATUS_LABELS[status]}</ToneBadge>
      {assets > 0 ? <ToneBadge tone="bad">{assets} asset{assets === 1 ? "" : "s"} held</ToneBadge> : null}
      {guest ? <ToneBadge tone="info">Guest</ToneBadge> : null}
      {unlicensed ? <ToneBadge tone="muted">Unlicensed</ToneBadge> : null}
    </span>
  );
}

export function DirectoryPeopleList({ facets }: { facets: Facets }) {
  const navigate = useNavigate();
  const access = useMyAccess();
  const isAdmin = access?.permissions.includes("admin.access") ?? false;
  const convex = useConvex();
  const [search, setSearch] = useState("");
  const [department, setDepartment] = useState("");
  const [costCenter, setCostCenter] = useState("");
  const [status, setStatus] = useState("");
  const [userType, setUserType] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [sort, setSort] = useState<SortState<DirectorySortKey>>({ key: "name", direction: "asc" });
  const debounced = useDebounced(search);
  const searching = Boolean(debounced.trim());
  const hidesUnlicensed = facets.settings.hideUnlicensed && facets.unlicensedHidden > 0;
  const notice = hiddenNotice({ unlicensedHidden: facets.unlicensedHidden, showHidden, searching });
  const filters = {
    ...(debounced.trim() ? { search: debounced.trim() } : {}),
    ...(department ? { department } : {}),
    ...(costCenter ? { costCenter } : {}),
    ...(status ? { status: status as Status } : {}),
    ...(userType ? { userType: userType as UserType } : {}),
    ...(showHidden ? { showHidden: true } : {}),
  };
  const { results, status: pageStatus, loadMore } = usePaginatedQuery(api.directory.listPeople, filters, { initialNumItems: 50 });
  const showCostCenter = facets.settings.syncCostCenter;
  const columnCount = showCostCenter ? 7 : 6;

  const sorted = useMemo(() => {
    const dir = sort.direction === "asc" ? 1 : -1;
    return [...results].sort((left, right) => {
      switch (sort.key) {
        case "name":
          return left.displayName.localeCompare(right.displayName) * dir;
        case "jobTitle":
          return (left.jobTitle ?? "").localeCompare(right.jobTitle ?? "") * dir;
        case "department":
          return (left.department ?? "").localeCompare(right.department ?? "") * dir;
        case "costCenter":
          return (left.costCenter ?? "").localeCompare(right.costCenter ?? "") * dir;
        case "manager":
          return (left.manager?.displayName ?? "").localeCompare(right.manager?.displayName ?? "") * dir;
        case "status":
          return STATUS_LABELS[left.status].localeCompare(STATUS_LABELS[right.status]) * dir;
      }
    });
  }, [results, sort]);

  const onExport = async () => {
    try {
      const data = await convex.query(api.directory.exportPeople, filters);
      const customFields = data.customFields ?? [];
      const header = [
        "Name",
        "Email",
        "UPN",
        "Job title",
        "Department",
        ...(data.costCenter ? ["Cost center"] : []),
        "Office",
        "Manager",
        "Employee ID",
        "Type",
        "Licensed",
        "Status",
        "Edited in Nidus",
        ...customFields.map((field) => field.label),
      ];
      const lines = [header.map(csvCell).join(",")];
      for (const r of data.rows) {
        lines.push(
          [
            r.displayName,
            r.mail,
            r.userPrincipalName,
            r.jobTitle,
            r.department,
            ...(data.costCenter ? [r.costCenter] : []),
            r.officeLocation,
            r.manager,
            r.employeeId,
            r.userType,
            r.unlicensed ? "no" : "yes",
            r.status,
            r.edited ? "yes" : "",
            ...customFields.map((field) => r.customFields?.[field.key] ?? ""),
          ]
            .map(csvCell)
            .join(","),
        );
      }
      const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `people-${new Date().toISOString().slice(0, 10)}.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
      if (data.capped) toast.message("Export stopped at 5,000 people. Narrow the filters for the rest.");
    } catch (error) {
      toast.error(readConvexError(error, "Export failed."));
    }
  };

  const tileStatus = (next: Status | "") => setStatus((current) => (current === next ? "" : next));

  return (
    <Page>
      <PageHeader
        title="People"
        description={
          <>
            {facets.visible} people synced from your Entra directory
            {facets.excludedGuests > 0 ? ` · ${facets.excludedGuests} guests hidden by company setting` : ""}.
            {hidesUnlicensed && notice ? (
              <span className="ml-1" data-testid="unlicensed-notice">
                {notice}{" "}
                {!searching ? (
                  <button type="button" className="underline" onClick={() => setShowHidden((value) => !value)}>
                    {showHidden ? "hide" : "show"}
                  </button>
                ) : null}
              </span>
            ) : null}
          </>
        }
        actions={
          isAdmin ? (
            <Button variant="outline" onClick={() => void onExport()}>
              <Download />
              Export CSV
            </Button>
          ) : null
        }
      />

      <StatGrid>
        <StatTile label="People" value={facets.visible} onClick={() => setStatus("")} active={status === ""} />
        <StatTile
          label="Active"
          value={facets.statusCounts.active}
          onClick={() => tileStatus("active")}
          active={status === "active"}
        />
        <StatTile
          label="Disabled"
          value={facets.statusCounts.disabled}
          onClick={() => tileStatus("disabled")}
          active={status === "disabled"}
        />
        <StatTile
          label="Departed"
          value={facets.statusCounts.departed}
          hint={facets.departedWithAssets > 0 ? `${facets.departedWithAssets} still hold assets` : undefined}
          tone={facets.departedWithAssets > 0 ? "bad" : undefined}
          onClick={() => tileStatus("departed")}
          active={status === "departed"}
        />
      </StatGrid>

      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput value={search} onChange={setSearch} placeholder="Search name, email, or UPN" />
          <FilterSelect
            ariaLabel="Department"
            value={department}
            onValueChange={setDepartment}
            options={[{ value: "", label: "All departments" }, ...facets.departments.map((d) => ({ value: d, label: d }))]}
          />
          {showCostCenter ? (
            <FilterSelect
              ariaLabel="Cost center"
              value={costCenter}
              onValueChange={setCostCenter}
              options={[{ value: "", label: "All cost centers" }, ...facets.costCenters.map((c) => ({ value: c, label: c }))]}
            />
          ) : null}
          <FilterSelect
            ariaLabel="Status"
            value={status}
            onValueChange={setStatus}
            options={[{ value: "", label: "Any status" }, ...Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label }))]}
          />
          {facets.settings.includeGuests ? (
            <FilterSelect
              ariaLabel="Type"
              value={userType}
              onValueChange={setUserType}
              options={[
                { value: "", label: "Members and guests" },
                { value: "Member", label: "Members" },
                { value: "Guest", label: "Guests" },
              ]}
            />
          ) : null}
          {hidesUnlicensed ? (
            <label className="flex items-center gap-2 text-sm">
              <Switch aria-label="Show hidden" checked={showHidden} onCheckedChange={setShowHidden} />
              Show hidden
            </label>
          ) : null}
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
                <TableHead className="hidden md:table-cell" aria-sort={ariaSortFor(sort, "jobTitle")}>
                  <SortHeader column="jobTitle" sort={sort} onSort={setSort}>
                    Job title
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden lg:table-cell" aria-sort={ariaSortFor(sort, "department")}>
                  <SortHeader column="department" sort={sort} onSort={setSort}>
                    Department
                  </SortHeader>
                </TableHead>
                {showCostCenter ? (
                  <TableHead className="hidden xl:table-cell" aria-sort={ariaSortFor(sort, "costCenter")}>
                    <SortHeader column="costCenter" sort={sort} onSort={setSort}>
                      Cost center
                    </SortHeader>
                  </TableHead>
                ) : null}
                <TableHead className="hidden xl:table-cell" aria-sort={ariaSortFor(sort, "manager")}>
                  <SortHeader column="manager" sort={sort} onSort={setSort}>
                    Manager
                  </SortHeader>
                </TableHead>
                <TableHead aria-sort={ariaSortFor(sort, "status")}>
                  <SortHeader column="status" sort={sort} onSort={setSort}>
                    Status
                  </SortHeader>
                </TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageStatus === "LoadingFirstPage" ? (
                <TableSkeleton colSpan={columnCount} label="Loading people…" />
              ) : sorted.length === 0 ? (
                <TableMessage colSpan={columnCount}>No people match these filters.</TableMessage>
              ) : (
                sorted.map((person) => (
                  <TableRow
                    key={person.id}
                    {...clickableRow(() => void navigate({ to: "/people/directory/$personId", params: { personId: person.id } }))}
                  >
                    <TableCell>
                      <div className="flex items-center gap-3">
                        <Initials name={person.displayName} />
                        <div className="min-w-0">
                          <Link
                            to="/people/directory/$personId"
                            params={{ personId: person.id }}
                            className="block truncate font-medium hover:underline"
                          >
                            {person.displayName}
                          </Link>
                          <div className="truncate text-xs text-muted-foreground">
                            {person.mail ?? person.userPrincipalName}
                            {person.edited ? " · Edited" : ""}
                          </div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden max-w-[14rem] truncate md:table-cell">{person.jobTitle ?? "—"}</TableCell>
                    <TableCell className="hidden text-muted-foreground lg:table-cell">{person.department ?? "—"}</TableCell>
                    {showCostCenter ? (
                      <TableCell className="hidden text-muted-foreground xl:table-cell">{person.costCenter ?? "—"}</TableCell>
                    ) : null}
                    <TableCell className="hidden text-muted-foreground xl:table-cell">{person.manager?.displayName ?? "—"}</TableCell>
                    <TableCell>
                      <StatusBadge
                        status={person.status}
                        assets={person.departedWithAssets}
                        guest={person.userType === "Guest"}
                        unlicensed={person.unlicensed}
                      />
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
        {pageStatus === "CanLoadMore" ? (
          <Button variant="outline" className="self-center" onClick={() => loadMore(50)}>
            Load more
          </Button>
        ) : pageStatus === "LoadingMore" ? (
          <InlineLoading>Loading more…</InlineLoading>
        ) : null}
      </div>
      <FieldReports kind="directoryPeople" />
    </Page>
  );
}
