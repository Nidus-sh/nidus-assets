import { FieldReports } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import { CONTRACT_KIND_LABELS, type ContractState } from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { ChevronRight, Plus, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { CheckField } from "~/components/check-field";
import { ContractForm, emptyContract } from "~/components/contract-form";
import { PageSkeleton, TableSkeleton } from "~/components/loading";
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
import { ModuleOff, formatDay } from "~/components/projects-kit";
import { ToneBadge, type Tone } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { useFeature } from "~/lib/features";

export const Route = createFileRoute("/_app/contracts")({
  head: () => ({ meta: [{ title: "Contracts · Nidus" }] }),
  component: ContractsPage,
});

function ContractsPage() {
  const on = useFeature("contracts");
  if (on === undefined) return <PageSkeleton variant="list" label="Loading contracts…" />;
  if (!on) return <ModuleOff feature="contracts" />;
  return <ContractList />;
}

export const CONTRACT_STATE_TONES: Record<ContractState, Tone> = {
  no_end: "muted",
  active: "good",
  decide_soon: "warn",
  decision_passed: "bad",
  ended: "muted",
};

export function contractStateText(state: ContractState, decisionDay: string | null, daysToDecision: number | null, endDay: string | null) {
  if (state === "no_end") return "No end date";
  if (state === "ended") return `Ended ${formatDay(endDay)}`;
  if (state === "decision_passed") return `Notice passed · ends ${formatDay(endDay)}`;
  if (state === "decide_soon") return daysToDecision === 0 ? "Decide today" : `Decide in ${daysToDecision} day${daysToDecision === 1 ? "" : "s"}`;
  return `Decide by ${formatDay(decisionDay)}`;
}

type ContractFilter = "" | ContractState;
type ContractSortKey = "name" | "kind" | "assets" | "renewal";

function ContractList() {
  const navigate = useNavigate();
  const [archived, setArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<ContractFilter>("");
  const [sort, setSort] = useState<SortState<ContractSortKey>>({ key: "name", direction: "asc" });
  const listed = useQuery(api.contracts.list, archived ? { includeArchived: true } : {});
  const aiStatus = useQuery(api.contractImport.status, listed?.canManage ? {} : "skip");

  const pickFilter = (next: ContractFilter) => setStatusFilter((current) => (current === next ? "" : next));
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    const filtered = (listed?.contracts ?? [])
      .filter((contract) => !statusFilter || contract.state === statusFilter)
      .filter(
        (contract) =>
          !term ||
          contract.name.toLowerCase().includes(term) ||
          (contract.vendor ?? "").toLowerCase().includes(term) ||
          (contract.reference ?? "").toLowerCase().includes(term) ||
          CONTRACT_KIND_LABELS[contract.kind].toLowerCase().includes(term),
      );
    return [...filtered].sort((left, right) => {
      let cmp = 0;
      if (sort.key === "name") cmp = left.name.localeCompare(right.name);
      else if (sort.key === "kind") cmp = CONTRACT_KIND_LABELS[left.kind].localeCompare(CONTRACT_KIND_LABELS[right.kind]);
      else if (sort.key === "assets") cmp = left.coveredAssets - right.coveredAssets;
      else if (sort.key === "renewal") {
        const a = left.decisionDay ?? left.endDay ?? "9999-99-99";
        const b = right.decisionDay ?? right.endDay ?? "9999-99-99";
        cmp = a.localeCompare(b);
      }
      return sort.direction === "asc" ? cmp : -cmp;
    });
  }, [listed?.contracts, search, sort.direction, sort.key, statusFilter]);

  return (
    <Page>
      <PageHeader
        title="Contracts"
        description="Support, maintenance, lease and extended warranty contracts, the assets they cover, and when you need to decide on renewal."
        actions={
          listed?.canManage ? (
            <>
              {aiStatus?.enabled ? (
                <Button type="button" variant="outline" asChild>
                  <Link to="/contracts/read">
                    <Sparkles />
                    Read PDF with AI
                  </Link>
                </Button>
              ) : null}
              <Button type="button" onClick={() => setAdding(true)}>
                <Plus />
                Add contract
              </Button>
            </>
          ) : null
        }
      />
      {listed ? (
        <StatGrid cols={3}>
          <StatTile label="Contracts" value={listed.totals.count} onClick={() => setStatusFilter("")} active={statusFilter === ""} />
          <StatTile
            label="Decision due in 30 days"
            value={listed.totals.decideSoon}
            tone={listed.totals.decideSoon > 0 ? "warn" : undefined}
            onClick={() => pickFilter("decide_soon")}
            active={statusFilter === "decide_soon"}
          />
          <StatTile
            label="Ended, not archived"
            value={listed.totals.ended}
            onClick={() => pickFilter("ended")}
            active={statusFilter === "ended"}
          />
        </StatGrid>
      ) : null}
      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput value={search} onChange={setSearch} placeholder="Search contract, vendor, or reference" />
          <FilterSelect
            ariaLabel="Status"
            value={statusFilter}
            onValueChange={(value) => setStatusFilter(value as ContractFilter)}
            options={[
              { value: "", label: "Any status" },
              { value: "decide_soon", label: "Decision due in 30 days" },
              { value: "decision_passed", label: "Notice passed" },
              { value: "active", label: "Active" },
              { value: "ended", label: "Ended" },
              { value: "no_end", label: "No end date" },
            ]}
          />
          <CheckField id="contracts-archived" label="Include archived" checked={archived} onCheckedChange={setArchived} />
        </Toolbar>
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead aria-sort={ariaSortFor(sort, "name")}>
                  <SortHeader column="name" sort={sort} onSort={setSort}>
                    Contract
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden sm:table-cell" aria-sort={ariaSortFor(sort, "kind")}>
                  <SortHeader column="kind" sort={sort} onSort={setSort}>
                    Type
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden text-right md:table-cell" aria-sort={ariaSortFor(sort, "assets")}>
                  <SortHeader column="assets" sort={sort} onSort={setSort} defaultDirection="desc" align="right">
                    Assets
                  </SortHeader>
                </TableHead>
                <TableHead aria-sort={ariaSortFor(sort, "renewal")}>
                  <SortHeader column="renewal" sort={sort} onSort={setSort}>
                    Renewal
                  </SortHeader>
                </TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {listed === undefined ? (
                <TableSkeleton colSpan={5} label="Loading contracts…" />
              ) : visible.length === 0 ? (
                <TableMessage colSpan={5}>
                  {listed.contracts.length === 0 ? "No contracts yet." : "No contract matches these filters."}
                </TableMessage>
              ) : (
                visible.map((contract) => (
                  <TableRow
                    key={contract.id}
                    {...clickableRow(
                      () => void navigate({ to: "/contracts/$contractId", params: { contractId: contract.id } }),
                      `Open ${contract.name}`,
                    )}
                  >
                    <TableCell>
                      <div>
                        <Link
                          to="/contracts/$contractId"
                          params={{ contractId: contract.id }}
                          className="font-medium hover:underline"
                        >
                          {contract.name}
                        </Link>
                      </div>
                      <div className="text-xs text-muted-foreground">{[contract.vendor, contract.reference].filter(Boolean).join(" · ")}</div>
                      {contract.isArchived ? <ToneBadge tone="muted">Archived</ToneBadge> : null}
                    </TableCell>
                    <TableCell className="hidden text-sm sm:table-cell">{CONTRACT_KIND_LABELS[contract.kind]}</TableCell>
                    <TableCell className="hidden text-right tabular-nums md:table-cell">{contract.coveredAssets}</TableCell>
                    <TableCell>
                      <ToneBadge tone={CONTRACT_STATE_TONES[contract.state]}>
                        {contractStateText(contract.state, contract.decisionDay, contract.daysToDecision, contract.endDay)}
                      </ToneBadge>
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
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Add contract</DialogTitle>
            <DialogDescription>Add the assets it covers after you save.</DialogDescription>
          </DialogHeader>
          {adding ? (
            <ContractForm
              initial={emptyContract()}
              onDone={(contractId) => {
                setAdding(false);
                void navigate({ to: "/contracts/$contractId", params: { contractId } });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <FieldReports kind="contracts" />
    </Page>
  );
}
