import { api } from "@itam/convex/api";
import { DISPOSAL_METHOD_LABELS, MAINTENANCE_KIND_LABELS, WIPE_METHOD_LABELS, formatMinor } from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { PageSkeleton, TableSkeleton } from "~/components/loading";
import { Page, PageHeader, Section, StatGrid, StatTile, TableFrame, TableMessage, formatWhen } from "~/components/page-kit";
import { ModuleOff, formatDay } from "~/components/projects-kit";
import { ReceiptStatusBadge } from "~/components/receipts";
import { ToneBadge } from "~/components/status-badges";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { useFeature } from "~/lib/features";

export const Route = createFileRoute("/_app/repairs")({
  head: () => ({ meta: [{ title: "Repairs and disposal · Nidus" }] }),
  component: RepairsPage,
});

function RepairsPage() {
  const on = useFeature("maintenance");
  if (on === undefined) return <PageSkeleton variant="list" label="Loading repairs…" />;
  if (!on) return <ModuleOff feature="maintenance" />;
  return <Overview />;
}

function Overview() {
  const data = useQuery(api.maintenance.overview, {});
  const soldCount = data ? data.disposals.filter((row) => row.method === "resold").length : 0;
  return (
    <Page>
      <PageHeader
        title="Repairs and disposal"
        description="Open repairs and services across your assets, and disposals or buyouts with data-wipe evidence and sale receipts. Log new ones from an asset's Repairs tab."
      />
      {data ? (
        <StatGrid>
          <StatTile label="Open repairs" value={data.records.length} tone={data.records.length > 0 ? "warn" : undefined} />
          <StatTile label="Disposals" value={data.disposals.length} />
          <StatTile label="Assets sold" value={soldCount} />
          <StatTile
            label="Wiped without a certificate"
            value={data.missingWipeEvidence}
            tone={data.missingWipeEvidence > 0 ? "bad" : undefined}
            hint="No certificate number or file"
          />
        </StatGrid>
      ) : null}
      <Section title="Open repairs and services">
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Asset</TableHead>
                <TableHead>What</TableHead>
                <TableHead className="hidden sm:table-cell">Vendor</TableHead>
                <TableHead className="hidden md:table-cell">Opened</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data === undefined ? (
                <TableSkeleton colSpan={4} label="Loading repairs…" />
              ) : data.records.length === 0 ? (
                <TableMessage colSpan={4}>Nothing is in repair.</TableMessage>
              ) : (
                data.records.map((record) => (
                  <TableRow key={record.id}>
                    <TableCell className="font-mono text-sm">
                      <Link to="/assets/$assetId" params={{ assetId: record.assetId }} className="text-primary hover:underline">
                        {record.assetTag}
                      </Link>
                    </TableCell>
                    <TableCell>
                      {record.title}
                      <div className="text-xs text-muted-foreground">{MAINTENANCE_KIND_LABELS[record.kind]}</div>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">{record.vendor ?? "—"}</TableCell>
                    <TableCell className="hidden md:table-cell text-xs text-muted-foreground">{formatWhen(record.openedAt)}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </Section>
      <Section title="Disposals">
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Asset</TableHead>
                <TableHead>Date</TableHead>
                <TableHead className="hidden sm:table-cell">How</TableHead>
                <TableHead className="hidden md:table-cell">Buyer / Vendor</TableHead>
                <TableHead className="hidden lg:table-cell text-right">Proceeds</TableHead>
                <TableHead>Data wipe</TableHead>
                <TableHead className="hidden md:table-cell">Evidence & receipt</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data === undefined ? (
                <TableSkeleton colSpan={7} label="Loading disposals…" />
              ) : data.disposals.length === 0 ? (
                <TableMessage colSpan={7}>No disposals recorded.</TableMessage>
              ) : (
                data.disposals.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="font-mono text-sm">
                      <Link to="/assets/$assetId" params={{ assetId: row.assetId }} className="text-primary hover:underline">
                        {row.assetTag}
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm">{formatDay(row.disposedDay)}</TableCell>
                    <TableCell className="hidden sm:table-cell text-sm">{DISPOSAL_METHOD_LABELS[row.method]}</TableCell>
                    <TableCell className="hidden md:table-cell text-sm">
                      <div>{row.buyerName ?? row.vendor ?? "—"}</div>
                      {row.buyerEmail ? <div className="text-xs text-muted-foreground">{row.buyerEmail}</div> : null}
                    </TableCell>
                    <TableCell className="hidden lg:table-cell text-right text-sm tabular-nums">
                      {row.proceedsMinor !== null && row.currency ? formatMinor(row.proceedsMinor, row.currency) : "—"}
                    </TableCell>
                    <TableCell className="text-sm">
                      <div>{WIPE_METHOD_LABELS[row.wipeMethod]}</div>
                      {row.wipeConfirmedAt ? <ToneBadge tone="good" className="mt-1">Confirmed</ToneBadge> : null}
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-sm">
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
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </Section>
    </Page>
  );
}
