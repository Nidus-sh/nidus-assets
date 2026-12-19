import { FieldReports } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import { CONTRACT_KIND_LABELS, type ContractState } from "@itam/shared";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { ChevronRight, Plus } from "lucide-react";
import { useState } from "react";
import { CheckField } from "~/components/check-field";
import { ContractForm, emptyContract } from "~/components/contract-form";
import { PageSkeleton, TableSkeleton } from "~/components/loading";
import { Page, PageHeader, StatGrid, StatTile, TableFrame, TableMessage, Toolbar, clickableRow } from "~/components/page-kit";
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

function ContractList() {
  const navigate = useNavigate();
  const [archived, setArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const listed = useQuery(api.contracts.list, archived ? { includeArchived: true } : {});

  return (
    <Page>
      <PageHeader
        title="Contracts"
        description="Support, maintenance, lease and extended warranty contracts, the assets they cover, and when you need to decide on renewal."
        actions={
          listed?.canManage ? (
            <Button type="button" onClick={() => setAdding(true)}>
              <Plus />
              Add contract
            </Button>
          ) : null
        }
      />
      {listed ? (
        <StatGrid>
          <StatTile label="Contracts" value={listed.totals.count} />
          <StatTile label="Decision due in 30 days" value={listed.totals.decideSoon} tone={listed.totals.decideSoon > 0 ? "warn" : undefined} />
          <StatTile label="Ended, not archived" value={listed.totals.ended} />
        </StatGrid>
      ) : null}
      <Toolbar>
        <CheckField id="contracts-archived" label="Archived" checked={archived} onCheckedChange={setArchived} />
      </Toolbar>
      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Contract</TableHead>
              <TableHead className="hidden sm:table-cell">Type</TableHead>
              <TableHead className="hidden md:table-cell text-right">Assets</TableHead>
              <TableHead>Renewal</TableHead>
              <TableHead className="w-8" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {listed === undefined ? (
              <TableSkeleton colSpan={5} label="Loading contracts…" />
            ) : listed.contracts.length === 0 ? (
              <TableMessage colSpan={5}>No contracts yet.</TableMessage>
            ) : (
              listed.contracts.map((contract) => (
                <TableRow key={contract.id} {...clickableRow(() => void navigate({ to: "/contracts/$contractId", params: { contractId: contract.id } }))}>
                  <TableCell>
                    <div className="font-medium">{contract.name}</div>
                    <div className="text-xs text-muted-foreground">{[contract.vendor, contract.reference].filter(Boolean).join(" · ")}</div>
                    {contract.isArchived ? <ToneBadge tone="muted">Archived</ToneBadge> : null}
                  </TableCell>
                  <TableCell className="hidden sm:table-cell text-sm">{CONTRACT_KIND_LABELS[contract.kind]}</TableCell>
                  <TableCell className="hidden md:table-cell text-right tabular-nums">{contract.coveredAssets}</TableCell>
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
