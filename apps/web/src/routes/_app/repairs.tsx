import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  DISPOSAL_METHOD_LABELS,
  MAINTENANCE_KINDS,
  MAINTENANCE_KIND_LABELS,
  RMA_KIND_LABELS,
  RMA_STATUS_LABELS,
  WIPE_METHOD_LABELS,
  formatMinor,
  readConvexError,
  type MaintenanceKind,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ChevronRight, PackageCheck, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useMyAccess } from "~/components/access-gate";
import { CheckField } from "~/components/check-field";
import { ItemSearchPicker, type ItemHit } from "~/components/item-search-picker";
import { PageSkeleton, TableSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import {
  FilterSelect,
  Page,
  PageHeader,
  SearchInput,
  Section,
  SortHeader,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  ariaSortFor,
  clickableRow,
  formatWhen,
  type SortState,
} from "~/components/page-kit";
import { PreventiveSchedulesPanel } from "~/components/preventive-schedules-panel";
import { ModuleOff, formatDay } from "~/components/projects-kit";
import { ReceiptStatusBadge } from "~/components/receipts";
import { RMA_STATUS_TONES, StartRmaForm } from "~/components/rma-form";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { VendorInput } from "~/components/vendor-picker";
import { useFeature } from "~/lib/features";

export const Route = createFileRoute("/_app/repairs")({
  head: () => ({ meta: [{ title: "Repairs, RMAs and disposal · Nidus" }] }),
  component: RepairsPage,
});

function RepairsPage() {
  const on = useFeature("maintenance");
  if (on === undefined) return <PageSkeleton variant="list" label="Loading repairs…" />;
  if (!on) return <ModuleOff feature="maintenance" />;
  return <Overview />;
}

type ViewFilter = "" | "rmas" | "overdue_rmas" | "schedules" | "repairs" | "disposals" | "sold" | "missing_wipe";
type RepairSortKey = "asset" | "title" | "vendor" | "openedAt";
type DisposalSortKey = "asset" | "disposedDay" | "method" | "party" | "proceeds" | "wipeMethod";

function Overview() {
  const navigate = useNavigate();
  const access = useMyAccess();
  const data = useQuery(api.maintenance.overview, {});
  const rmaData = useQuery(api.rmas.overview, { includeClosed: true });
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ViewFilter>("");
  const [repairSort, setRepairSort] = useState<SortState<RepairSortKey>>({ key: "openedAt", direction: "asc" });
  const [disposalSort, setDisposalSort] = useState<SortState<DisposalSortKey>>({ key: "disposedDay", direction: "desc" });
  const [logging, setLogging] = useState(false);
  const [startingRma, setStartingRma] = useState(false);

  const canRepair = access?.permissions.includes("assets.write") ?? false;
  const soldCount = useMemo(
    () => (data ? data.disposals.filter((row) => row.method === "resold").length : 0),
    [data],
  );
  const pickFilter = (next: ViewFilter) => setFilter((current) => (current === next ? "" : next));

  const showRmas = filter === "" || filter === "rmas" || filter === "overdue_rmas";
  const showSchedules = filter === "" || filter === "schedules";
  const showRepairs = filter === "" || filter === "repairs";
  const showDisposals = filter !== "repairs" && filter !== "rmas" && filter !== "overdue_rmas" && filter !== "schedules";

  const rmas = useMemo(() => {
    const term = search.trim().toLowerCase();
    const all = [...(rmaData?.open ?? []), ...(rmaData?.recentClosed ?? [])];
    return all
      .filter((row) => (filter === "overdue_rmas" ? row.overdue : true))
      .filter(
        (row) =>
          !term ||
          row.assetTag.toLowerCase().includes(term) ||
          row.assetName.toLowerCase().includes(term) ||
          row.vendorName.toLowerCase().includes(term) ||
          (row.rmaNumber ?? "").toLowerCase().includes(term) ||
          row.reason.toLowerCase().includes(term) ||
          RMA_KIND_LABELS[row.kind].toLowerCase().includes(term),
      );
  }, [filter, rmaData?.open, rmaData?.recentClosed, search]);

  const repairs = useMemo(() => {
    const term = search.trim().toLowerCase();
    const filteredRepairs = (data?.records ?? []).filter(
      (record) =>
        !term ||
        record.assetTag.toLowerCase().includes(term) ||
        record.assetName.toLowerCase().includes(term) ||
        record.title.toLowerCase().includes(term) ||
        (record.vendor ?? "").toLowerCase().includes(term) ||
        MAINTENANCE_KIND_LABELS[record.kind].toLowerCase().includes(term),
    );
    return [...filteredRepairs].sort((left, right) => {
      let cmp = 0;
      if (sortKeyMatches(repairSort.key, "asset")) cmp = left.assetTag.localeCompare(right.assetTag);
      else if (repairSort.key === "title") cmp = left.title.localeCompare(right.title);
      else if (repairSort.key === "vendor") cmp = (left.vendor ?? "").localeCompare(right.vendor ?? "");
      else cmp = left.openedAt - right.openedAt;
      return repairSort.direction === "asc" ? cmp : -cmp;
    });
  }, [data?.records, repairSort.direction, repairSort.key, search]);

  const disposals = useMemo(() => {
    const term = search.trim().toLowerCase();
    const filteredDisposals = (data?.disposals ?? [])
      .filter((row) => {
        if (filter === "sold") return row.method === "resold";
        if (filter === "missing_wipe") {
          return (
            (row.wipeMethod === "nist_clear" || row.wipeMethod === "nist_purge" || row.wipeMethod === "physical") &&
            !row.wipeCertificateRef &&
            !row.certificateUrl
          );
        }
        return true;
      })
      .filter(
        (row) =>
          !term ||
          row.assetTag.toLowerCase().includes(term) ||
          row.assetName.toLowerCase().includes(term) ||
          (row.buyerName ?? "").toLowerCase().includes(term) ||
          (row.vendor ?? "").toLowerCase().includes(term) ||
          DISPOSAL_METHOD_LABELS[row.method].toLowerCase().includes(term),
      );
    return [...filteredDisposals].sort((left, right) => {
      let cmp = 0;
      if (disposalSort.key === "asset") cmp = left.assetTag.localeCompare(right.assetTag);
      else if (disposalSort.key === "disposedDay") cmp = left.disposedDay.localeCompare(right.disposedDay);
      else if (disposalSort.key === "method") cmp = DISPOSAL_METHOD_LABELS[left.method].localeCompare(DISPOSAL_METHOD_LABELS[right.method]);
      else if (disposalSort.key === "party") {
        cmp = (left.buyerName ?? left.vendor ?? "").localeCompare(right.buyerName ?? right.vendor ?? "");
      } else if (disposalSort.key === "proceeds") cmp = (left.proceedsMinor ?? -1) - (right.proceedsMinor ?? -1);
      else cmp = WIPE_METHOD_LABELS[left.wipeMethod].localeCompare(WIPE_METHOD_LABELS[right.wipeMethod]);
      return disposalSort.direction === "asc" ? cmp : -cmp;
    });
  }, [data?.disposals, disposalSort.direction, disposalSort.key, filter, search]);

  return (
    <Page>
      <PageHeader
        title="Repairs, RMAs and disposal"
        description="Track vendor RMAs, open repairs and services across your assets, and disposals or buyouts with wipe evidence."
        actions={
          canRepair ? (
            <>
              <Button type="button" variant="outline" onClick={() => setStartingRma(true)}>
                <PackageCheck />
                Start RMA
              </Button>
              <Button type="button" onClick={() => setLogging(true)}>
                <Plus />
                Log repair
              </Button>
            </>
          ) : null
        }
      />
      {data ? (
        <StatGrid>
          <StatTile
            label="Open RMAs"
            value={rmaData?.open.length ?? 0}
            tone={(rmaData?.overdueCount ?? 0) > 0 ? "bad" : (rmaData?.open.length ?? 0) > 0 ? "warn" : undefined}
            hint={(rmaData?.overdueCount ?? 0) > 0 ? `${rmaData?.overdueCount} overdue` : undefined}
            onClick={() => pickFilter("rmas")}
            active={filter === "rmas" || filter === "overdue_rmas"}
          />
          <StatTile
            label="Open repairs"
            value={data.records.length}
            tone={data.records.length > 0 ? "warn" : undefined}
            onClick={() => pickFilter("repairs")}
            active={filter === "repairs"}
          />
          <StatTile
            label="Disposals & sales"
            value={data.disposals.length}
            hint={soldCount > 0 ? `${soldCount} sold` : undefined}
            onClick={() => pickFilter("disposals")}
            active={filter === "disposals" || filter === "sold"}
          />
          <StatTile
            label="Wiped without a certificate"
            value={data.missingWipeEvidence}
            tone={data.missingWipeEvidence > 0 ? "bad" : undefined}
            hint="No certificate number or file"
            onClick={() => pickFilter("missing_wipe")}
            active={filter === "missing_wipe"}
          />
        </StatGrid>
      ) : null}

      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder="Search asset tag, RMA #, reason, vendor, or buyer" />
        <FilterSelect
          ariaLabel="Status"
          value={filter}
          onValueChange={(value) => setFilter(value as ViewFilter)}
          options={[
            { value: "", label: "All activity" },
            { value: "rmas", label: "RMAs" },
            { value: "overdue_rmas", label: "Overdue RMAs" },
            { value: "schedules", label: "Preventive schedules" },
            { value: "repairs", label: "Open repairs" },
            { value: "disposals", label: "All disposals" },
            { value: "sold", label: "Assets sold" },
            { value: "missing_wipe", label: "Missing wipe certificate" },
          ]}
        />
      </Toolbar>

      {showRmas ? (
        <Section title="Hardware RMAs">
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Asset</TableHead>
                  <TableHead>RMA & reason</TableHead>
                  <TableHead className="hidden sm:table-cell">Vendor</TableHead>
                  <TableHead>Stage</TableHead>
                  <TableHead className="hidden md:table-cell">Expected return</TableHead>
                  <TableHead className="w-8" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rmaData === undefined ? (
                  <TableSkeleton colSpan={6} label="Loading RMAs…" />
                ) : rmas.length === 0 ? (
                  <TableMessage colSpan={6}>
                    {(rmaData.open.length + rmaData.recentClosed.length) === 0
                      ? "No RMAs recorded yet."
                      : "No RMA matches these filters."}
                  </TableMessage>
                ) : (
                  rmas.map((rma) => {
                    const subtitle = cleanAssetSubtitle(rma.assetTag, rma.assetName);
                    return (
                      <TableRow
                        key={rma.id}
                        {...clickableRow(
                          () => void navigate({ to: "/repairs/rmas/$rmaId", params: { rmaId: rma.id } }),
                          `Open RMA ${rma.rmaNumber ?? rma.reason}`,
                        )}
                      >
                        <TableCell>
                          <div className="font-mono text-sm font-medium">{rma.assetTag}</div>
                          {subtitle ? <div className="text-xs text-muted-foreground">{subtitle}</div> : null}
                        </TableCell>
                        <TableCell>
                          <div className="font-medium">{rma.reason}</div>
                          <div className="text-xs text-muted-foreground">
                            {[rma.rmaNumber, RMA_KIND_LABELS[rma.kind]].filter(Boolean).join(" · ")}
                          </div>
                        </TableCell>
                        <TableCell className="hidden sm:table-cell">{rma.vendorName}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1.5">
                            <ToneBadge tone={RMA_STATUS_TONES[rma.status]}>{RMA_STATUS_LABELS[rma.status]}</ToneBadge>
                            {rma.overdue ? <ToneBadge tone="bad">Overdue</ToneBadge> : null}
                          </div>
                        </TableCell>
                        <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                          {rma.expectedReturnDay ? formatDay(rma.expectedReturnDay) : "—"}
                        </TableCell>
                        <TableCell>
                          <ChevronRight className="size-4 text-muted-foreground" />
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </Section>
      ) : null}

      {showSchedules ? <PreventiveSchedulesPanel /> : null}

      {showRepairs ? (
        <Section title="Open repairs and services">
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead aria-sort={ariaSortFor(repairSort, "asset")}>
                    <SortHeader column="asset" sort={repairSort} onSort={setRepairSort}>
                      Asset
                    </SortHeader>
                  </TableHead>
                  <TableHead aria-sort={ariaSortFor(repairSort, "title")}>
                    <SortHeader column="title" sort={repairSort} onSort={setRepairSort}>
                      What
                    </SortHeader>
                  </TableHead>
                  <TableHead className="hidden sm:table-cell" aria-sort={ariaSortFor(repairSort, "vendor")}>
                    <SortHeader column="vendor" sort={repairSort} onSort={setRepairSort}>
                      Vendor
                    </SortHeader>
                  </TableHead>
                  <TableHead className="hidden md:table-cell" aria-sort={ariaSortFor(repairSort, "openedAt")}>
                    <SortHeader column="openedAt" sort={repairSort} onSort={setRepairSort} defaultDirection="desc">
                      Opened
                    </SortHeader>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data === undefined ? (
                  <TableSkeleton colSpan={4} label="Loading repairs…" />
                ) : repairs.length === 0 ? (
                  <TableMessage colSpan={4}>
                    {data.records.length === 0 ? "Nothing is in repair." : "No open repair matches these filters."}
                  </TableMessage>
                ) : (
                  repairs.map((record) => {
                    const subtitle = cleanAssetSubtitle(record.assetTag, record.assetName);
                    return (
                      <TableRow key={record.id}>
                        <TableCell>
                          <Link to="/assets/$assetId" params={{ assetId: record.assetId }} className="font-mono text-sm font-medium text-primary hover:underline">
                            {record.assetTag}
                          </Link>
                          {subtitle ? <div className="text-xs text-muted-foreground">{subtitle}</div> : null}
                        </TableCell>
                        <TableCell>
                          <div className="font-medium">{record.title}</div>
                          <div className="text-xs text-muted-foreground">{MAINTENANCE_KIND_LABELS[record.kind]}</div>
                        </TableCell>
                        <TableCell className="hidden sm:table-cell">{record.vendor ?? "—"}</TableCell>
                        <TableCell className="hidden text-xs text-muted-foreground md:table-cell">{formatWhen(record.openedAt)}</TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </Section>
      ) : null}

      {showDisposals ? (
        <Section title="Disposals">
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead aria-sort={ariaSortFor(disposalSort, "asset")}>
                    <SortHeader column="asset" sort={disposalSort} onSort={setDisposalSort}>
                      Asset
                    </SortHeader>
                  </TableHead>
                  <TableHead aria-sort={ariaSortFor(disposalSort, "disposedDay")}>
                    <SortHeader column="disposedDay" sort={disposalSort} onSort={setDisposalSort} defaultDirection="desc">
                      Date
                    </SortHeader>
                  </TableHead>
                  <TableHead className="hidden sm:table-cell" aria-sort={ariaSortFor(disposalSort, "method")}>
                    <SortHeader column="method" sort={disposalSort} onSort={setDisposalSort}>
                      How
                    </SortHeader>
                  </TableHead>
                  <TableHead className="hidden md:table-cell" aria-sort={ariaSortFor(disposalSort, "party")}>
                    <SortHeader column="party" sort={disposalSort} onSort={setDisposalSort}>
                      Buyer / Vendor
                    </SortHeader>
                  </TableHead>
                  <TableHead className="hidden text-right lg:table-cell" aria-sort={ariaSortFor(disposalSort, "proceeds")}>
                    <SortHeader column="proceeds" sort={disposalSort} onSort={setDisposalSort} defaultDirection="desc" align="right">
                      Proceeds
                    </SortHeader>
                  </TableHead>
                  <TableHead aria-sort={ariaSortFor(disposalSort, "wipeMethod")}>
                    <SortHeader column="wipeMethod" sort={disposalSort} onSort={setDisposalSort}>
                      Data wipe
                    </SortHeader>
                  </TableHead>
                  <TableHead className="hidden md:table-cell">Evidence & receipt</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data === undefined ? (
                  <TableSkeleton colSpan={7} label="Loading disposals…" />
                ) : disposals.length === 0 ? (
                  <TableMessage colSpan={7}>
                    {data.disposals.length === 0 ? "No disposals recorded." : "No disposal matches these filters."}
                  </TableMessage>
                ) : (
                  disposals.map((row) => {
                    const subtitle = cleanAssetSubtitle(row.assetTag, row.assetName);
                    return (
                      <TableRow key={row.id}>
                        <TableCell>
                          <Link to="/assets/$assetId" params={{ assetId: row.assetId }} className="font-mono text-sm font-medium text-primary hover:underline">
                            {row.assetTag}
                          </Link>
                          {subtitle ? <div className="text-xs text-muted-foreground">{subtitle}</div> : null}
                        </TableCell>
                        <TableCell className="text-sm">{formatDay(row.disposedDay)}</TableCell>
                        <TableCell className="hidden text-sm sm:table-cell">{DISPOSAL_METHOD_LABELS[row.method]}</TableCell>
                        <TableCell className="hidden text-sm md:table-cell">
                          <div>{row.buyerName ?? row.vendor ?? "—"}</div>
                          {row.buyerEmail ? <div className="text-xs text-muted-foreground">{row.buyerEmail}</div> : null}
                        </TableCell>
                        <TableCell className="hidden text-right text-sm tabular-nums lg:table-cell">
                          {row.proceedsMinor !== null && row.currency ? formatMinor(row.proceedsMinor, row.currency) : "—"}
                        </TableCell>
                        <TableCell className="text-sm">
                          <div>{WIPE_METHOD_LABELS[row.wipeMethod]}</div>
                          {row.wipeConfirmedAt ? <ToneBadge tone="good" className="mt-1">Confirmed</ToneBadge> : null}
                        </TableCell>
                        <TableCell className="hidden text-sm md:table-cell">
                          <div className="flex flex-wrap items-center gap-2">
                            <span>
                              {[row.wipeCertificateRef, row.ewasteCertificateRef].filter(Boolean).join(" · ") || (row.saleReceipt || row.certificateUrl ? "" : "—")}
                            </span>
                            {row.certificateUrl ? (
                              <a href={row.certificateUrl} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                                Certificate
                              </a>
                            ) : null}
                            {row.saleReceipt ? (
                              <span className="inline-flex items-center gap-1.5">
                                <Link
                                  to="/receipts/$receiptId"
                                  params={{ receiptId: row.saleReceipt.id }}
                                  className="font-mono text-xs text-primary hover:underline"
                                >
                                  {row.saleReceipt.reference}
                                </Link>
                                <ReceiptStatusBadge status={row.saleReceipt.status} />
                              </span>
                            ) : null}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </Section>
      ) : null}

      <Dialog open={logging} onOpenChange={setLogging}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Log repair or service</DialogTitle>
            <DialogDescription>Pick an asset and record what is being worked on.</DialogDescription>
          </DialogHeader>
          {logging ? <QuickLogRepairForm onDone={() => setLogging(false)} /> : null}
        </DialogContent>
      </Dialog>

      <Dialog open={startingRma} onOpenChange={setStartingRma}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Start a hardware RMA</DialogTitle>
            <DialogDescription>Track vendor return authorization, shipments, and replacement unit serials.</DialogDescription>
          </DialogHeader>
          {startingRma ? (
            <StartRmaForm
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

function sortKeyMatches(current: RepairSortKey, target: RepairSortKey) {
  return current === target;
}

function cleanAssetSubtitle(assetTag: string, assetName: string) {
  const trimmed = assetName.trim();
  if (!trimmed) return "";
  const escaped = assetTag.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return trimmed.replace(new RegExp(`^${escaped}(?:\\s*[·–—:-]\\s*|\\s+)?`, "i"), "").trim();
}

function QuickLogRepairForm({ onDone }: { onDone: () => void }) {
  const openRecord = useMutation(api.maintenance.open);
  const [asset, setAsset] = useState<ItemHit | null>(null);
  const assetState = useQuery(
    api.maintenance.forAsset,
    asset ? { assetId: asset.id as Id<"assets"> } : "skip",
  );
  const [kind, setKind] = useState<MaintenanceKind>("repair");
  const [title, setTitle] = useState("");
  const [vendor, setVendor] = useState("");
  const [reference, setReference] = useState("");
  const [markInRepair, setMarkInRepair] = useState(false);
  const [pending, setPending] = useState(false);

  const assetHeld = assetState?.assetHeld ?? false;
  const assetDisposed = Boolean(assetState?.disposal);
  const canMarkInRepair = Boolean(asset && assetState && !assetHeld && !assetDisposed);

  async function submit() {
    if (!asset || !title.trim()) return;
    setPending(true);
    try {
      await openRecord({
        assetId: asset.id as Id<"assets">,
        kind,
        title: title.trim(),
        vendor: vendor.trim() || undefined,
        reference: reference.trim() || undefined,
        markInRepair: canMarkInRepair && markInRepair,
      });
      toast.success(`Repair logged for ${asset.code}.`);
      onDone();
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not log the repair."));
      setPending(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field>
        <FieldLabel htmlFor="quick-repair-asset">Asset</FieldLabel>
        <ItemSearchPicker
          id="quick-repair-asset"
          kind="asset"
          selected={asset}
          clearable
          placeholder="Search by asset tag, serial, or name"
          onPick={(next) => {
            setAsset(next);
            setMarkInRepair(false);
          }}
        />
        {assetDisposed ? (
          <FieldDescription className="text-destructive">
            This asset is already disposed and retired.
          </FieldDescription>
        ) : null}
      </Field>
      <Field>
        <FieldLabel htmlFor="quick-repair-kind">Type</FieldLabel>
        <OptionSelect
          id="quick-repair-kind"
          value={kind}
          onValueChange={(value) => setKind(value as MaintenanceKind)}
          options={MAINTENANCE_KINDS.map((value) => ({ value, label: MAINTENANCE_KIND_LABELS[value] }))}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="quick-repair-title">What is being done</FieldLabel>
        <Input
          id="quick-repair-title"
          required
          maxLength={160}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Screen replacement, battery swap, firmware update…"
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="quick-repair-vendor">Vendor (optional)</FieldLabel>
          <VendorInput id="quick-repair-vendor" value={vendor} onChange={(val) => setVendor(val)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="quick-repair-ref">Ticket or RMA (optional)</FieldLabel>
          <Input id="quick-repair-ref" maxLength={120} value={reference} onChange={(event) => setReference(event.target.value)} />
        </Field>
      </div>
      <CheckField
        id="quick-repair-status"
        label={assetHeld ? "Asset is currently assigned (status stays as is)" : "Set asset status to In repair"}
        checked={canMarkInRepair && markInRepair}
        disabled={!canMarkInRepair}
        onCheckedChange={setMarkInRepair}
      />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending || !asset || !title.trim() || assetDisposed}>
          Log repair
        </Button>
      </DialogFooter>
    </form>
  );
}
