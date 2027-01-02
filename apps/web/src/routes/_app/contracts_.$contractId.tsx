import { RecordFields } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { CONTRACT_KIND_LABELS, LICENSE_BILLING_LABELS, formatMinor, readConvexError } from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { Archive, ArchiveRestore, ExternalLink, Pencil, Sparkles } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { ContractForm, type ContractDraft } from "~/components/contract-form";
import { ItemSearchPicker } from "~/components/item-search-picker";
import { minorToCostText } from "~/components/license-form";
import { PageSkeleton } from "~/components/loading";
import { DetailList, Page, PageHeader, Section, StatGrid, StatTile, TableFrame, TableMessage } from "~/components/page-kit";
import { ModuleOff, formatDay } from "~/components/projects-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { useFeature } from "~/lib/features";
import { CONTRACT_STATE_TONES, contractStateText } from "./contracts";

export const Route = createFileRoute("/_app/contracts_/$contractId")({
  head: () => ({ meta: [{ title: "Contract · Nidus" }] }),
  component: ContractPage,
});

function ContractPage() {
  const { contractId } = Route.useParams();
  const on = useFeature("contracts");
  if (on === undefined) return <PageSkeleton variant="detail" label="Loading contract…" />;
  if (!on) return <ModuleOff feature="contracts" />;
  return <ContractDetail key={contractId} />;
}

function ContractDetail() {
  const { contractId } = Route.useParams();
  const id = contractId as Id<"contracts">;
  const data = useQuery(api.contracts.get, { contractId: id });
  const aiStatus = useQuery(api.contractImport.status, data?.canManage ? { contractId: id } : "skip");
  const setArchived = useMutation(api.contracts.setArchived);
  const addAssets = useMutation(api.contracts.addAssets);
  const removeAsset = useMutation(api.contracts.removeAsset);
  const [editing, setEditing] = useState(false);
  const [removingAsset, setRemovingAsset] = useState<{ linkId: Id<"contractAssets">; assetTag: string } | null>(null);

  if (data === undefined) return <PageSkeleton variant="detail" label="Loading contract…" />;
  const { contract, assets, canManage } = data;
  const draft: ContractDraft = {
    name: contract.name,
    vendor: contract.vendor ?? "",
    kind: contract.kind,
    reference: contract.reference ?? "",
    coverage: contract.coverage ?? "",
    startDay: contract.startDay ?? "",
    endDay: contract.endDay ?? "",
    noticeDays: contract.noticeDays === null ? "" : String(contract.noticeDays),
    autoRenews: contract.autoRenews,
    cost: minorToCostText(contract.costMinor),
    currency: contract.currency ?? "USD",
    billing: contract.billing ?? "",
    notes: contract.notes ?? "",
  };

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="contracts" to="/contracts" className="hover:text-foreground hover:underline">
            Contracts
          </Link>,
          contract.name,
        ]}
        title={contract.name}
        description={[contract.vendor, CONTRACT_KIND_LABELS[contract.kind], contract.reference].filter(Boolean).join(" · ")}
        actions={
          canManage ? (
            <>
              {aiStatus?.enabled ? (
                <Button type="button" variant="outline" asChild>
                  <Link to="/contracts/read" search={{ contractId: id }}>
                    <Sparkles />
                    Read PDF with AI
                  </Link>
                </Button>
              ) : null}
              <Button type="button" variant="outline" onClick={() => setEditing(true)}>
                <Pencil />
                Edit
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  void setArchived({ contractId: id, archived: !contract.isArchived })
                    .then(() => toast.success(contract.isArchived ? "Contract restored." : "Contract archived."))
                    .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not change the contract.")))
                }
              >
                {contract.isArchived ? <ArchiveRestore /> : <Archive />}
                {contract.isArchived ? "Restore" : "Archive"}
              </Button>
            </>
          ) : null
        }
      />
      <StatGrid>
        <StatTile
          label="Renewal"
          value={<ToneBadge tone={CONTRACT_STATE_TONES[contract.state]}>{contractStateText(contract.state, contract.decisionDay, contract.daysToDecision, contract.endDay)}</ToneBadge>}
        />
        <StatTile label="Ends" value={contract.endDay ? formatDay(contract.endDay) : "—"} />
        <StatTile label="Assets covered" value={contract.coveredAssets} />
        <StatTile label="Per year" value={contract.currency && contract.annualCostMinor > 0 ? formatMinor(contract.annualCostMinor, contract.currency) : "—"} />
      </StatGrid>
      <Section title="Details">
        <DetailList
          items={[
            [
              "Vendor",
              contract.vendor ? (
                contract.vendorId ? (
                  <Link
                    to="/vendors/$vendorId"
                    params={{ vendorId: contract.vendorId }}
                    className="text-primary hover:underline"
                  >
                    {contract.vendor}
                  </Link>
                ) : (
                  contract.vendor
                )
              ) : (
                "—"
              ),
            ],
            ["Coverage", contract.coverage ?? "—"],
            ["Starts", contract.startDay ? formatDay(contract.startDay) : "—"],
            ["Notice period", contract.noticeDays === null ? "—" : `${contract.noticeDays} days (decide by ${formatDay(contract.decisionDay)})`],
            ["Renews automatically", contract.autoRenews ? "Yes" : "No"],
            ["Cost", contract.costMinor !== null && contract.currency ? `${formatMinor(contract.costMinor, contract.currency)}${contract.billing ? ` · ${LICENSE_BILLING_LABELS[contract.billing]}` : ""}` : "—"],
            ["Owner", contract.ownerName ?? "—"],
            [
              "Contract PDF",
              contract.documentUrl ? (
                <a
                  href={contract.documentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-primary hover:underline"
                >
                  {contract.documentFileName ?? "Open PDF"}
                  <ExternalLink className="size-3.5" />
                </a>
              ) : (
                "—"
              ),
            ],
            ["Notes", contract.notes ?? "—"],
          ]}
        />
      </Section>
      <Section
        title="Covered assets"
        actions={
          canManage ? (
            <ItemSearchPicker
              kind="asset"
              selected={null}
              excludeIds={assets.map((asset) => asset.assetId)}
              placeholder="Add an asset"
              ariaLabel="Add an asset to this contract"
              onPick={(hit) =>
                void addAssets({ contractId: id, assetIds: [hit.id as Id<"assets">] })
                  .then(() => toast.success(`${hit.code} added.`))
                  .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not add the asset.")))
              }
            />
          ) : null
        }
      >
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Asset</TableHead>
                <TableHead className="hidden sm:table-cell">Name</TableHead>
                <TableHead className="w-24" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {assets.length === 0 ? (
                <TableMessage colSpan={3}>No assets on this contract yet.</TableMessage>
              ) : (
                assets.map((asset) => (
                  <TableRow key={asset.linkId}>
                    <TableCell className="font-mono text-sm">
                      <Link to="/assets/$assetId" params={{ assetId: asset.assetId }} className="text-primary hover:underline">
                        {asset.assetTag}
                      </Link>
                      {asset.isArchived ? <ToneBadge tone="muted" className="ml-2">Archived</ToneBadge> : null}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">{asset.name}</TableCell>
                    <TableCell className="text-right">
                      {canManage ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setRemovingAsset({ linkId: asset.linkId, assetTag: asset.assetTag })}
                        >
                          Remove
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </Section>
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Edit contract</DialogTitle>
          </DialogHeader>
          {editing ? <ContractForm contractId={id} initial={draft} onDone={() => setEditing(false)} /> : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={removingAsset !== null}
        onOpenChange={(open) => {
          if (!open) setRemovingAsset(null);
        }}
        destructive
        title="Remove asset from contract?"
        description={removingAsset ? `Remove ${removingAsset.assetTag} from ${contract.name}?` : undefined}
        confirmLabel="Remove asset"
        onConfirm={async () => {
          if (!removingAsset) return;
          try {
            await removeAsset({ linkId: removingAsset.linkId });
            toast.success(`${removingAsset.assetTag} removed.`);
            setRemovingAsset(null);
          } catch (caught) {
            toast.error(readConvexError(caught, "Could not remove the asset."));
            return false;
          }
        }}
      />
      <RecordFields key={contractId} kind="contracts" id={contractId} />
    </Page>
  );
}
