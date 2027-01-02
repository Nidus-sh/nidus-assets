import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  CONTRACT_KIND_LABELS,
  RMA_KIND_LABELS,
  RMA_STAGE_ORDER,
  RMA_STATUS_LABELS,
  formatMinor,
  isRmaOpen,
  nextRmaStage,
  readConvexError,
  rmaStageActionLabel,
} from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { AlertTriangle, ArrowRight, CheckCircle2, ExternalLink, Pencil, XCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import { DetailList, Page, PageHeader, Section, StatGrid, StatTile, formatDate, formatWhen } from "~/components/page-kit";
import { ModuleOff, formatDay } from "~/components/projects-kit";
import { CloseRmaForm, EditRmaForm, RMA_STATUS_TONES } from "~/components/rma-form";
import { AssetStatusBadge, ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { useFeature } from "~/lib/features";
import { cn } from "~/lib/utils";

export const Route = createFileRoute("/_app/repairs_/rmas_/$rmaId")({
  head: () => ({ meta: [{ title: "RMA · Nidus" }] }),
  component: RmaPage,
});

function RmaPage() {
  const { rmaId } = Route.useParams();
  const on = useFeature("maintenance");
  if (on === undefined) return <PageSkeleton variant="detail" label="Loading RMA…" />;
  if (!on) return <ModuleOff feature="maintenance" />;
  return <RmaDetail key={rmaId} rmaId={rmaId as Id<"rmaClaims">} />;
}

function RmaDetail({ rmaId }: { rmaId: Id<"rmaClaims"> }) {
  const data = useQuery(api.rmas.get, { rmaId });
  const updateRma = useMutation(api.rmas.update);
  const [editing, setEditing] = useState(false);
  const [closing, setClosing] = useState<"closed" | "cancelled" | null>(null);
  const [advancing, setAdvancing] = useState(false);

  if (data === undefined) return <PageSkeleton variant="detail" label="Loading RMA…" />;

  const { rma, asset, vendor, contract, canManage } = data;
  const open = isRmaOpen(rma.status);
  const nextStage = open ? nextRmaStage(rma.status) : null;
  const activeStageIndex = RMA_STAGE_ORDER.indexOf(rma.status);

  async function advanceStage() {
    if (!nextStage) return;
    if (nextStage === "closed") {
      setClosing("closed");
      return;
    }
    setAdvancing(true);
    try {
      await updateRma({ rmaId, status: nextStage });
      toast.success(`RMA moved to ${RMA_STATUS_LABELS[nextStage]}.`);
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not advance the RMA."));
    } finally {
      setAdvancing(false);
    }
  }

  const title = rma.rmaNumber ? `RMA ${rma.rmaNumber}` : rma.reason;

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="repairs" to="/repairs" className="hover:text-foreground hover:underline">
            Repairs & RMAs
          </Link>,
          title,
        ]}
        title={title}
        description={[rma.vendorName, RMA_KIND_LABELS[rma.kind], `${asset.assetTag} · ${asset.name}`].filter(Boolean).join(" · ")}
        actions={
          canManage && open ? (
            <>
              {nextStage ? (
                <Button type="button" disabled={advancing} onClick={() => void advanceStage()}>
                  {nextStage === "closed" ? <CheckCircle2 /> : <ArrowRight />}
                  {advancing ? "Updating…" : rmaStageActionLabel(nextStage)}
                </Button>
              ) : null}
              <Button type="button" variant="outline" onClick={() => setEditing(true)}>
                <Pencil />
                Edit
              </Button>
              <Button type="button" variant="outline" onClick={() => setClosing("closed")}>
                Close RMA
              </Button>
              <Button type="button" variant="ghost" onClick={() => setClosing("cancelled")}>
                <XCircle />
                Cancel
              </Button>
            </>
          ) : null
        }
      />

      {rma.overdue ? (
        <div className="flex items-start gap-2.5 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <div>
            Expected return date ({formatDay(rma.expectedReturnDay)}) has passed. Follow up with {rma.vendorName}
            {rma.rmaNumber ? ` on ${rma.rmaNumber}` : ""}.
          </div>
        </div>
      ) : null}

      {rma.status !== "cancelled" ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {RMA_STAGE_ORDER.map((stage, index) => {
            const done = activeStageIndex > index || rma.status === "closed";
            const current = rma.status === stage && rma.status !== "closed";
            return (
              <div
                key={stage}
                className={cn(
                  "rounded-lg border px-3 py-2 text-xs",
                  current && "border-primary bg-primary/5 font-medium text-foreground",
                  done && "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
                  !current && !done && "text-muted-foreground",
                )}
              >
                <div className="text-[11px] opacity-75">Step {index + 1}</div>
                <div className="truncate">{RMA_STATUS_LABELS[stage]}</div>
              </div>
            );
          })}
        </div>
      ) : null}

      <StatGrid>
        <StatTile
          label="Stage"
          value={
            <div className="flex flex-wrap gap-1.5">
              <ToneBadge tone={RMA_STATUS_TONES[rma.status]}>{RMA_STATUS_LABELS[rma.status]}</ToneBadge>
              {rma.overdue ? <ToneBadge tone="bad">Overdue</ToneBadge> : null}
            </div>
          }
        />
        <StatTile label="Warranty covered" value={rma.warrantyCovered ? "Yes" : "No"} tone={rma.warrantyCovered ? "good" : undefined} />
        <StatTile label="Expected return" value={rma.expectedReturnDay ? formatDay(rma.expectedReturnDay) : "—"} tone={rma.overdue ? "bad" : undefined} />
        <StatTile
          label={rma.creditMinor ? "Credit / refund" : "Cost"}
          value={
            rma.creditMinor && rma.currency
              ? formatMinor(rma.creditMinor, rma.currency)
              : rma.costMinor !== null && rma.currency
                ? formatMinor(rma.costMinor, rma.currency)
                : "—"
          }
        />
      </StatGrid>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Claim details">
          <DetailList
            items={[
              [
                "Asset",
                <div key="asset" className="flex flex-wrap items-center gap-2">
                  <Link to="/assets/$assetId" params={{ assetId: asset.id }} className="font-mono font-medium text-primary hover:underline">
                    {asset.assetTag}
                  </Link>
                  <span className="text-muted-foreground">{asset.name}</span>
                  <AssetStatusBadge status={asset.status} />
                </div>,
              ],
              [
                "Vendor",
                vendor ? (
                  <Link to="/vendors/$vendorId" params={{ vendorId: vendor.id }} className="font-medium text-primary hover:underline">
                    {vendor.name}
                  </Link>
                ) : (
                  rma.vendorName
                ),
              ],
              ["RMA / case number", rma.rmaNumber ?? "—"],
              ["Type", RMA_KIND_LABELS[rma.kind]],
              ["Reason", rma.reason],
              ["Notes", rma.issueNotes ?? "—"],
              [
                "Covering contract",
                contract ? (
                  <Link to="/contracts/$contractId" params={{ contractId: contract.id }} className="text-primary hover:underline">
                    {contract.name} ({CONTRACT_KIND_LABELS[contract.kind]})
                  </Link>
                ) : (
                  "—"
                ),
              ],
              [
                "Asset warranty",
                asset.warrantyExpiresAt
                  ? `${formatDate(asset.warrantyExpiresAt)}${asset.warrantyCoverage ? ` · ${asset.warrantyCoverage}` : ""}`
                  : "—",
              ],
            ]}
          />
        </Section>

        <Section title="Shipments & serials">
          <DetailList
            items={[
              ["Original serial", rma.originalSerial ?? asset.currentSerial ?? "—"],
              [
                "Replacement serial",
                rma.replacementSerial ? (
                  <span className="inline-flex flex-wrap items-center gap-2 font-mono">
                    {rma.replacementSerial}
                    {rma.replacementSerialApplied ? <ToneBadge tone="good">Applied to asset</ToneBadge> : null}
                  </span>
                ) : (
                  "—"
                ),
              ],
              [
                "Outbound shipment",
                [rma.outboundCarrier, rma.outboundTracking].filter(Boolean).join(" · ") || "—",
              ],
              ["Shipped to vendor", rma.shippedDay ? formatDay(rma.shippedDay) : "—"],
              [
                "Return shipment",
                [rma.returnCarrier, rma.returnTracking].filter(Boolean).join(" · ") || "—",
              ],
              ["Expected return", rma.expectedReturnDay ? formatDay(rma.expectedReturnDay) : "—"],
              ["Received back", rma.receivedBackDay ? formatDay(rma.receivedBackDay) : "—"],
              [
                "Fees / credit",
                [
                  rma.costMinor !== null && rma.currency ? `Cost ${formatMinor(rma.costMinor, rma.currency)}` : null,
                  rma.creditMinor !== null && rma.currency ? `Credit ${formatMinor(rma.creditMinor, rma.currency)}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || "—",
              ],
            ]}
          />
        </Section>
      </div>

      {vendor && (vendor.rmaPortalUrl || vendor.rmaInstructions || vendor.supportPhone || vendor.supportEmail || vendor.accountNumber) ? (
        <Section title={`${vendor.name} RMA instructions`}>
          <DetailList
            items={[
              ["Account number", vendor.accountNumber ?? "—"],
              [
                "RMA portal",
                vendor.rmaPortalUrl ? (
                  <a
                    href={vendor.rmaPortalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    {vendor.rmaPortalUrl}
                    <ExternalLink className="size-3.5" />
                  </a>
                ) : (
                  "—"
                ),
              ],
              ["Support contact", [vendor.supportEmail, vendor.supportPhone].filter(Boolean).join(" · ") || "—"],
              ["Instructions", vendor.rmaInstructions ?? "—"],
            ]}
          />
        </Section>
      ) : null}

      <Section title="Timeline & resolution">
        <DetailList
          items={[
            ["Opened", `${formatWhen(rma.openedAt)}${rma.openedByName ? ` by ${rma.openedByName}` : ""}`],
            ["Approved", rma.approvedAt ? formatWhen(rma.approvedAt) : "—"],
            ["Shipped", rma.shippedAt ? formatWhen(rma.shippedAt) : "—"],
            ["Received by vendor", rma.vendorReceivedAt ? formatWhen(rma.vendorReceivedAt) : "—"],
            ["Return shipped", rma.returnShippedAt ? formatWhen(rma.returnShippedAt) : "—"],
            ["Closed", rma.closedAt ? `${formatWhen(rma.closedAt)}${rma.closedByName ? ` by ${rma.closedByName}` : ""}` : "—"],
            ["Resolution", rma.resolution ?? "—"],
          ]}
        />
      </Section>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Edit RMA details</DialogTitle>
          </DialogHeader>
          {editing ? (
            <EditRmaForm
              rmaId={rmaId}
              initial={{
                vendorName: rma.vendorName,
                vendorId: rma.vendorId,
                kind: rma.kind,
                status: rma.status,
                rmaNumber: rma.rmaNumber ?? "",
                reason: rma.reason,
                issueNotes: rma.issueNotes ?? "",
                warrantyCovered: rma.warrantyCovered,
                outboundCarrier: rma.outboundCarrier ?? "",
                outboundTracking: rma.outboundTracking ?? "",
                shippedDay: rma.shippedDay ?? "",
                returnCarrier: rma.returnCarrier ?? "",
                returnTracking: rma.returnTracking ?? "",
                expectedReturnDay: rma.expectedReturnDay ?? "",
                replacementSerial: rma.replacementSerial ?? "",
              }}
              onCancel={() => setEditing(false)}
              onDone={() => setEditing(false)}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={closing !== null} onOpenChange={(next) => (next ? null : setClosing(null))}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{closing === "cancelled" ? "Cancel RMA" : "Close RMA"}</DialogTitle>
          </DialogHeader>
          {closing ? (
            <CloseRmaForm
              rmaId={rmaId}
              defaultOutcome={closing}
              initialReplacementSerial={rma.replacementSerial ?? ""}
              onCancel={() => setClosing(null)}
              onDone={() => setClosing(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </Page>
  );
}
