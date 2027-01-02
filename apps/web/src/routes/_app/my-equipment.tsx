import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  ASSET_CONDITION_LABELS,
  AUDIT_RESPONSE_LABELS,
  AUDIT_SUBMIT_CHOICES,
  EQUIPMENT_REQUEST_KINDS,
  EQUIPMENT_REQUEST_KIND_LABELS,
  EQUIPMENT_REQUEST_STATUS_LABELS,
  EQUIPMENT_REQUEST_URGENCIES,
  EQUIPMENT_REQUEST_URGENCY_LABELS,
  PROBLEM_REPORT_CHANNEL_LABELS,
  formatMinor,
  readConvexError,
  type AssetCondition,
  type EquipmentRequestKind,
  type EquipmentRequestStatus,
  type EquipmentRequestUrgency,
  type ProblemReportChannel,
  type TicketingProvider,
} from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useAction, useMutation, useQuery } from "convex/react";
import { AlertTriangle, FileSignature, Laptop, Plus, RefreshCw, Wrench, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AcknowledgmentSigner } from "~/components/acknowledgment-signer";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import {
  Page,
  PageHeader,
  Section,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  formatDate,
} from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "~/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { Textarea } from "~/components/ui/textarea";

export const Route = createFileRoute("/_app/my-equipment")({
  head: () => ({ meta: [{ title: "My equipment · Nidus" }] }),
  component: MyEquipmentPage,
});

function requestTone(status: EquipmentRequestStatus) {
  if (status === "approved" || status === "fulfilled") return "good" as const;
  if (status === "rejected") return "bad" as const;
  if (status === "pending") return "warn" as const;
  return "neutral" as const;
}

function MyEquipmentPage() {
  const data = useQuery(api.selfService.myEquipment, {});
  const pendingAudits = useQuery(api.auditCampaigns.myPending, {});
  const submitAudit = useMutation(api.auditCampaigns.submitOwn);
  const submitRequest = useMutation(api.selfService.submitRequest);
  const [auditBusyId, setAuditBusyId] = useState<string | null>(null);
  const cancelRequest = useMutation(api.selfService.cancelRequest);
  const declineReceipt = useMutation(api.receipts.decline);
  const reportProblem = useAction(api.selfService.reportProblem);

  const [tab, setTab] = useState("equipment");
  const [requestOpen, setRequestOpen] = useState(false);
  const [reqKind, setReqKind] = useState<EquipmentRequestKind>("new_hardware");
  const [reqTitle, setReqTitle] = useState("");
  const [reqDetails, setReqDetails] = useState("");
  const [reqUrgency, setReqUrgency] = useState<EquipmentRequestUrgency>("normal");
  const [reqAssetId, setReqAssetId] = useState("");
  const [reqCategoryId, setReqCategoryId] = useState("");
  const [reqCatalogItemId, setReqCatalogItemId] = useState("");
  const [reqBusy, setReqBusy] = useState(false);

  const [problemAsset, setProblemAsset] = useState<{ assetId: Id<"assets">; assetTag: string; name: string } | null>(null);
  const [problemChannel, setProblemChannel] = useState<ProblemReportChannel>("repair");
  const [problemProvider, setProblemProvider] = useState<TicketingProvider | "">("");
  const [problemSummary, setProblemSummary] = useState("");
  const [problemDetails, setProblemDetails] = useState("");
  const [problemBusy, setProblemBusy] = useState(false);

  const [decliningReceipt, setDecliningReceipt] = useState<{ id: Id<"staffReceipts">; reference: string } | null>(null);
  const [declineReason, setDeclineReason] = useState("");
  const [declineBusy, setDeclineBusy] = useState(false);

  const [cancellingRequest, setCancellingRequest] = useState<{
    id: Parameters<typeof cancelRequest>[0]["requestId"];
    title: string;
  } | null>(null);

  if (data === undefined) {
    return <PageSkeleton variant="list" label="Loading your equipment…" />;
  }

  const pendingRequestCount = data.requests.filter((r) => r.status === "pending").length;
  const pendingHandoffCount = data.handoffs.acknowledgments.length + data.handoffs.receipts.length;
  const hasAnyEquipment = data.assets.length > 0 || data.loaners.length > 0 || data.stock.length > 0;
  const emptyEquipmentLabels = [
    data.assets.length === 0 ? "assets" : null,
    data.loaners.length === 0 ? "loaners" : null,
    data.stock.length === 0 ? "issued stock" : null,
  ].filter((label): label is string => label !== null);

  function openNewRequest(preset?: {
    kind: EquipmentRequestKind;
    assetId?: Id<"assets">;
    categoryId?: Id<"categories"> | null;
    catalogItemId?: Id<"catalogItems">;
    title?: string;
    details?: string;
  }) {
    setReqKind(preset?.kind ?? "new_hardware");
    setReqAssetId(preset?.assetId ?? "");
    setReqTitle(preset?.title ?? "");
    setReqDetails(preset?.details ?? "");
    setReqUrgency("normal");
    setReqCategoryId(preset?.categoryId ?? "");
    setReqCatalogItemId(preset?.catalogItemId ?? "");
    setRequestOpen(true);
  }

  const ticketingProviders = data.problemReporting.ticketingProviders;
  const ticketingAvailable = data.problemReporting.ticketingAvailable || data.problemReporting.freshdeskAvailable;
  const activeTicketingProvider =
    ticketingProviders.find((item) => item.provider === problemProvider) ?? ticketingProviders[0] ?? null;

  function openProblemDialog(target: { assetId: Id<"assets">; assetTag: string; name: string }) {
    setProblemAsset(target);
    const defaultToTicket = ticketingAvailable && !data?.problemReporting.maintenanceOn;
    setProblemChannel(defaultToTicket ? "ticket" : "repair");
    setProblemProvider(ticketingProviders[0]?.provider ?? "");
    setProblemSummary("");
    setProblemDetails("");
  }

  return (
    <Page>
      <PageHeader
        title="My equipment"
        description="Equipment you hold, pending handoffs to accept or decline, problem reports, and hardware requests."
        actions={
          <Button type="button" onClick={() => openNewRequest()}>
            <Plus />
            Request hardware
          </Button>
        }
      />

      {pendingAudits && pendingAudits.items.length > 0 ? (
        <Section
          title={`Equipment check-in requested (${pendingAudits.items.length})`}
          description="IT asked you to confirm whether you still have each item below."
        >
          <div className="flex flex-col gap-3">
            {pendingAudits.items.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium">{item.assetTag}</span>
                    <span className="text-sm font-medium">{item.assetName}</span>
                    <ToneBadge tone="warn">Due {item.dueDay}</ToneBadge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {item.campaignName}
                    {item.locationName ? ` · ${item.locationName}` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {AUDIT_SUBMIT_CHOICES.map((choice) => (
                    <Button
                      key={choice}
                      type="button"
                      size="sm"
                      variant={choice === "confirmed" ? "default" : "outline"}
                      disabled={auditBusyId === item.id}
                      onClick={() => {
                        setAuditBusyId(item.id);
                        void submitAudit({ attestationId: item.id, status: choice })
                          .then(() =>
                            toast.success(
                              choice === "confirmed" ? `Confirmed ${item.assetTag}.` : `Reported ${item.assetTag} to IT.`,
                            ),
                          )
                          .catch((e: unknown) => toast.error(readConvexError(e, "Could not submit check-in.")))
                          .finally(() => setAuditBusyId(null));
                      }}
                    >
                      {choice === "confirmed" ? "I have it" : AUDIT_RESPONSE_LABELS[choice]}
                    </Button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      {data.handoffs.receipts.length > 0 ? (
        <Section
          title={`Pending handoff receipts (${data.handoffs.receipts.length})`}
          description="Review each receipt and accept (sign) or decline it."
        >
          <div className="flex flex-col gap-3">
            {data.handoffs.receipts.map((receipt) => (
              <div key={receipt.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium">{receipt.reference}</span>
                    <ToneBadge tone="warn">Waiting for signature</ToneBadge>
                    <span className="text-xs text-muted-foreground">Requested {formatDate(receipt.requestedAt)}</span>
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {receipt.items.map((item) => item.label).join(", ")}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button asChild size="sm">
                    <Link to="/receipts/$receiptId/sign" params={{ receiptId: receipt.id }}>
                      <FileSignature />
                      Accept and sign
                    </Link>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setDecliningReceipt({ id: receipt.id, reference: receipt.reference });
                      setDeclineReason("");
                    }}
                  >
                    <X />
                    Decline
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      <AcknowledgmentSigner acknowledgments={data.handoffs.acknowledgments} />

      <StatGrid>
        <StatTile label="Assets held" value={data.assets.length} />
        <StatTile label="Issued stock" value={data.stock.length} />
        <StatTile label="Loaners" value={data.loaners.length} />
        <StatTile
          label="Waiting"
          value={pendingRequestCount + pendingHandoffCount}
          tone={pendingHandoffCount > 0 ? "warn" : undefined}
          hint={
            pendingHandoffCount > 0
              ? `${pendingHandoffCount} handoff${pendingHandoffCount === 1 ? "" : "s"} to review`
              : `${pendingRequestCount} open request${pendingRequestCount === 1 ? "" : "s"}`
          }
        />
      </StatGrid>

      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <TabsList>
          <TabsTrigger value="equipment">Equipment</TabsTrigger>
          {data.catalogItems.length > 0 ? (
            <TabsTrigger value="catalog">
              Catalog
              <Badge variant="secondary" className="ml-1 px-1.5 tabular-nums">
                {data.catalogItems.length}
              </Badge>
            </TabsTrigger>
          ) : null}
          <TabsTrigger value="requests">
            Requests
            {pendingRequestCount > 0 ? (
              <Badge variant="secondary" className="ml-1 px-1.5 tabular-nums">
                {pendingRequestCount}
              </Badge>
            ) : null}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="equipment" className="flex flex-col gap-6">
          {!hasAnyEquipment ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Laptop />
                </EmptyMedia>
                <EmptyTitle>No equipment assigned yet</EmptyTitle>
                <EmptyDescription>
                  Assets, loaner devices, and issued stock assigned to you will appear here.
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button type="button" onClick={() => openNewRequest()}>
                  <Plus />
                  Request hardware
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <>
              {data.assets.length > 0 ? (
                <Section title={`Assets (${data.assets.length})`}>
                  <TableFrame>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Asset</TableHead>
                          <TableHead>Model</TableHead>
                          <TableHead>Handoff</TableHead>
                          <TableHead>Assigned</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {data.assets.map((asset) => (
                          <TableRow key={asset.assignmentId}>
                            <TableCell>
                              <div className="font-medium">
                                {data.canReadAssets ? (
                                  <Link to="/assets/$assetId" params={{ assetId: asset.assetId }} className="hover:underline">
                                    <span className="font-mono text-xs">{asset.assetTag}</span> · {asset.name}
                                  </Link>
                                ) : (
                                  <>
                                    <span className="font-mono text-xs">{asset.assetTag}</span> · {asset.name}
                                  </>
                                )}
                              </div>
                              <div className="text-xs text-muted-foreground">
                                {[
                                  asset.categoryName,
                                  ASSET_CONDITION_LABELS[asset.condition as AssetCondition],
                                  asset.serialRaw ? `S/N ${asset.serialRaw}` : null,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </div>
                            </TableCell>
                            <TableCell className="text-sm text-muted-foreground">
                              {[asset.make, asset.model].filter(Boolean).join(" ") || "—"}
                            </TableCell>
                            <TableCell>
                              <div className="flex flex-wrap gap-1.5">
                                <ToneBadge tone={asset.handoffComplete ? "good" : "warn"}>
                                  {asset.handoffComplete ? "Accepted" : "Pending"}
                                </ToneBadge>
                                {asset.openRepairCount > 0 ? (
                                  <ToneBadge tone="bad">
                                    {asset.openRepairCount} open repair{asset.openRepairCount === 1 ? "" : "s"}
                                  </ToneBadge>
                                ) : null}
                              </div>
                            </TableCell>
                            <TableCell className="text-sm text-muted-foreground">{formatDate(asset.assignedAt)}</TableCell>
                            <TableCell className="text-right">
                              <div className="flex flex-wrap justify-end gap-2">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => openProblemDialog({ assetId: asset.assetId, assetTag: asset.assetTag, name: asset.name })}
                                >
                                  <Wrench />
                                  Report problem
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() =>
                                    openNewRequest({
                                      kind: "replacement",
                                      assetId: asset.assetId,
                                      title: `Replace ${asset.name}`,
                                    })
                                  }
                                >
                                  <RefreshCw />
                                  Replace
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </TableFrame>
                </Section>
              ) : null}

              {data.loaners.length > 0 ? (
                <Section title={`Loaners (${data.loaners.length})`}>
                  <TableFrame>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Device</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Window</TableHead>
                          <TableHead>Purpose</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {data.loaners.map((loan) => (
                          <TableRow key={loan.loanId}>
                            <TableCell>
                              <span className="font-mono text-xs">{loan.assetTag}</span> · {loan.assetName}
                            </TableCell>
                            <TableCell>
                              <ToneBadge tone={loan.overdue ? "bad" : loan.status === "checked_out" ? "info" : "neutral"}>
                                {loan.overdue ? "Overdue" : loan.status === "checked_out" ? "Checked out" : "Reserved"}
                              </ToneBadge>
                            </TableCell>
                            <TableCell className="text-sm text-muted-foreground">
                              {formatDate(loan.startAt)} – {formatDate(loan.endAt)}
                            </TableCell>
                            <TableCell className="text-sm text-muted-foreground">{loan.purpose ?? "—"}</TableCell>
                            <TableCell className="text-right">
                              {loan.status === "checked_out" ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => openProblemDialog({ assetId: loan.assetId, assetTag: loan.assetTag, name: loan.assetName })}
                                >
                                  <Wrench />
                                  Report problem
                                </Button>
                              ) : null}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </TableFrame>
                </Section>
              ) : null}

              {data.stock.length > 0 ? (
                <Section title={`Issued stock (${data.stock.length})`}>
                  <TableFrame>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Item</TableHead>
                          <TableHead>Quantity</TableHead>
                          <TableHead>Issued</TableHead>
                          <TableHead>Notes</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {data.stock.map((item) => (
                          <TableRow key={item.movementId}>
                            <TableCell>
                              <span className="font-mono text-xs">{item.sku}</span> · {item.name}
                            </TableCell>
                            <TableCell className="tabular-nums">
                              {item.quantity} {item.unit}
                            </TableCell>
                            <TableCell className="text-sm text-muted-foreground">{formatDate(item.issuedAt)}</TableCell>
                            <TableCell className="text-sm text-muted-foreground">{item.reason ?? "—"}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </TableFrame>
                </Section>
              ) : null}

              {emptyEquipmentLabels.length > 0 ? (
                <p className="text-sm text-muted-foreground">
                  No {emptyEquipmentLabels.join(" or ")} assigned to you.
                </p>
              ) : null}
            </>
          )}
        </TabsContent>

        <TabsContent value="requests">
          <Section
            title={`Hardware requests (${data.requests.length})`}
            description="Requests go straight to IT Approvals. You will be notified when IT approves, declines, or fulfills one."
            actions={
              <Button type="button" size="sm" onClick={() => openNewRequest()}>
                <Plus />
                New request
              </Button>
            }
          >
            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Request</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Submitted</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.requests.length === 0 ? (
                    <TableMessage colSpan={5}>No hardware requests yet.</TableMessage>
                  ) : (
                    data.requests.map((req) => (
                      <TableRow key={req.id}>
                        <TableCell>
                          <div className="font-medium">{req.title}</div>
                          <div className="text-xs text-muted-foreground">
                            {[
                              req.categoryName,
                              req.assetTag ? `Replacing ${req.assetTag}` : null,
                              req.urgency !== "normal" ? EQUIPMENT_REQUEST_URGENCY_LABELS[req.urgency] : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </div>
                          {req.details ? <p className="mt-1 text-xs text-muted-foreground">{req.details}</p> : null}
                          {req.decisionNote ? (
                            <p className="mt-1 text-xs text-foreground">
                              IT note{req.decidedByName ? ` (${req.decidedByName})` : ""}: {req.decisionNote}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-sm">{req.kindLabel}</TableCell>
                        <TableCell>
                          <ToneBadge tone={requestTone(req.status)}>{EQUIPMENT_REQUEST_STATUS_LABELS[req.status]}</ToneBadge>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">{formatDate(req.createdAt)}</TableCell>
                        <TableCell className="text-right">
                          {req.status === "pending" ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => setCancellingRequest({ id: req.id, title: req.title })}
                            >
                              Cancel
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
        </TabsContent>

        {data.catalogItems.length > 0 ? (
          <TabsContent value="catalog" className="flex flex-col gap-4">
            <Section
              title="Standard hardware catalog"
              description="Pre-approved equipment bundles and accessories curated by IT. Pick any item to prefill a request."
            >
              <div className="grid gap-3 sm:grid-cols-2">
                {data.catalogItems.map((item) => (
                  <div key={item.id} className="flex flex-col justify-between gap-3 rounded-lg border bg-card p-4">
                    <div className="flex flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{item.name}</span>
                        {item.departmentTag ? <ToneBadge tone="neutral">{item.departmentTag}</ToneBadge> : null}
                      </div>
                      {item.specs ? <p className="text-xs font-medium text-muted-foreground">{item.specs}</p> : null}
                      {item.description ? <p className="text-xs text-muted-foreground">{item.description}</p> : null}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                      <span className="text-xs text-muted-foreground">
                        {[
                          item.vendor,
                          item.estimatedCostMinor !== null && item.currency
                            ? `Est. ${formatMinor(item.estimatedCostMinor, item.currency)}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ") || EQUIPMENT_REQUEST_KIND_LABELS[item.kind]}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() =>
                          openNewRequest({
                            kind: item.kind,
                            categoryId: item.categoryId,
                            catalogItemId: item.id,
                            title: item.name,
                            details: item.specs ?? undefined,
                          })
                        }
                      >
                        <Plus />
                        Request
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </Section>
          </TabsContent>
        ) : null}
      </Tabs>

      {/* Request hardware dialog */}
      <Dialog open={requestOpen} onOpenChange={setRequestOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Laptop className="size-4" />
              Request hardware
            </DialogTitle>
            <DialogDescription>
              Ask IT for new equipment, a replacement device, or an accessory. Your request lands in IT Approvals.
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              setReqBusy(true);
              void submitRequest({
                kind: reqKind,
                title: reqTitle,
                urgency: reqUrgency,
                ...(reqDetails.trim() ? { details: reqDetails.trim() } : {}),
                ...(reqKind === "replacement" && reqAssetId ? { assetId: reqAssetId as Id<"assets"> } : {}),
                ...(reqCategoryId ? { categoryId: reqCategoryId as Id<"categories"> } : {}),
                ...(reqCatalogItemId ? { catalogItemId: reqCatalogItemId as Id<"catalogItems"> } : {}),
              })
                .then(() => {
                  toast.success("Request sent to IT Approvals");
                  setRequestOpen(false);
                  setTab("requests");
                })
                .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not submit request.")))
                .finally(() => setReqBusy(false));
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="req-kind">Request type</FieldLabel>
                <OptionSelect
                  id="req-kind"
                  value={reqKind}
                  onValueChange={(value) => setReqKind(value as EquipmentRequestKind)}
                  options={EQUIPMENT_REQUEST_KINDS.map((kind) => ({
                    value: kind,
                    label: EQUIPMENT_REQUEST_KIND_LABELS[kind],
                  }))}
                />
              </Field>
              {reqKind === "replacement" && data.assets.length > 0 ? (
                <Field>
                  <FieldLabel htmlFor="req-asset">Device to replace</FieldLabel>
                  <OptionSelect
                    id="req-asset"
                    value={reqAssetId}
                    onValueChange={setReqAssetId}
                    options={[
                      { value: "", label: "Not linked to a specific device" },
                      ...data.assets.map((asset) => ({
                        value: asset.assetId,
                        label: `${asset.assetTag} · ${asset.name}`,
                      })),
                    ]}
                  />
                </Field>
              ) : null}
              {data.categories.length > 0 ? (
                <Field>
                  <FieldLabel htmlFor="req-category">Category (optional)</FieldLabel>
                  <OptionSelect
                    id="req-category"
                    value={reqCategoryId}
                    onValueChange={setReqCategoryId}
                    options={[
                      { value: "", label: "Any category" },
                      ...data.categories.map((cat) => ({ value: cat.id, label: cat.name })),
                    ]}
                  />
                </Field>
              ) : null}
              <Field>
                <FieldLabel htmlFor="req-title">What do you need?</FieldLabel>
                <Input
                  id="req-title"
                  required
                  maxLength={120}
                  value={reqTitle}
                  onChange={(event) => setReqTitle(event.target.value)}
                  placeholder="e.g. USB-C dock or 27-inch monitor"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="req-urgency">Urgency</FieldLabel>
                <OptionSelect
                  id="req-urgency"
                  value={reqUrgency}
                  onValueChange={(value) => setReqUrgency(value as EquipmentRequestUrgency)}
                  options={EQUIPMENT_REQUEST_URGENCIES.map((level) => ({
                    value: level,
                    label: EQUIPMENT_REQUEST_URGENCY_LABELS[level],
                  }))}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="req-details">Details (optional)</FieldLabel>
                <Textarea
                  id="req-details"
                  rows={3}
                  maxLength={1000}
                  value={reqDetails}
                  onChange={(event) => setReqDetails(event.target.value)}
                  placeholder="Preferred model, shipping address, or why you need it."
                />
              </Field>
            </FieldGroup>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setRequestOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={reqBusy || reqTitle.trim().length < 2}>
                {reqBusy ? "Submitting…" : "Submit request"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Report a problem dialog */}
      <Dialog open={problemAsset !== null} onOpenChange={(open) => (open ? null : setProblemAsset(null))}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="size-4" />
              Report a problem
            </DialogTitle>
            <DialogDescription>
              {problemAsset ? `${problemAsset.assetTag} · ${problemAsset.name}` : ""}
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!problemAsset) return;
              setProblemBusy(true);
              void reportProblem({
                assetId: problemAsset.assetId,
                channel: problemChannel,
                ...(problemChannel !== "repair" && activeTicketingProvider
                  ? { provider: activeTicketingProvider.provider }
                  : {}),
                summary: problemSummary,
                ...(problemDetails.trim() ? { details: problemDetails.trim() } : {}),
              })
                .then((outcome) => {
                  toast.success(outcome.message);
                  setProblemAsset(null);
                })
                .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not report the problem.")))
                .finally(() => setProblemBusy(false));
            }}
          >
            <FieldGroup>
              {ticketingAvailable ? (
                <>
                  <Field>
                    <FieldLabel htmlFor="problem-channel">Send to</FieldLabel>
                    <OptionSelect
                      id="problem-channel"
                      value={problemChannel}
                      onValueChange={(value) => setProblemChannel(value as ProblemReportChannel)}
                      options={[
                        { value: "repair", label: PROBLEM_REPORT_CHANNEL_LABELS.repair },
                        {
                          value: "ticket",
                          label:
                            ticketingProviders.length === 1
                              ? `${ticketingProviders[0]!.label} ticket`
                              : PROBLEM_REPORT_CHANNEL_LABELS.ticket,
                        },
                      ]}
                    />
                    <FieldDescription>
                      {problemChannel === "repair"
                        ? "Opens a repair record on this asset and notifies IT."
                        : activeTicketingProvider
                          ? `Creates a ${activeTicketingProvider.label} ticket linked to this asset and alerts IT.`
                          : "Creates a support ticket linked to this asset and alerts IT."}
                    </FieldDescription>
                  </Field>
                  {problemChannel !== "repair" && ticketingProviders.length > 1 ? (
                    <Field>
                      <FieldLabel htmlFor="problem-provider">Ticketing system</FieldLabel>
                      <OptionSelect
                        id="problem-provider"
                        value={activeTicketingProvider?.provider ?? ""}
                        onValueChange={(value) => setProblemProvider(value as TicketingProvider)}
                        options={ticketingProviders.map((item) => ({ value: item.provider, label: item.label }))}
                      />
                    </Field>
                  ) : null}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  This opens a repair record on the asset and notifies IT.
                </p>
              )}
              <Field>
                <FieldLabel htmlFor="problem-summary">What is wrong?</FieldLabel>
                <Input
                  id="problem-summary"
                  required
                  maxLength={160}
                  value={problemSummary}
                  onChange={(event) => setProblemSummary(event.target.value)}
                  placeholder="e.g. Battery drains in an hour, cracked screen"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="problem-details">Details (optional)</FieldLabel>
                <Textarea
                  id="problem-details"
                  rows={3}
                  maxLength={1000}
                  value={problemDetails}
                  onChange={(event) => setProblemDetails(event.target.value)}
                  placeholder="When it started, error messages, or where IT can reach you."
                />
              </Field>
            </FieldGroup>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setProblemAsset(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={problemBusy || problemSummary.trim().length < 3}>
                {problemBusy ? "Sending…" : "Report problem"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Cancel hardware request confirmation */}
      <ConfirmDialog
        open={cancellingRequest !== null}
        onOpenChange={(open) => {
          if (!open) setCancellingRequest(null);
        }}
        title="Cancel hardware request?"
        description={
          cancellingRequest
            ? `Cancel “${cancellingRequest.title}”? You can submit a new request later if you still need it.`
            : undefined
        }
        confirmLabel="Cancel request"
        cancelLabel="Keep request"
        destructive
        onConfirm={async () => {
          if (!cancellingRequest) return;
          try {
            await cancelRequest({ requestId: cancellingRequest.id });
            toast.success("Request cancelled");
            setCancellingRequest(null);
          } catch (caught: unknown) {
            toast.error(readConvexError(caught, "Could not cancel request."));
            return false;
          }
        }}
      />

      {/* Decline receipt dialog */}
      <Dialog open={decliningReceipt !== null} onOpenChange={(open) => (open ? null : setDecliningReceipt(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Decline receipt {decliningReceipt?.reference ?? ""}</DialogTitle>
            <DialogDescription>Let IT know what is wrong or missing on this handoff.</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!decliningReceipt) return;
              setDeclineBusy(true);
              void declineReceipt({
                receiptId: decliningReceipt.id,
                ...(declineReason.trim() ? { reason: declineReason.trim() } : {}),
              })
                .then(() => {
                  toast.success("Receipt declined");
                  setDecliningReceipt(null);
                })
                .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not decline receipt.")))
                .finally(() => setDeclineBusy(false));
            }}
          >
            <Field>
              <FieldLabel htmlFor="decline-reason">Reason (optional)</FieldLabel>
              <Input
                id="decline-reason"
                maxLength={300}
                value={declineReason}
                onChange={(event) => setDeclineReason(event.target.value)}
                placeholder="e.g. Wrong serial number or haven't received it yet"
              />
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setDecliningReceipt(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive" disabled={declineBusy}>
                {declineBusy ? "Declining…" : "Decline handoff"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
