import { RecordFields } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import {
  ASSET_CONDITIONS,
  ASSET_CONDITION_LABELS,
  DEPRECIATION_METHOD_LABELS,
  assetLabelPayload,
  type EmailDeliveryStatus,
  EXTERNAL_SOURCE_LABELS,
  type ExternalSource,
  RELIABILITY_QUALIFYING_THRESHOLD,
  RELIABILITY_STATUS_LABELS,
  RELIABILITY_WINDOW_DAYS,
  TICKET_CLASSIFICATION_LABELS,
  WARRANTY_SOURCE_LABELS,
  formatMinor,
  readConvexError,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useAction, useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { BlockSkeleton, PageSkeleton, TableBlockSkeleton, TableSkeleton } from "~/components/loading";
import { AcknowledgmentSigner } from "~/components/acknowledgment-signer";
import { AssetInvoices } from "~/components/asset-invoices";
import { RecordProjects } from "~/components/record-projects";
import { AssetPhotos } from "~/components/asset-photos";
import { AssetEditForm } from "~/components/asset-edit-form";
import { AssetSupportActions } from "~/components/asset-support-actions";
import { TicketSummaryPanel } from "~/components/ticket-summary-panel";
import { extraFieldRows } from "~/components/extra-fields-editor";
import { EditAssetTagDialog } from "~/components/edit-asset-tag-dialog";
import { LinkAssetInventoryDialog } from "~/components/link-asset-inventory-dialog";
import { OptionSelect } from "~/components/option-select";
import { NoAccountBadge, PersonPicker, type PickedPerson } from "~/components/person-picker";
import { AssetTransferForm } from "~/components/asset-transfer-form";
import { LocationPicker } from "~/components/catalog-pickers";
import { PrintLabelButton } from "~/components/print-label";
import { ScanLabel } from "~/components/scan-label";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Archive, ArchiveRestore, ExternalLink, MoreHorizontal, Package, Pencil, ShieldCheck, Tag, Trash2 } from "lucide-react";
import { Initials } from "~/components/initials";
import {
  DetailList,
  Page,
  PageHeader,
  Section,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  formatDate,
} from "~/components/page-kit";
import { AssetStatusBadge, ToneBadge } from "~/components/status-badges";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { AssetCoverage } from "~/components/asset-coverage";
import { AssetPostureTab, AssetTcoSection } from "~/components/asset-posture-tco";
import { AssetRelationsAndComponents } from "~/components/asset-relations-components";
import { LeaseReturn } from "~/components/lease-return";
import { AssetMaintenance } from "~/components/asset-maintenance";
import { formatDay, shiftDay, todayDay } from "~/components/projects-kit";
import { useFeature } from "~/lib/features";
import { formatTicketRef } from "~/lib/ticketing";

export const Route = createFileRoute("/_app/assets/$assetId")({
  component: AssetDetailPage,
});

const EMAIL_LABELS: Record<EmailDeliveryStatus, string> = {
  queued: "Email is queued",
  sent: "Acknowledgment email was sent",
  failed: "Acknowledgment email failed",
  not_configured: "Email was not sent. Set ITAM_EMAIL_API_KEY and ITAM_EMAIL_FROM on Convex.",
  no_address: "This person has no email address. They can sign in the app.",
  skipped: "Email was not sent.",
};

type DeviceLink =
  | { state: "hidden" }
  | { state: "ready"; url: string }
  | { state: "unavailable"; reason: string };

/** Renders an MDM/RMM device link as a DropdownMenuItem, or explains why it cannot open. */
function DeviceLinkMenuItem({ link, label }: { link: DeviceLink | undefined; label: string }) {
  if (link?.state === "ready") {
    return (
      <DropdownMenuItem asChild>
        <a href={link.url} target="_blank" rel="noopener noreferrer">
          <ExternalLink />
          {label}
        </a>
      </DropdownMenuItem>
    );
  }
  if (link?.state === "unavailable") {
    return (
      <DropdownMenuItem disabled title={link.reason}>
        <ExternalLink />
        {label}
      </DropdownMenuItem>
    );
  }
  return null;
}

function hasVisibleDeviceLink(link: DeviceLink | undefined) {
  return link?.state === "ready" || link?.state === "unavailable";
}

function AssetDetailPage() {
  const { assetId } = Route.useParams();
  return <AssetDetailContent key={assetId} assetId={assetId} />;
}

function AssetDetailContent({ assetId }: { assetId: string }) {
  const access = useMyAccess();
  // While a delete is in flight, stop reading the asset so its removal does
  // not surface as a "not found" error before we navigate away.
  const [deleting, setDeleting] = useState(false);
  const [editingTag, setEditingTag] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);
  const [linkingInventory, setLinkingInventory] = useState(false);
  const [tab, setTab] = useState("overview");
  const assetArgs = deleting ? "skip" : { assetId: assetId as never };
  const canAssign = access?.permissions.includes("assets.assign") ?? false;
  const asset = useQuery(api.assets.get, assetArgs);
  // Category field labels, so details show "Screen size" rather than its key.
  const assetCategory = useQuery(
    api.categories.get,
    asset && asset.customFields.length > 0 ? { categoryId: asset.categoryId } : "skip",
  );
  const history = useQuery(api.custody.assignmentsForAsset, assetArgs);
  const suggestion = useQuery(
    api.custody.intuneSuggestion,
    asset && !deleting && !asset.isArchived && asset.status !== "assigned" && !asset.scheduledCheckout && canAssign
      ? { assetId: asset.id }
      : "skip",
  );
  const intuneLink = useQuery(api.discovery.intuneDeviceLink, assetArgs);
  const dattoLink = useQuery(api.discovery.dattoDeviceLink, assetArgs);
  const dattoRemote = useQuery(api.discovery.dattoWebRemoteLink, assetArgs);
  const warrantyCapability = useQuery(api.warranty.assetCapability, assetArgs);
  const checkWarranty = useAction(api.warranty.checkAsset);
  const [checkingWarranty, setCheckingWarranty] = useState(false);
  const pending = useQuery(
    api.custody.pendingAcknowledgments,
    access?.permissions.includes("acknowledgments.respond") ? {} : "skip",
  );
  const myReceipts = useQuery(
    api.receipts.listMine,
    access?.permissions.includes("acknowledgments.respond") ? {} : "skip",
  );
  const assign = useMutation(api.custody.assign);
  const assignToLocation = useMutation(api.custody.assignToLocation);
  const returnToStock = useMutation(api.custody.returnToStock);
  const scheduleCheckout = useMutation(api.scheduledCheckouts.create);
  const rescheduleCheckout = useMutation(api.scheduledCheckouts.reschedule);
  const cancelScheduled = useMutation(api.scheduledCheckouts.cancel);
  const completeScheduledNow = useMutation(api.scheduledCheckouts.completeNow);
  // Assign to a person (default) or to a place, such as a conference-room display.
  const [assignMode, setAssignMode] = useState<"person" | "location">("person");
  const [holderLocationId, setHolderLocationId] = useState("");
  const locationChoices = useQuery(api.locations.list, assignMode === "location" ? {} : "skip");
  const [assignee, setAssignee] = useState<PickedPerson | null>(null);
  const [touchedAssignee, setTouchedAssignee] = useState(false);
  const [startDay, setStartDay] = useState("");
  const [rescheduling, setRescheduling] = useState(false);
  const [rescheduleDay, setRescheduleDay] = useState("");
  const [requestReceipt, setRequestReceipt] = useState(false);
  const [receiptHere, setReceiptHere] = useState(false);
  const [returnCondition, setReturnCondition] = useState<(typeof ASSET_CONDITIONS)[number]>("good");
  const [sendCheckinEmail, setSendCheckinEmail] = useState(false);
  const canTransfer = access?.permissions.includes("assets.write") ?? false;
  const canRecordPhotos = (access?.permissions ?? []).some((permission) =>
    ["assets.write", "inventory.write", "assets.assign"].includes(permission),
  );
  const canReadSupport = access?.permissions.includes("support.read") ?? false;
  const maintenanceOn = useFeature("maintenance");
  const canWriteSupport = access?.permissions.includes("support.write") ?? false;
  const support = useQuery(
    api.support.forAsset,
    asset && canReadSupport && !deleting ? { assetId: asset.id } : "skip",
  );
  const unlinkTicketAsset = useMutation(api.support.unlinkAsset);
  const [unlinkTarget, setUnlinkTarget] = useState<{ linkId: Parameters<typeof unlinkTicketAsset>[0]["linkId"]; ticketRef: string } | null>(null);
  const canDelete = access?.permissions.includes("assets.archive") ?? false;
  const purge = useMutation(api.assets.purge);
  const archive = useMutation(api.assets.archive);
  const restore = useMutation(api.assets.restore);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const navigate = useNavigate();

  const suggested = suggestion?.suggestion ?? null;
  useEffect(() => {
    if (touchedAssignee || !suggested) return;
    const displayName = suggested.displayName ?? suggested.userPrincipalName ?? "Intune user";
    if (suggested.userId) {
      setAssignee({ key: `u:${suggested.userId}`, kind: "account", userId: suggested.userId, personId: null, displayName });
    } else if (suggested.personId) {
      setAssignee({ key: `p:${suggested.personId}`, kind: "directory", userId: null, personId: suggested.personId, displayName });
    }
  }, [suggested?.userId, suggested?.personId, suggested?.displayName, suggested?.userPrincipalName, touchedAssignee]);

  if (deleting) {
    return <p className="text-sm text-muted-foreground">Deleting asset…</p>;
  }
  if (asset === undefined) {
    return <PageSkeleton variant="detail" label="Loading asset…" />;
  }
  if (asset === null) {
    return <p className="text-sm text-muted-foreground">This asset was not found in your company.</p>;
  }

  const active = history?.assignments.find((row) => row.status === "active") ?? null;
  const scheduled = asset.scheduledCheckout ?? null;
  const minStartDay = shiftDay(todayDay(), 1);
  // An asset on a pending receipt is signed for there, so the one-asset signer stays hidden.
  const onPendingReceipt = new Set<string>(myReceipts?.pendingAssignmentIds ?? []);
  const mine = (pending?.acknowledgments ?? []).filter(
    (row) => row.assetId === asset.id && !onPendingReceipt.has(row.assignmentId),
  );
  const suggestedKey = suggested?.userId ? `u:${suggested.userId}` : suggested?.personId ? `p:${suggested.personId}` : null;
  const confirmsSuggestion = Boolean(suggestedKey && assignee?.key === suggestedKey);
  const assigned = asset.status === "assigned" || active !== null;
  const heldForLater = scheduled !== null;
  const warrantyDays = asset.warrantyExpiresAt ? Math.ceil((asset.warrantyExpiresAt - Date.now()) / 86_400_000) : null;
  const openReviews = support?.reviews.filter((review) => review.status === "open").length ?? 0;

  function archiveAsset() {
    void archive({ assetId: asset!.id })
      .then(() =>
        toast.success(`${asset!.assetTag} archived`, {
          action: {
            label: "Undo",
            onClick: () => {
              void restore({ assetId: asset!.id })
                .then(() => toast.success(`${asset!.assetTag} restored`))
                .catch((error: unknown) => toast.error(readConvexError(error, "Restore failed.")));
            },
          },
        }),
      )
      .catch((error: unknown) => toast.error(readConvexError(error, "Archive failed.")));
  }

  const hasEditMenuItems = canTransfer && !asset.isArchived;
  const hasWarrantyMenuItem =
    !asset.isArchived &&
    Boolean(
      warrantyCapability &&
        ((canTransfer && (warrantyCapability.state === "ready" || warrantyCapability.state === "unavailable")) ||
          (warrantyCapability.lookupUrl && warrantyCapability.lookupLabel)),
    );
  const hasExternalMenuItems =
    hasVisibleDeviceLink(intuneLink) ||
    hasVisibleDeviceLink(dattoLink) ||
    hasVisibleDeviceLink(dattoRemote) ||
    hasWarrantyMenuItem;
  const hasDestructiveMenuItems = canDelete;
  const showOverflowMenu = hasEditMenuItems || hasExternalMenuItems || hasDestructiveMenuItems;

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link to="/assets" className="hover:text-foreground hover:underline">
            Assets
          </Link>,
          <span className="font-mono">{asset.assetTag}</span>,
        ]}
        title={asset.name}
        description={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <AssetStatusBadge status={asset.status} archived={asset.isArchived} />
            <ToneBadge tone={asset.condition === "damaged" || asset.condition === "poor" ? "warn" : "neutral"}>
              {asset.conditionLabel}
            </ToneBadge>
            {active ? (
              <ToneBadge tone={active.handoffComplete ? "good" : "warn"}>
                {active.handoffComplete ? "Handoff signed" : "Acknowledgment pending"}
              </ToneBadge>
            ) : scheduled ? (
              <ToneBadge tone="warn">
                Held for {scheduled.assigneeName} · {formatDay(scheduled.startDay)}
              </ToneBadge>
            ) : null}
            {asset.sourceAbsentSince ? <ToneBadge tone="warn">Missing from source</ToneBadge> : null}
            {openReviews > 0 ? <ToneBadge tone="bad">Replacement review open</ToneBadge> : null}
            <span className="text-muted-foreground">
              {[asset.make, asset.model].filter(Boolean).join(" ") || asset.categoryName}
            </span>
          </span>
        }
        actions={
          <>
            {canTransfer && !asset.isArchived ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setTab("overview");
                  setEditingDetails(true);
                }}
              >
                <Pencil />
                Edit
              </Button>
            ) : null}
            <PrintLabelButton labels={[{ payload: assetLabelPayload(asset.assetTag), name: asset.name }]} />
            {canDelete && asset.isArchived ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  void restore({ assetId: asset.id })
                    .then(() => toast.success(`${asset.assetTag} restored`))
                    .catch((error: unknown) => toast.error(readConvexError(error, "Restore failed.")));
                }}
              >
                <ArchiveRestore />
                Restore
              </Button>
            ) : null}
            {showOverflowMenu ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="icon" aria-label="More actions">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {hasEditMenuItems ? (
                    <>
                      <DropdownMenuItem onSelect={() => setEditingTag(true)}>
                        <Tag />
                        Edit tag
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setLinkingInventory(true)}>
                        <Package />
                        {asset.stockItem ? "Change inventory link" : "Connect to inventory"}
                      </DropdownMenuItem>
                    </>
                  ) : null}
                  {hasEditMenuItems && hasExternalMenuItems ? <DropdownMenuSeparator /> : null}
                  {hasExternalMenuItems ? (
                    <>
                      <DeviceLinkMenuItem link={intuneLink} label="Open in Intune" />
                      <DeviceLinkMenuItem link={dattoLink} label="Open in Datto RMM" />
                      <DeviceLinkMenuItem link={dattoRemote} label="Datto Web Remote" />
                      {!asset.isArchived && warrantyCapability ? (
                        canTransfer && warrantyCapability.state === "ready" ? (
                          <DropdownMenuItem
                            disabled={checkingWarranty}
                            onSelect={() => {
                              setCheckingWarranty(true);
                              void checkWarranty({ assetId: asset.id })
                                .then((result) => {
                                  if (!result.ok) {
                                    toast.error(result.message);
                                  } else if (result.found) {
                                    toast.success(result.message);
                                  } else {
                                    toast.info(result.message);
                                  }
                                })
                                .catch((caught: unknown) =>
                                  toast.error(readConvexError(caught, "Warranty check failed.")),
                                )
                                .finally(() => setCheckingWarranty(false));
                            }}
                          >
                            <ShieldCheck />
                            {checkingWarranty ? "Checking warranty…" : "Check warranty"}
                          </DropdownMenuItem>
                        ) : warrantyCapability.lookupUrl && warrantyCapability.lookupLabel ? (
                          <DropdownMenuItem asChild title={warrantyCapability.reason ?? undefined}>
                            <a href={warrantyCapability.lookupUrl} target="_blank" rel="noopener noreferrer">
                              <ExternalLink />
                              {warrantyCapability.lookupLabel}
                            </a>
                          </DropdownMenuItem>
                        ) : canTransfer && warrantyCapability.state === "unavailable" ? (
                          <DropdownMenuItem disabled title={warrantyCapability.reason ?? undefined}>
                            <ShieldCheck />
                            Check warranty
                          </DropdownMenuItem>
                        ) : null
                      ) : null}
                    </>
                  ) : null}
                  {(hasEditMenuItems || hasExternalMenuItems) && hasDestructiveMenuItems ? (
                    <DropdownMenuSeparator />
                  ) : null}
                  {canDelete && !asset.isArchived ? (
                    <DropdownMenuItem
                      disabled={assigned || heldForLater}
                      title={
                        assigned
                          ? "Return the asset before archiving it."
                          : heldForLater
                            ? "Cancel the scheduled checkout before archiving this asset."
                            : undefined
                      }
                      onSelect={archiveAsset}
                    >
                      <Archive />
                      {assigned ? "Archive (return first)" : heldForLater ? "Archive (cancel hold first)" : "Archive"}
                    </DropdownMenuItem>
                  ) : null}
                  {canDelete ? (
                    <DropdownMenuItem variant="destructive" onSelect={() => setConfirmDelete(true)}>
                      <Trash2 />
                      Delete permanently
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </>
        }
      />

      <AcknowledgmentSigner acknowledgments={mine} />

      <StatGrid>
        <StatTile label="Status" value={<span className="text-lg">{asset.isArchived ? "Archived" : asset.statusLabel}</span>} />
        <StatTile
          label="With"
          value={<span className="truncate text-lg">{active?.assigneeName ?? scheduled?.assigneeName ?? "Nobody"}</span>}
          hint={
            active
              ? `Since ${formatDate(active.assignedAt)}`
              : scheduled
                ? `Held until ${formatDay(scheduled.startDay)}`
                : undefined
          }
        />
        <StatTile label="Location" value={<span className="truncate text-lg">{asset.locationName ?? "—"}</span>} />
        <StatTile
          label="Warranty"
          value={
            <span className="text-lg">
              {warrantyDays === null ? "—" : warrantyDays < 0 ? "Expired" : `${warrantyDays} days left`}
            </span>
          }
          tone={warrantyDays !== null && warrantyDays < 0 ? "bad" : warrantyDays !== null && warrantyDays <= 60 ? "warn" : undefined}
          hint={
            asset.warrantyExpiresAt
              ? [
                  `Ends ${formatUtcDate(asset.warrantyExpiresAt)}`,
                  asset.warrantyCoverage ?? null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : asset.warrantyCheckError ?? undefined
          }
        />
      </StatGrid>

      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="posture">Security & software</TabsTrigger>
          <TabsTrigger value="relations">Relations & parts</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
          <TabsTrigger value="files">Photos and invoices</TabsTrigger>
          {maintenanceOn ? <TabsTrigger value="repairs">Repairs</TabsTrigger> : null}
          {canReadSupport ? (
            <TabsTrigger value="support">
              Support
              {support && support.tickets.length > 0 ? (
                <Badge variant="secondary" className="ml-1 px-1.5 tabular-nums">
                  {support.tickets.length}
                </Badge>
              ) : null}
            </TabsTrigger>
          ) : null}
        </TabsList>

        <TabsContent value="overview">
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="flex min-w-0 flex-col gap-6">
              <Section title={editingDetails ? "Edit details" : "Details"}>
                {editingDetails && canTransfer && !asset.isArchived ? (
                  <AssetEditForm asset={asset} onDone={() => setEditingDetails(false)} />
                ) : (
                <div className="rounded-lg border bg-card p-4">
                  <DetailList
                    bare
                    items={[
                      ["Tag", <span className="font-mono">{asset.assetTag}</span>],
                      [
                        "Inventory item",
                        asset.stockItem ? (
                          <span className="inline-flex flex-wrap items-center gap-2">
                            <Link
                              to="/inventory/$itemId"
                              params={{ itemId: asset.stockItem.id }}
                              className="hover:underline"
                            >
                              <span className="font-mono text-xs">{asset.stockItem.sku}</span> · {asset.stockItem.name}
                            </Link>
                            {canTransfer && !asset.isArchived ? (
                              <button
                                type="button"
                                className="text-xs text-primary hover:underline"
                                onClick={() => setLinkingInventory(true)}
                              >
                                Change
                              </button>
                            ) : null}
                          </span>
                        ) : canTransfer && !asset.isArchived ? (
                          <button
                            type="button"
                            className="text-primary hover:underline"
                            onClick={() => setLinkingInventory(true)}
                          >
                            Connect to inventory
                          </button>
                        ) : null,
                      ],
                      ["Category", asset.categoryName],
                      ["Condition", asset.conditionLabel],
                      ["Make and model", [asset.make, asset.model].filter(Boolean).join(" ") || null],
                      [
                        "Serial",
                        asset.serials.length === 0 ? "None" : (
                          <span className="font-mono">{asset.serials.map((serial) => serial.serialRaw).join(", ")}</span>
                        ),
                      ],
                      ["Ownership", asset.ownershipLabel],
                      [
                        "Vendor",
                        asset.vendor ? (
                          asset.vendorId ? (
                            <Link
                              to="/vendors/$vendorId"
                              params={{ vendorId: asset.vendorId }}
                              className="text-primary hover:underline"
                            >
                              {asset.vendor}
                            </Link>
                          ) : (
                            asset.vendor
                          )
                        ) : null,
                      ],
                      ["Purchased", asset.purchaseDate ? formatUtcDate(asset.purchaseDate) : null],
                      [
                        asset.ownership === "owned" ? "Cost" : "Buyout value",
                        asset.purchaseCostMinor !== null && asset.purchaseCurrency
                          ? formatMinor(asset.purchaseCostMinor, asset.purchaseCurrency)
                          : null,
                      ],
                      [
                        "Book value",
                        asset.ownership !== "owned" ? (
                          <span className="text-muted-foreground">Not depreciated · {asset.ownershipLabel.toLowerCase()}</span>
                        ) : asset.bookValueMinor !== null && asset.purchaseCurrency ? (
                          <span>
                            {formatMinor(asset.bookValueMinor, asset.purchaseCurrency)}
                            <span className="text-muted-foreground">
                              {" "}
                              · {asset.depreciationMonths}-month{" "}
                              {DEPRECIATION_METHOD_LABELS[asset.depreciationMethod ?? "straight_line"].toLowerCase()}
                              {asset.salvageValuePct ? ` (${asset.salvageValuePct}% salvage)` : ""}
                            </span>
                          </span>
                        ) : null,
                      ],
                      [
                        "Cost center",
                        asset.chargedCostCenter ? (
                          <span>
                            {asset.chargedCostCenter}
                            {asset.costCenter ? null : <span className="text-muted-foreground"> · from the holder</span>}
                          </span>
                        ) : null,
                      ],
                      [
                        "Warranty ends",
                        asset.warrantyExpiresAt ? (
                          <span>
                            {formatUtcDate(asset.warrantyExpiresAt)}
                            {asset.warrantySource ? (
                              <span className="text-muted-foreground">
                                {" "}
                                · {WARRANTY_SOURCE_LABELS[asset.warrantySource]}
                              </span>
                            ) : null}
                          </span>
                        ) : null,
                      ],
                      ["Warranty coverage", asset.warrantyCoverage],
                      [
                        "Warranty checked",
                        asset.warrantyCheckedAt ? (
                          <span>
                            {formatDate(asset.warrantyCheckedAt)}
                            {asset.warrantyCheckError ? (
                              <span className="text-muted-foreground"> · {asset.warrantyCheckError}</span>
                            ) : null}
                          </span>
                        ) : null,
                      ],
                      ...asset.customFields.map(
                        (field): [string, string] => [
                          assetCategory?.fields.find((spec) => spec.key === field.key)?.label ?? field.key,
                          readCustomValue(field.valueJson),
                        ],
                      ),
                      ...extraFieldRows(asset.extraFields),
                    ]}
                  />
                  {asset.notes ? (
                    <div className="mt-4 border-t pt-3 text-sm">
                      <div className="text-xs text-muted-foreground">Notes</div>
                      <p className="whitespace-pre-wrap">{asset.notes}</p>
                    </div>
                  ) : null}
                  {asset.previousTags.length > 0 ? (
                    <p className="mt-3 text-xs text-muted-foreground">
                      Old labels that still scan here:{" "}
                      <span className="font-mono">{asset.previousTags.map((row) => row.tag).join(", ")}</span>
                    </p>
                  ) : null}
                </div>
                )}
              </Section>
              <AssetTcoSection assetId={asset.id} />
              {canTransfer ? (
                <AssetTransferForm
                  key={asset.locationId ?? "unassigned"}
                  assetId={asset.id}
                  locationId={asset.locationId}
                  locationName={asset.locationName}
                  assigned={asset.status === "assigned"}
                  archived={asset.isArchived}
                />
              ) : null}
              {asset.model ? (
                <RecordFields
                  key={JSON.stringify([asset.id, asset.categoryId, asset.make, asset.model])}
                  kind="assetModels"
                  id={asset.id}
                />
              ) : null}
            </div>

            <aside className="flex flex-col gap-6">
              <Section title="Custody">
                <div className="flex flex-col gap-3 rounded-lg border p-4 text-sm">
                  {history === undefined ? (
                    <BlockSkeleton bordered={false} lines={3} label="Loading custody…" />
                  ) : asset.status === "assigned" && active ? (
                    <form
                      className="flex flex-col gap-3"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const shouldEmail = sendCheckinEmail && active.assigneeKind !== "location";
                        void returnToStock({
                          assetId: asset.id,
                          returnCondition,
                          ...(shouldEmail ? { sendEmail: true } : {}),
                        })
                          .then((result) => {
                            setSendCheckinEmail(false);
                            if (shouldEmail) {
                              toast.success(
                                result.checkinEmailQueued
                                  ? "Returned to stock and emailed check-in confirmation"
                                  : "Returned to stock (no email address on file)",
                              );
                            } else {
                              toast.success("Returned to stock");
                            }
                          })
                          .catch((error: unknown) => toast.error(readConvexError(error, "Return failed.")));
                      }}
                    >
                      <div className="flex items-center gap-3">
                        <Initials name={active.assigneeName} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-medium">{active.assigneeName}</span>
                            <NoAccountBadge kind={active.assigneeKind} />
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {active.assigneeKind === "location"
                              ? "Assigned to this location. Nobody signs for it."
                              : active.handoffComplete
                              ? "Signed for it"
                              : active.assigneeKind === "directory"
                                ? "No Nidus sign-in, so no signature yet. They are asked to sign when they first sign in."
                                : "Has not signed yet"}
                            {active.returnRequestedAt ? " · return requested" : ""}
                          </div>
                        </div>
                      </div>
                      {active.emailDelivery ? <p className="text-xs text-muted-foreground">{EMAIL_LABELS[active.emailDelivery]}</p> : null}
                      <Field>
                        <FieldLabel htmlFor="return-condition">Condition on return</FieldLabel>
                        <OptionSelect
                          id="return-condition"
                          value={returnCondition}
                          onValueChange={(value) => setReturnCondition(value as (typeof ASSET_CONDITIONS)[number])}
                          options={ASSET_CONDITIONS.map((condition) => ({
                            value: condition,
                            label: ASSET_CONDITION_LABELS[condition],
                          }))}
                        />
                      </Field>
                      {active.assigneeKind !== "location" ? (
                        <CheckField
                          id="send-checkin-email"
                          checked={sendCheckinEmail}
                          onCheckedChange={setSendCheckinEmail}
                          label="Email check-in confirmation"
                        />
                      ) : null}
                      <Button type="submit" variant="outline" disabled={!canAssign}>
                        Return to stock
                      </Button>
                    </form>
                  ) : scheduled ? (
                    <div className="flex flex-col gap-3">
                      <div className="flex items-center gap-3">
                        <Initials name={scheduled.assigneeName} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-medium">{scheduled.assigneeName}</span>
                            <NoAccountBadge kind={scheduled.assigneeKind} />
                          </div>
                          <div className="text-xs text-muted-foreground">
                            Held for {formatDay(scheduled.startDay)} · assigns automatically
                          </div>
                        </div>
                      </div>
                      {scheduled.requestReceipt ? (
                        <p className="text-xs text-muted-foreground">A receipt to sign will be emailed when assigned.</p>
                      ) : null}
                      {scheduled.notes ? <p className="text-xs text-muted-foreground">{scheduled.notes}</p> : null}
                      {rescheduling ? (
                        <form
                          className="flex flex-col gap-2 rounded-md border bg-muted/30 p-3"
                          onSubmit={(event) => {
                            event.preventDefault();
                            if (!rescheduleDay) return;
                            void rescheduleCheckout({ scheduledCheckoutId: scheduled.id, startDay: rescheduleDay })
                              .then((result) => {
                                setRescheduling(false);
                                toast.success(`Rescheduled for ${formatDay(result.startDay)}.`);
                              })
                              .catch((error: unknown) => toast.error(readConvexError(error, "Reschedule failed.")));
                          }}
                        >
                          <Field>
                            <FieldLabel htmlFor="reschedule-day">New start date</FieldLabel>
                            <Input
                              id="reschedule-day"
                              type="date"
                              min={minStartDay}
                              value={rescheduleDay}
                              onChange={(event) => setRescheduleDay(event.target.value)}
                            />
                          </Field>
                          <div className="flex gap-2">
                            <Button type="submit" size="sm" disabled={!rescheduleDay}>
                              Save date
                            </Button>
                            <Button type="button" size="sm" variant="ghost" onClick={() => setRescheduling(false)}>
                              Cancel
                            </Button>
                          </div>
                        </form>
                      ) : canAssign ? (
                        <div className="flex flex-col gap-2">
                          <Button
                            type="button"
                            onClick={() => {
                              void completeScheduledNow({ scheduledCheckoutId: scheduled.id })
                                .then((result) => {
                                  if (result.receiptId) {
                                    toast.success("Assigned. A receipt to sign is on its way.", {
                                      action: {
                                        label: "Open receipt",
                                        onClick: () =>
                                          void navigate({ to: "/receipts/$receiptId", params: { receiptId: result.receiptId! } }),
                                      },
                                    });
                                    return;
                                  }
                                  toast.success("Assigned now.");
                                })
                                .catch((error: unknown) => toast.error(readConvexError(error, "Hand over failed.")));
                            }}
                          >
                            Hand over now
                          </Button>
                          <div className="flex gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              className="flex-1"
                              onClick={() => {
                                setRescheduleDay(scheduled.startDay);
                                setRescheduling(true);
                              }}
                            >
                              Change date
                            </Button>
                            <ConfirmDialog
                              trigger={
                                <Button type="button" variant="outline" className="flex-1">
                                  Cancel hold
                                </Button>
                              }
                              title="Cancel this scheduled checkout?"
                              description={`Release the hold on ${asset.assetTag} for ${scheduled.assigneeName} (${formatDay(scheduled.startDay)})?`}
                              confirmLabel="Cancel hold"
                              cancelLabel="Keep hold"
                              destructive
                              onConfirm={async () => {
                                try {
                                  await cancelScheduled({ scheduledCheckoutId: scheduled.id });
                                  toast.success("Scheduled checkout cancelled.");
                                } catch (error: unknown) {
                                  toast.error(readConvexError(error, "Could not cancel."));
                                  return false;
                                }
                              }}
                            />
                          </div>
                        </div>
                      ) : null}
                      <p className="text-xs text-muted-foreground">
                        This asset cannot be assigned to anyone else while held.
                      </p>
                    </div>
                  ) : assignMode === "location" ? (
                    <form
                      className="flex flex-col gap-3"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (!holderLocationId) return;
                        if (startDay) {
                          void scheduleCheckout({
                            assetId: asset.id,
                            assigneeLocationId: holderLocationId as never,
                            startDay,
                          })
                            .then((result) => {
                              setHolderLocationId("");
                              setStartDay("");
                              setAssignMode("person");
                              toast.success(`Held for ${result.assigneeName} until ${formatDay(result.startDay)}.`);
                            })
                            .catch((error: unknown) => toast.error(readConvexError(error, "Schedule failed.")));
                          return;
                        }
                        void assignToLocation({ assetId: asset.id, locationId: holderLocationId as never })
                          .then((result) => {
                            setHolderLocationId("");
                            setAssignMode("person");
                            toast.success(`Assigned to ${result.locationName}.`);
                          })
                          .catch((error: unknown) => toast.error(readConvexError(error, "Assign failed.")));
                      }}
                    >
                      <AssignModeSwitch mode={assignMode} onChange={setAssignMode} disabled={!canAssign} />
                      <Field>
                        <FieldLabel htmlFor="assign-location">Assign to location</FieldLabel>
                        <LocationPicker
                          id="assign-location"
                          value={holderLocationId}
                          onValueChange={setHolderLocationId}
                          placeholder="Choose a location"
                          locations={locationChoices?.locations ?? []}
                          loading={locationChoices === undefined}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="assign-location-start">Start date (optional)</FieldLabel>
                        <Input
                          id="assign-location-start"
                          type="date"
                          min={minStartDay}
                          value={startDay}
                          disabled={!canAssign}
                          onChange={(event) => setStartDay(event.target.value)}
                        />
                        <FieldDescription>Leave blank to assign now, or pick a future date to hold this asset until then.</FieldDescription>
                      </Field>
                      <Button type="submit" disabled={!canAssign || !holderLocationId || asset.isArchived}>
                        {startDay ? "Schedule checkout" : "Assign to location"}
                      </Button>
                      <p className="text-xs text-muted-foreground">
                        For things that live in a place, such as a room display or a shared printer. The asset moves
                        there and is held by the location. Nobody signs for it.
                      </p>
                    </form>
                  ) : (
                    <form
                      className="flex flex-col gap-3"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (!assignee) return;
                        const wantsReceipt = requestReceipt;
                        if (startDay) {
                          void scheduleCheckout({
                            assetId: asset.id,
                            ...(assignee.userId ? { assigneeId: assignee.userId } : { assigneePersonId: assignee.personId! }),
                            startDay,
                            ...(wantsReceipt ? { requestReceipt: true } : {}),
                          })
                            .then((result) => {
                              setAssignee(null);
                              setTouchedAssignee(true);
                              setStartDay("");
                              setRequestReceipt(false);
                              setReceiptHere(false);
                              toast.success(`Held for ${result.assigneeName} until ${formatDay(result.startDay)}.`);
                            })
                            .catch((error: unknown) => toast.error(readConvexError(error, "Schedule failed.")));
                          return;
                        }
                        const signHere = wantsReceipt && receiptHere;
                        void assign({
                          assetId: asset.id,
                          ...(assignee.userId ? { assigneeId: assignee.userId } : { assigneePersonId: assignee.personId! }),
                          ...(confirmsSuggestion ? { acceptIntuneSuggestion: true } : {}),
                          ...(wantsReceipt ? { requestReceipt: true } : {}),
                          ...(signHere ? { signReceiptInPerson: true } : {}),
                        })
                          .then((result) => {
                            setAssignee(null);
                            setTouchedAssignee(true);
                            setRequestReceipt(false);
                            setReceiptHere(false);
                            const receiptId = result.receiptId;
                            if (receiptId && signHere) {
                              void navigate({ to: "/receipts/$receiptId/sign", params: { receiptId } });
                              return;
                            }
                            if (receiptId) {
                              toast.success("Assigned. A receipt to sign is on its way to them.", {
                                action: {
                                  label: "Open receipt",
                                  onClick: () => void navigate({ to: "/receipts/$receiptId", params: { receiptId } }),
                                },
                              });
                              return;
                            }
                            toast.success(
                              result.handoffComplete
                                ? "Assigned."
                                : result.assigneeKind === "directory"
                                  ? "Assigned. They have no Nidus sign-in, so the signature waits until they first sign in."
                                  : "Assignment requested. The handoff stays open until they sign.",
                            );
                          })
                          .catch((error: unknown) => toast.error(readConvexError(error, "Assign failed.")));
                      }}
                    >
                      {suggestion?.suggestion ? (
                        <p className="text-xs text-muted-foreground">
                          Intune primary user: {suggestion.suggestion.displayName ?? suggestion.suggestion.userPrincipalName}
                          {suggestion.suggestion.matched
                            ? ". Submitting that person confirms the suggestion."
                            : ". No directory person matches that account."}
                          {suggestion.suggestion.sourceAbsent ? " The source device is currently absent." : ""}
                        </p>
                      ) : (
                        <p className="text-muted-foreground">Not assigned to anyone.</p>
                      )}
                      <AssignModeSwitch mode={assignMode} onChange={setAssignMode} disabled={!canAssign} />
                      <Field>
                        <FieldLabel htmlFor="assignee">Assign to</FieldLabel>
                        <PersonPicker
                          id="assignee"
                          value={assignee}
                          disabled={!canAssign}
                          onChange={(person) => {
                            setTouchedAssignee(true);
                            setAssignee(person);
                          }}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="assign-start-day">Start date (optional)</FieldLabel>
                        <Input
                          id="assign-start-day"
                          type="date"
                          min={minStartDay}
                          value={startDay}
                          disabled={!canAssign}
                          onChange={(event) => {
                            const next = event.target.value;
                            setStartDay(next);
                            if (next) setReceiptHere(false);
                          }}
                        />
                        <FieldDescription>
                          Leave blank to assign now, or choose a future date to hold this asset until then.
                        </FieldDescription>
                      </Field>
                      {assignee ? (
                        <CheckField
                          id="assign-receipt"
                          checked={requestReceipt}
                          onCheckedChange={setRequestReceipt}
                          label={startDay ? "Email them a receipt to sign on the start date" : "Email them a receipt to sign"}
                        />
                      ) : null}
                      {assignee && requestReceipt && !startDay ? (
                        <CheckField
                          id="assign-receipt-here"
                          checked={receiptHere}
                          onCheckedChange={setReceiptHere}
                          label="They're here: sign it on this device instead"
                        />
                      ) : null}
                      <Button type="submit" disabled={!canAssign || !assignee || asset.isArchived}>
                        {startDay ? "Schedule checkout" : confirmsSuggestion ? "Confirm Intune user" : "Assign"}
                      </Button>
                      <p className="text-xs text-muted-foreground">
                        {startDay
                          ? "The asset is held until the start date, then assigned automatically."
                          : assignee?.kind === "directory"
                            ? "This person has no Nidus sign-in. No account is created; they are asked to sign if they sign in later."
                            : "They are asked to sign for it."}
                      </p>
                    </form>
                  )}
                </div>
              </Section>
              <AssetCoverage assetId={asset.id} ownership={asset.ownership} />
              <LeaseReturn assetId={asset.id} ownership={asset.ownership} />
              <Section title="Label">
                <div className="rounded-lg border p-4">
                  <ScanLabel title="Asset label" payload={assetLabelPayload(asset.assetTag)} />
                </div>
              </Section>
            </aside>
          </div>
        </TabsContent>

        <TabsContent value="posture">
          <AssetPostureTab assetId={asset.id} assetTag={asset.assetTag} archived={asset.isArchived} />
        </TabsContent>

        <TabsContent value="history">
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Held by</TableHead>
                  <TableHead>Assigned</TableHead>
                  <TableHead className="hidden sm:table-cell">Returned</TableHead>
                  <TableHead>Handoff</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {history === undefined ? (
                  <TableSkeleton colSpan={4} label="Loading history…" />
                ) : history.assignments.length === 0 ? (
                  <TableMessage colSpan={4}>No assignments yet.</TableMessage>
                ) : (
                  history.assignments.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <span className="font-medium">{row.assigneeName}</span>
                          <NoAccountBadge kind={row.assigneeKind} />
                        </div>
                        {row.suggestedFromIntune ? <div className="text-xs text-muted-foreground">From Intune suggestion</div> : null}
                      </TableCell>
                      <TableCell className="text-muted-foreground">{formatDate(row.assignedAt)}</TableCell>
                      <TableCell className="hidden text-muted-foreground sm:table-cell">
                        {row.returnedAt ? (
                          <>
                            {formatDate(row.returnedAt)}
                            {row.returnCondition ? ` · ${ASSET_CONDITION_LABELS[row.returnCondition]}` : ""}
                          </>
                        ) : row.status === "active" ? (
                          <ToneBadge tone="info">Current</ToneBadge>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell>
                        <ToneBadge tone={row.handoffComplete ? "good" : "warn"}>{row.handoffComplete ? "Signed" : "Unsigned"}</ToneBadge>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </TabsContent>

        <TabsContent value="files" className="flex flex-col gap-6">
          <AssetPhotos assetId={asset.id} canWrite={canRecordPhotos} />
          <AssetInvoices assetId={asset.id} canWrite={canTransfer} />
          <RecordProjects kind="asset" targetId={asset.id} />
        </TabsContent>

        <TabsContent value="repairs">{maintenanceOn && asset ? <AssetMaintenance assetId={asset.id} /> : null}</TabsContent>

        {canReadSupport ? (
          <TabsContent value="support" className="flex flex-col gap-3">
            {support === undefined ? (
              <TableBlockSkeleton rows={4} columns={3} />
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  {support.live.qualifyingTicketCount} qualifying tickets in the last {RELIABILITY_WINDOW_DAYS} days.{" "}
                  {RELIABILITY_QUALIFYING_THRESHOLD} opens a replacement review.
                  {support.live.recurringIncidentCount > 0
                    ? ` Provisional recurring ${support.live.recurringClassification} × ${support.live.recurringIncidentCount}.`
                    : ""}
                </p>
                {canWriteSupport && !asset.isArchived ? (
                  <AssetSupportActions
                    assetId={asset.id}
                    connectedProviders={support.connectedProviders}
                    asset={{
                      assetTag: asset.assetTag,
                      name: asset.name,
                      categoryName: asset.categoryName,
                      make: asset.make,
                      model: asset.model,
                      serials: asset.serials.map((serial) => serial.serialRaw),
                      assigneeName: active?.assigneeName ?? null,
                      locationName: asset.locationName,
                      assetUrl: typeof window === "undefined" ? null : `${window.location.origin}/assets/${asset.id}`,
                    }}
                  />
                ) : null}
                {support.reviews.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {support.reviews.map((review) => (
                      <ToneBadge key={review.id} tone={review.status === "open" ? "bad" : "muted"}>
                        {RELIABILITY_STATUS_LABELS[review.status]}
                      </ToneBadge>
                    ))}
                  </div>
                ) : null}
                <TicketSummaryPanel scope="asset" assetId={asset.id} />
                <TableFrame>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Ticket</TableHead>
                        <TableHead>Classification</TableHead>
                        {canWriteSupport && !asset.isArchived ? <TableHead className="w-10" /> : null}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {support.tickets.length === 0 ? (
                        <TableMessage colSpan={canWriteSupport && !asset.isArchived ? 3 : 2}>
                          No linked support tickets.
                        </TableMessage>
                      ) : (
                        support.tickets.map((ticket) => {
                          const ticketRef = formatTicketRef(ticket.provider, ticket.external.ticketId);
                          const assetLink = ticket.itam.links.find((link) => link.assetId === asset.id);
                          return (
                            <TableRow key={ticket.id}>
                              <TableCell className="whitespace-normal">
                                {ticket.href ? (
                                  <a
                                    href={ticket.href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 font-medium underline-offset-4 hover:underline"
                                  >
                                    {ticket.external.subject}
                                    <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                                    <span className="sr-only">(opens {ticket.providerLabel})</span>
                                  </a>
                                ) : (
                                  <div className="font-medium">{ticket.external.subject}</div>
                                )}
                                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                  <Badge variant="outline" className="font-normal">
                                    {ticket.providerLabel}
                                  </Badge>
                                  <span className="font-mono">
                                    {ticketRef} · {ticket.external.status}
                                  </span>
                                </div>
                              </TableCell>
                              <TableCell>{TICKET_CLASSIFICATION_LABELS[ticket.itam.classification]}</TableCell>
                              {canWriteSupport && !asset.isArchived ? (
                                <TableCell className="w-10 text-right">
                                  {assetLink ? (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      className="size-8"
                                      aria-label={`Unlink ${ticketRef}`}
                                      onClick={() => setUnlinkTarget({ linkId: assetLink.id, ticketRef })}
                                    >
                                      <Trash2 />
                                    </Button>
                                  ) : null}
                                </TableCell>
                              ) : null}
                            </TableRow>
                          );
                        })
                      )}
                    </TableBody>
                  </Table>
                </TableFrame>
              </>
            )}
          </TabsContent>
        ) : null}

        <TabsContent value="relations">
          <AssetRelationsAndComponents assetId={asset.id} assetArchived={asset.isArchived} />
        </TabsContent>
      </Tabs>

      {canTransfer ? (
        <>
          <EditAssetTagDialog open={editingTag} onOpenChange={setEditingTag} assetId={asset.id} currentTag={asset.assetTag} />
          <LinkAssetInventoryDialog
            open={linkingInventory}
            onOpenChange={setLinkingInventory}
            assetId={asset.id}
            assetTag={asset.assetTag}
            assetName={asset.name}
            assetLocationId={asset.locationId}
            assetOwnership={asset.ownership}
            currentStockItem={asset.stockItem}
          />
        </>
      ) : null}
      {canDelete ? (
        <DeleteAssetDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          assetTag={asset.assetTag}
          name={asset.name}
          assigned={assigned}
          enabled={asset.hardDeleteEnabled}
          discoverySources={asset.discoverySources}
          onDelete={async () => {
            flushSync(() => setDeleting(true));
            try {
              const result = await purge({ assetId: asset.id });
              toast.success(
                result.discoveryReturned > 0
                  ? `${result.assetTag} deleted. Its device is back in Discovery for review.`
                  : `${result.assetTag} deleted.`,
              );
              void navigate({ to: "/assets" });
            } catch (error) {
              setDeleting(false);
              toast.error(readConvexError(error, "Delete failed."));
            }
          }}
        />
      ) : null}
      <ConfirmDialog
        open={unlinkTarget !== null}
        onOpenChange={(open) => {
          if (!open) setUnlinkTarget(null);
        }}
        title={unlinkTarget ? `Unlink ${unlinkTarget.ticketRef}?` : "Unlink ticket?"}
        description="This removes the link between this asset and the support ticket. The ticket itself is not deleted."
        confirmLabel="Unlink ticket"
        destructive
        onConfirm={async () => {
          if (!unlinkTarget) return;
          try {
            await unlinkTicketAsset({ linkId: unlinkTarget.linkId });
            toast.success(`Unlinked ${unlinkTarget.ticketRef}`);
            setUnlinkTarget(null);
          } catch (error: unknown) {
            toast.error(readConvexError(error, "Could not unlink ticket."));
            return false;
          }
        }}
      />
    </Page>
  );
}

function DeleteAssetDialog({
  open,
  onOpenChange,
  assetTag,
  name,
  assigned,
  enabled,
  discoverySources,
  onDelete,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assetTag: string;
  name: string;
  assigned: boolean;
  enabled: boolean;
  discoverySources: string[];
  onDelete: () => Promise<void>;
}) {
  const sourceLabel = discoverySources
    .map((source) => (source in EXTERNAL_SOURCE_LABELS ? EXTERNAL_SOURCE_LABELS[source as ExternalSource] : source))
    .join(" and ");
  const blocked = !enabled
    ? "Permanent delete is off for this company (platform setting: Soft archive only). Archive the asset instead."
    : assigned
      ? "Return the asset to stock before deleting it."
      : null;
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Delete {assetTag} {name}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {blocked ??
              `This cannot be undone. The asset, its serials, photos, assignment and transfer history, and ticket links are removed. The audit log keeps who deleted it. Archive instead if you may need it again.${
                sourceLabel
                  ? ` The ${sourceLabel} device is unlinked and goes back to Discovery as pending review.`
                  : ""
              }`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{blocked ? "Close" : "Cancel"}</AlertDialogCancel>
          {blocked ? null : (
            <AlertDialogAction variant="destructive" onClick={() => void onDelete()}>
              Delete permanently
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function formatUtcDate(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}

function readCustomValue(valueJson: string) {
  try {
    const parsed = JSON.parse(valueJson) as unknown;
    if (typeof parsed === "boolean") {
      return parsed ? "Yes" : "No";
    }
    if (parsed === null || parsed === undefined) {
      return "";
    }
    return String(parsed);
  } catch {
    return valueJson;
  }
}

/** Person or location: who an unassigned asset is about to be assigned to. */
function AssignModeSwitch({
  mode,
  onChange,
  disabled,
}: {
  mode: "person" | "location";
  onChange: (mode: "person" | "location") => void;
  disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label="Assign to" className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
      {(["person", "location"] as const).map((value) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={mode === value}
          disabled={disabled}
          onClick={() => onChange(value)}
          className={
            "rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-50 " +
            (mode === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")
          }
        >
          {value === "person" ? "Person" : "Location"}
        </button>
      ))}
    </div>
  );
}
