import { FieldReports } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import {
  ASSET_STATUSES,
  ASSET_STATUS_LABELS,
  REPORT_FAMILIES,
  REPORT_FAMILY_LABELS,
  readConvexError,
  type AssetStatus,
  type ReportFamily,
} from "@itam/shared";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useConvex, useMutation, useQuery } from "convex/react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useScoped } from "~/components/scope-notice";
import { PageSkeleton } from "~/components/loading";
import { CheckField } from "~/components/check-field";
import { FileDown, FileSpreadsheet, X } from "lucide-react";
import { FilterSelect, Page, PageHeader, TableFrame, TableMessage, Toolbar } from "~/components/page-kit";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";

export const Route = createFileRoute("/_app/reports")({
  component: ReportsPage,
});

function ReportsPage() {
  const access = useMyAccess();
  const scoped = useScoped();
  const allowed = access?.permissions.includes("reports.read") ?? false;
  const convex = useConvex();
  const [family, setFamily] = useState<ReportFamily>("assets");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [status, setStatus] = useState<AssetStatus | "">("");
  const [warrantyDays, setWarrantyDays] = useState("");
  const [name, setName] = useState("");
  const [exportingFormat, setExportingFormat] = useState<null | "excel" | "pdf">(null);
  const warrantyWithinDays = warrantyWindow(warrantyDays);
  const filters = useMemo(
    () => ({
      includeArchived,
      ...(status ? { assetStatus: status } : {}),
      ...(warrantyWithinDays ? { warrantyWithinDays } : {}),
    }),
    [includeArchived, status, warrantyWithinDays],
  );
  const report = useQuery(api.reporting.run, allowed ? { family, filters } : "skip");
  const saved = useQuery(api.reporting.listSaved, allowed ? {} : "skip");
  const save = useMutation(api.reporting.save);
  const removeSaved = useMutation(api.reporting.removeSaved);

  async function downloadExport(format: "excel" | "pdf") {
    if (exportingFormat) return;
    setExportingFormat(format);
    try {
      const exported = await convex.query(api.reporting.exportDocument, { family, filters, format });
      const blob = new Blob([exported.body], { type: exported.contentType });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = exported.filename;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(readConvexError(error, `Could not export ${format.toUpperCase()}.`));
    } finally {
      setExportingFormat(null);
    }
  }

  if (access === undefined || (allowed && (report === undefined || saved === undefined))) {
    return <PageSkeleton variant="list" label="Loading reports…" />;
  }
  if (!allowed || !report || !saved) {
    return (
      <Alert>
        <AlertTitle>Reports are closed</AlertTitle>
        <AlertDescription>Saved filters and exports require the reports permission.</AlertDescription>
      </Alert>
    );
  }

  return (
    <Page>
      <PageHeader
        title="Reports"
        description="Asset, custody, stock, and financial views for this company. Archived rows stay out until you include them."
        actions={
          <>
            {!scoped ? (
              <>
                <Button variant="outline" asChild>
                  <Link to="/reports/posture">Endpoint posture</Link>
                </Button>
                <Button variant="outline" asChild>
                  <Link to="/reports/hygiene">Fleet hygiene</Link>
                </Button>
                <Button variant="outline" asChild>
                  <Link to="/reports/monthly">Monthly summary</Link>
                </Button>
                <Button variant="outline" asChild>
                  <Link to="/budgets" search={{ view: "refresh" }}>Hardware refresh</Link>
                </Button>
              </>
            ) : null}
            <Button
              type="button"
              variant="outline"
              disabled={exportingFormat !== null}
              onClick={() => void downloadExport("excel")}
            >
              <FileSpreadsheet />
              {exportingFormat === "excel" ? "Exporting…" : "Excel"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={exportingFormat !== null}
              onClick={() => void downloadExport("pdf")}
            >
              <FileDown />
              {exportingFormat === "pdf" ? "Exporting…" : "PDF"}
            </Button>
          </>
        }
      />

      <Tabs value={family} onValueChange={(value) => setFamily(value as ReportFamily)} className="gap-4">
        <TabsList className="w-full justify-start overflow-x-auto overflow-y-hidden [scrollbar-width:none] sm:w-auto">
          {REPORT_FAMILIES.map((item) => (
            <TabsTrigger key={item} value={item}>
              {REPORT_FAMILY_LABELS[item]}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="flex min-w-0 flex-col gap-3">
          <Toolbar>
            <FilterSelect
              id="report-status"
              ariaLabel="Status"
              value={status}
              onValueChange={(value) => setStatus(value as AssetStatus | "")}
              placeholder="Any status"
              options={[
                { value: "", label: "Any status" },
                ...ASSET_STATUSES.map((item) => ({ value: item, label: ASSET_STATUS_LABELS[item] })),
              ]}
            />
            <div className="flex items-center gap-2">
              <Input
                id="report-warranty"
                aria-label="Warranty ends within days"
                value={warrantyDays}
                onChange={(event) => setWarrantyDays(event.target.value)}
                inputMode="numeric"
                placeholder="Any"
                className="w-20"
              />
              <span className="text-sm text-muted-foreground">days to warranty end</span>
            </div>
            <CheckField
              id="report-archived"
              label="Include archived"
              checked={includeArchived}
              onCheckedChange={setIncludeArchived}
            />
          </Toolbar>
          {report.summary.length > 0 ? <p className="text-sm text-muted-foreground">{report.summary.join(" ")}</p> : null}
          <TableFrame className="overflow-x-auto">
            <Table stack={false}>
              <TableHeader>
                <TableRow>
                  {report.headers.map((header) => (
                    <TableHead key={header}>{header}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {report.rows.length === 0 ? (
                  <TableMessage colSpan={Math.max(1, report.headers.length)}>No rows for this filter.</TableMessage>
                ) : (
                  report.rows.map((row, index) => (
                    <TableRow key={`${row[0] ?? "row"}-${index}`}>
                      {row.map((cell, cellIndex) => (
                        <TableCell key={`${cellIndex}-${cell}`} className={cellIndex === 0 ? "font-medium" : undefined}>
                          {cell}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
          {report.capped ? (
            <p className="text-sm text-muted-foreground">This view is capped. Exports include a wider cap.</p>
          ) : null}
        </div>

        <aside className="flex flex-col gap-3">
          <div>
            <h2 className="text-sm font-medium">Saved filters</h2>
            <p className="text-xs text-muted-foreground">Only you can see these.</p>
          </div>
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void save({ name, family, filters })
                .then(() => {
                  setName("");
                  toast.success("Filter saved.");
                })
                .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the filter.")));
            }}
          >
            <Input value={name} placeholder="Name this view" aria-label="Filter name" onChange={(event) => setName(event.target.value)} />
            <Button type="submit" variant="outline" disabled={!name.trim()}>
              Save
            </Button>
          </form>
          {saved.saved.length === 0 ? (
            <p className="text-sm text-muted-foreground">No saved filters yet.</p>
          ) : (
            <ul className="divide-y rounded-lg border text-sm">
              {saved.saved.map((item) => (
                <li key={item.id} className="flex items-center gap-1 pr-1">
                  <button
                    type="button"
                    className="min-w-0 flex-1 px-3 py-2 text-left hover:bg-accent/50"
                    onClick={() => {
                      setFamily(item.family);
                      setIncludeArchived(item.filters.includeArchived);
                      setStatus(item.filters.assetStatus ?? "");
                      setWarrantyDays(item.filters.warrantyWithinDays ? String(item.filters.warrantyWithinDays) : "");
                    }}
                  >
                    <div className="truncate font-medium">{item.name}</div>
                    <div className="text-xs text-muted-foreground">{REPORT_FAMILY_LABELS[item.family]}</div>
                  </button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-8 shrink-0"
                    aria-label={`Remove ${item.name}`}
                    onClick={() => {
                      void removeSaved({ savedId: item.id }).catch((error: unknown) =>
                        toast.error(readConvexError(error, "Could not remove the filter.")),
                      );
                    }}
                  >
                    <X />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>
      <FieldReports />
    </Page>
  );
}

function warrantyWindow(value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 3650) {
    return undefined;
  }
  return parsed;
}
