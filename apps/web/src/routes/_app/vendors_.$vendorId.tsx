import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  CONTRACT_KIND_LABELS,
  DISPOSAL_METHOD_LABELS,
  MAINTENANCE_KIND_LABELS,
  PURCHASE_STATUS,
  RMA_KIND_LABELS,
  RMA_STATUS_LABELS,
  VENDOR_KIND_LABELS,
  formatMinor,
  isRmaOpen,
  readConvexError,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { Archive, ArchiveRestore, ExternalLink, PackageCheck, Pencil } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import {
  DetailList,
  Page,
  PageHeader,
  Section,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  clickableRow,
  formatDate,
  formatWhen,
} from "~/components/page-kit";
import { formatDay } from "~/components/projects-kit";
import { RMA_STATUS_TONES, StartRmaForm } from "~/components/rma-form";
import { AssetStatusBadge, ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { VendorForm, type VendorDraft } from "~/components/vendor-picker";
import { CONTRACT_STATE_TONES } from "./contracts";

export const Route = createFileRoute("/_app/vendors_/$vendorId")({
  head: () => ({ meta: [{ title: "Vendor · Nidus" }] }),
  component: VendorPage,
});

function VendorPage() {
  const { vendorId } = Route.useParams();
  return <VendorDetail key={vendorId} vendorId={vendorId as Id<"vendors">} />;
}

function ExternalUrl({ href, label }: { href: string; label?: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-primary hover:underline"
    >
      {label ?? href.replace(/^https?:\/\//, "").replace(/\/$/, "")}
      <ExternalLink className="size-3.5" />
    </a>
  );
}

function VendorDetail({ vendorId }: { vendorId: Id<"vendors"> }) {
  const navigate = useNavigate();
  const data = useQuery(api.vendors.get, { vendorId });
  const setArchived = useMutation(api.vendors.setArchived);
  const [editing, setEditing] = useState(false);
  const [startingRma, setStartingRma] = useState(false);

  if (data === undefined) return <PageSkeleton variant="detail" label="Loading vendor…" />;

  const {
    vendor,
    spendByCurrency,
    assets,
    purchaseOrders,
    invoices,
    contracts,
    licenses,
    repairs,
    disposals,
    rmas,
    canManage,
    canOpenRma,
    modules,
  } = data;

  const openRmas = rmas.filter((r) => isRmaOpen(r.status));
  const overdueRmas = openRmas.filter((r) => r.overdue);
  const draft: VendorDraft = {
    name: vendor.name,
    kind: vendor.kind,
    aliasesText: vendor.aliases.join(", "),
    website: vendor.website ?? "",
    supportUrl: vendor.supportUrl ?? "",
    accountNumber: vendor.accountNumber ?? "",
    contactName: vendor.contactName ?? "",
    contactEmail: vendor.contactEmail ?? "",
    contactPhone: vendor.contactPhone ?? "",
    supportEmail: vendor.supportEmail ?? "",
    supportPhone: vendor.supportPhone ?? "",
    paymentTerms: vendor.paymentTerms ?? "",
    rmaPortalUrl: vendor.rmaPortalUrl ?? "",
    rmaInstructions: vendor.rmaInstructions ?? "",
    notes: vendor.notes ?? "",
  };

  const defaultTab = modules.maintenance && openRmas.length > 0 ? "rmas" : "assets";

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="vendors" to="/vendors" className="hover:text-foreground hover:underline">
            Vendors
          </Link>,
          vendor.name,
        ]}
        title={vendor.name}
        description={[VENDOR_KIND_LABELS[vendor.kind], vendor.accountNumber ? `Account ${vendor.accountNumber}` : null, vendor.paymentTerms].filter(Boolean).join(" · ")}
        actions={
          <>
            {canOpenRma && !vendor.isArchived ? (
              <Button type="button" onClick={() => setStartingRma(true)}>
                <PackageCheck />
                Start RMA
              </Button>
            ) : null}
            {canManage ? (
              <>
                <Button type="button" variant="outline" onClick={() => setEditing(true)}>
                  <Pencil />
                  Edit
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    void setArchived({ vendorId, isArchived: !vendor.isArchived })
                      .then(() => toast.success(vendor.isArchived ? "Vendor restored." : "Vendor archived."))
                      .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not update vendor.")))
                  }
                >
                  {vendor.isArchived ? <ArchiveRestore /> : <Archive />}
                  {vendor.isArchived ? "Restore" : "Archive"}
                </Button>
              </>
            ) : null}
          </>
        }
      />

      <StatGrid>
        <StatTile label="Assets" value={assets.length} />
        <StatTile
          label="Open RMAs"
          value={openRmas.length}
          tone={overdueRmas.length > 0 ? "bad" : openRmas.length > 0 ? "warn" : undefined}
          hint={overdueRmas.length > 0 ? `${overdueRmas.length} overdue` : undefined}
        />
        <StatTile
          label="Contracts & licenses"
          value={contracts.filter((c) => !c.isArchived).length + licenses.filter((l) => !l.isArchived).length}
        />
        <StatTile label="Orders & invoices" value={purchaseOrders.length + invoices.length} />
      </StatGrid>

      <Section title="Contact & RMA policy">
        <DetailList
          items={[
            ["Type", VENDOR_KIND_LABELS[vendor.kind]],
            ["Account number", vendor.accountNumber ?? "—"],
            ["Payment terms", vendor.paymentTerms ?? "—"],
            ["Alternate names", vendor.aliases.length > 0 ? vendor.aliases.join(", ") : "—"],
            ["Website", vendor.website ? <ExternalUrl href={vendor.website} /> : "—"],
            ["Support portal", vendor.supportUrl ? <ExternalUrl href={vendor.supportUrl} /> : "—"],
            ["RMA portal", vendor.rmaPortalUrl ? <ExternalUrl href={vendor.rmaPortalUrl} /> : "—"],
            [
              "Account rep",
              [vendor.contactName, vendor.contactEmail, vendor.contactPhone].filter(Boolean).join(" · ") || "—",
            ],
            [
              "Support contact",
              [vendor.supportEmail, vendor.supportPhone].filter(Boolean).join(" · ") || "—",
            ],
            ["RMA instructions", vendor.rmaInstructions ?? "—"],
            ["Notes", vendor.notes ?? "—"],
          ]}
        />
      </Section>

      {spendByCurrency.length > 0 ? (
        <Section
          title="Spend summary"
          description="Totals stay strictly separated by currency across records visible to you."
        >
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Currency</TableHead>
                  <TableHead className="text-right">Invoices</TableHead>
                  <TableHead className="text-right">Purchase orders</TableHead>
                  <TableHead className="text-right">Contracts / yr</TableHead>
                  <TableHead className="text-right">Licenses / yr</TableHead>
                  <TableHead className="text-right">Repairs & RMAs</TableHead>
                  <TableHead className="text-right">RMA credits</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {spendByCurrency.map((row) => (
                  <TableRow key={row.currency}>
                    <TableCell className="font-mono font-medium">{row.currency}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.invoiceMinor > 0 ? formatMinor(row.invoiceMinor, row.currency) : "—"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.purchaseOrderMinor > 0 ? formatMinor(row.purchaseOrderMinor, row.currency) : "—"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.annualContractMinor > 0 ? formatMinor(row.annualContractMinor, row.currency) : "—"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.annualLicenseMinor > 0 ? formatMinor(row.annualLicenseMinor, row.currency) : "—"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.repairAndRmaMinor > 0 ? formatMinor(row.repairAndRmaMinor, row.currency) : "—"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.rmaCreditMinor > 0 ? formatMinor(row.rmaCreditMinor, row.currency) : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableFrame>
        </Section>
      ) : null}

      <Tabs defaultValue={defaultTab} className="flex flex-col gap-4">
        <TabsList className="flex h-auto flex-wrap justify-start">
          <TabsTrigger value="assets">Assets ({assets.length})</TabsTrigger>
          {modules.maintenance ? <TabsTrigger value="rmas">RMAs ({rmas.length})</TabsTrigger> : null}
          {modules.invoices ? <TabsTrigger value="orders">POs ({purchaseOrders.length})</TabsTrigger> : null}
          {modules.invoices ? <TabsTrigger value="invoices">Invoices ({invoices.length})</TabsTrigger> : null}
          {modules.contracts ? <TabsTrigger value="contracts">Contracts ({contracts.length})</TabsTrigger> : null}
          {modules.licenses ? <TabsTrigger value="licenses">Licenses ({licenses.length})</TabsTrigger> : null}
          {modules.maintenance ? (
            <TabsTrigger value="repairs">Repairs & disposals ({repairs.length + disposals.length})</TabsTrigger>
          ) : null}
        </TabsList>

        <TabsContent value="assets">
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Asset</TableHead>
                  <TableHead className="hidden sm:table-cell">Model</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden md:table-cell">Warranty</TableHead>
                  <TableHead className="hidden text-right md:table-cell">Cost</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {assets.length === 0 ? (
                  <TableMessage colSpan={5}>No active assets linked to this vendor.</TableMessage>
                ) : (
                  assets.map((asset) => (
                    <TableRow
                      key={asset.id}
                      {...clickableRow(() => void navigate({ to: "/assets/$assetId", params: { assetId: asset.id } }), `Open ${asset.assetTag}`)}
                    >
                      <TableCell>
                        <Link to="/assets/$assetId" params={{ assetId: asset.id }} className="font-mono text-sm font-medium text-primary hover:underline">
                          {asset.assetTag}
                        </Link>
                        <div className="text-xs text-muted-foreground">{asset.name}</div>
                      </TableCell>
                      <TableCell className="hidden text-sm sm:table-cell">{[asset.make, asset.model].filter(Boolean).join(" ") || "—"}</TableCell>
                      <TableCell>
                        <AssetStatusBadge status={asset.status} />
                      </TableCell>
                      <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                        {asset.warrantyExpiresAt ? formatDate(asset.warrantyExpiresAt) : "—"}
                      </TableCell>
                      <TableCell className="hidden text-right tabular-nums md:table-cell">
                        {asset.purchaseCostMinor !== null && asset.purchaseCurrency
                          ? formatMinor(asset.purchaseCostMinor, asset.purchaseCurrency)
                          : "—"}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </TabsContent>

        {modules.maintenance ? (
          <TabsContent value="rmas">
            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Asset</TableHead>
                    <TableHead>RMA & reason</TableHead>
                    <TableHead>Stage</TableHead>
                    <TableHead className="hidden md:table-cell">Expected return</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rmas.length === 0 ? (
                    <TableMessage colSpan={4}>No RMAs recorded for this vendor.</TableMessage>
                  ) : (
                    rmas.map((rma) => (
                      <TableRow
                        key={rma.id}
                        {...clickableRow(() => void navigate({ to: "/repairs/rmas/$rmaId", params: { rmaId: rma.id } }), `Open RMA ${rma.rmaNumber ?? rma.reason}`)}
                      >
                        <TableCell>
                          <div className="font-mono text-sm font-medium">{rma.assetTag}</div>
                          <div className="text-xs text-muted-foreground">{rma.assetName}</div>
                        </TableCell>
                        <TableCell>
                          <div className="font-medium">{rma.reason}</div>
                          <div className="text-xs text-muted-foreground">
                            {[rma.rmaNumber, RMA_KIND_LABELS[rma.kind]].filter(Boolean).join(" · ")}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1.5">
                            <ToneBadge tone={RMA_STATUS_TONES[rma.status]}>{RMA_STATUS_LABELS[rma.status]}</ToneBadge>
                            {rma.overdue ? <ToneBadge tone="bad">Overdue</ToneBadge> : null}
                          </div>
                        </TableCell>
                        <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                          {rma.expectedReturnDay ? formatDay(rma.expectedReturnDay) : "—"}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </TableFrame>
          </TabsContent>
        ) : null}

        {modules.invoices ? (
          <TabsContent value="orders">
            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>PO number</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="hidden sm:table-cell">Expected</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {purchaseOrders.length === 0 ? (
                    <TableMessage colSpan={4}>No purchase orders for this vendor.</TableMessage>
                  ) : (
                    purchaseOrders.map((po) => (
                      <TableRow
                        key={po.id}
                        {...clickableRow(() => void navigate({ to: "/purchase-orders", search: { order: po.id } }), `Open PO ${po.number}`)}
                      >
                        <TableCell className="font-mono font-medium">{po.number}</TableCell>
                        <TableCell>
                          <ToneBadge tone={po.status === "received" ? "good" : po.status === "cancelled" ? "muted" : "info"}>
                            {PURCHASE_STATUS[po.status]}
                          </ToneBadge>
                        </TableCell>
                        <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">{formatDay(po.expectedDay)}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatMinor(po.totalMinor, po.currency)}</TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </TableFrame>
          </TabsContent>
        ) : null}

        {modules.invoices ? (
          <TabsContent value="invoices">
            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Invoice</TableHead>
                    <TableHead className="hidden sm:table-cell">Date</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {invoices.length === 0 ? (
                    <TableMessage colSpan={3}>No invoices for this vendor.</TableMessage>
                  ) : (
                    invoices.map((inv) => (
                      <TableRow
                        key={inv.id}
                        {...clickableRow(() => void navigate({ to: "/invoices/$invoiceId", params: { invoiceId: inv.id } }), `Open ${inv.invoiceNumber ?? inv.fileName}`)}
                      >
                        <TableCell>
                          <div className="font-medium">{inv.invoiceNumber ?? inv.fileName}</div>
                          {inv.invoiceNumber ? <div className="text-xs text-muted-foreground">{inv.fileName}</div> : null}
                        </TableCell>
                        <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">
                          {inv.invoiceDate ? formatDate(inv.invoiceDate) : formatWhen(inv.createdAt)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {inv.amountMinor !== null && inv.currency ? formatMinor(inv.amountMinor, inv.currency) : "—"}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </TableFrame>
          </TabsContent>
        ) : null}

        {modules.contracts ? (
          <TabsContent value="contracts">
            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Contract</TableHead>
                    <TableHead className="hidden sm:table-cell">Type</TableHead>
                    <TableHead>Ends</TableHead>
                    <TableHead className="text-right">Annual cost</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {contracts.length === 0 ? (
                    <TableMessage colSpan={4}>No contracts for this vendor.</TableMessage>
                  ) : (
                    contracts.map((contract) => (
                      <TableRow
                        key={contract.id}
                        {...clickableRow(() => void navigate({ to: "/contracts/$contractId", params: { contractId: contract.id } }), `Open ${contract.name}`)}
                      >
                        <TableCell>
                          <div className="font-medium">{contract.name}</div>
                          {contract.reference ? <div className="text-xs text-muted-foreground">{contract.reference}</div> : null}
                        </TableCell>
                        <TableCell className="hidden text-sm sm:table-cell">{CONTRACT_KIND_LABELS[contract.kind]}</TableCell>
                        <TableCell>
                          <ToneBadge tone={CONTRACT_STATE_TONES[contract.state]}>
                            {contract.endDay ? formatDay(contract.endDay) : "No end date"}
                          </ToneBadge>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {contract.currency && contract.annualCostMinor > 0
                            ? formatMinor(contract.annualCostMinor, contract.currency)
                            : "—"}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </TableFrame>
          </TabsContent>
        ) : null}

        {modules.licenses ? (
          <TabsContent value="licenses">
            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>License</TableHead>
                    <TableHead className="hidden sm:table-cell">Seats</TableHead>
                    <TableHead>Renews</TableHead>
                    <TableHead className="text-right">Annual cost</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {licenses.length === 0 ? (
                    <TableMessage colSpan={4}>No software licenses for this vendor.</TableMessage>
                  ) : (
                    licenses.map((license) => (
                      <TableRow
                        key={license.id}
                        {...clickableRow(() => void navigate({ to: "/licenses/$licenseId", params: { licenseId: license.id } }), `Open ${license.name}`)}
                      >
                        <TableCell className="font-medium">{license.name}</TableCell>
                        <TableCell className="hidden text-sm tabular-nums sm:table-cell">
                          {license.seats !== null ? `${license.seatsUsed} / ${license.seats}` : `${license.seatsUsed} (unlimited)`}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {license.renewalDay ? formatDay(license.renewalDay) : "—"}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {license.currency && license.annualCostMinor > 0
                            ? formatMinor(license.annualCostMinor, license.currency)
                            : "—"}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </TableFrame>
          </TabsContent>
        ) : null}

        {modules.maintenance ? (
          <TabsContent value="repairs">
            <div className="flex flex-col gap-6">
              <Section title="Repairs and services">
                <TableFrame>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Asset</TableHead>
                        <TableHead>Work</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Cost</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {repairs.length === 0 ? (
                        <TableMessage colSpan={4}>No repairs recorded for this vendor.</TableMessage>
                      ) : (
                        repairs.map((record) => (
                          <TableRow key={record.id}>
                            <TableCell>
                              <Link to="/assets/$assetId" params={{ assetId: record.assetId }} className="font-mono text-sm text-primary hover:underline">
                                {record.assetTag}
                              </Link>
                              <div className="text-xs text-muted-foreground">{record.assetName}</div>
                            </TableCell>
                            <TableCell>
                              <div className="font-medium">{record.title}</div>
                              <div className="text-xs text-muted-foreground">
                                {MAINTENANCE_KIND_LABELS[record.kind]} · {formatWhen(record.openedAt)}
                              </div>
                            </TableCell>
                            <TableCell>
                              <ToneBadge tone={record.status === "open" ? "warn" : record.status === "done" ? "good" : "muted"}>
                                {record.status === "open" ? "Open" : record.status === "done" ? "Done" : "Cancelled"}
                              </ToneBadge>
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {record.costMinor !== null && record.currency ? formatMinor(record.costMinor, record.currency) : "—"}
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </TableFrame>
              </Section>
              {disposals.length > 0 ? (
                <Section title="Disposals">
                  <TableFrame>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Asset</TableHead>
                          <TableHead>Date</TableHead>
                          <TableHead>Method</TableHead>
                          <TableHead className="text-right">Proceeds</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {disposals.map((row) => (
                          <TableRow key={row.id}>
                            <TableCell>
                              <Link to="/assets/$assetId" params={{ assetId: row.assetId }} className="font-mono text-sm text-primary hover:underline">
                                {row.assetTag}
                              </Link>
                              <div className="text-xs text-muted-foreground">{row.assetName}</div>
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">{formatDay(row.disposedDay)}</TableCell>
                            <TableCell>{DISPOSAL_METHOD_LABELS[row.method]}</TableCell>
                            <TableCell className="text-right tabular-nums">
                              {row.proceedsMinor !== null && row.currency ? formatMinor(row.proceedsMinor, row.currency) : "—"}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </TableFrame>
                </Section>
              ) : null}
            </div>
          </TabsContent>
        ) : null}
      </Tabs>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Edit vendor</DialogTitle>
          </DialogHeader>
          {editing ? <VendorForm vendorId={vendorId} initial={draft} onDone={() => setEditing(false)} /> : null}
        </DialogContent>
      </Dialog>

      <Dialog open={startingRma} onOpenChange={setStartingRma}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Start an RMA with {vendor.name}</DialogTitle>
            <DialogDescription>Track the return authorization, shipment tracking, and replacement unit serial.</DialogDescription>
          </DialogHeader>
          {startingRma ? (
            <StartRmaForm
              initialVendorId={vendor.id}
              initialVendorName={vendor.name}
              onCancel={() => setStartingRma(false)}
              onDone={(rmaId) => {
                setStartingRma(false);
                void navigate({ to: "/repairs/rmas/$rmaId", params: { rmaId } });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </Page>
  );
}
