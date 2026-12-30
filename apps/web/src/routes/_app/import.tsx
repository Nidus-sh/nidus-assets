import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import {
  CSV_IMPORT_MAX_CHARS,
  CSV_IMPORT_MAX_ROWS,
  CUSTOM_FIELD_COLUMN_PREFIX,
  csvNeedsMappingOrCleanup,
  importColumns,
  importTemplateCsv,
  readConvexError,
  type ImportKind,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useConvex, useMutation, useQuery } from "convex/react";
import { Download, FileUp, RefreshCw, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CsvImportMapper } from "~/components/csv-import-mapper";
import {
  Page,
  PageHeader,
  Section,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  formatWhen,
} from "~/components/page-kit";
import { PageSkeleton, TableSkeleton } from "~/components/loading";
import { FilePicker } from "~/components/file-picker";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { useFeature } from "~/lib/features";
import { ModuleOff } from "~/components/projects-kit";

export const Route = createFileRoute("/_app/import")({
  head: () => ({ meta: [{ title: "Import · Nidus" }] }),
  validateSearch: (search: Record<string, unknown>): { kind?: ImportKind } =>
    search.kind === "assets" || search.kind === "stock" ? { kind: search.kind } : {},
  component: ImportPage,
});

type Preview = {
  ok: boolean;
  rowCount: number;
  created: number;
  updated: number;
  unchanged: number;
  rows: Array<{ row: number; key: string; action: "create" | "update" | "unchanged"; changes: string[] }>;
  issues: Array<{ row: number | null; column: string | null; message: string }>;
  issuesCapped: boolean;
};

const ROWS_SHOWN = 100;

function ImportPage() {
  const on = useFeature("imports");
  if (on === undefined) return null;
  if (!on) return <ModuleOff feature="imports" />;
  return <ImportPageGated />;
}

function ImportPageGated() {
  const access = useMyAccess();
  const search = Route.useSearch();
  const navigate = useNavigate();
  if (access === undefined) {
    return <PageSkeleton variant="settings" label="Loading…" />;
  }
  const canAssets = access?.permissions.includes("assets.write") ?? false;
  const canStock = access?.permissions.includes("inventory.write") ?? false;
  if (!canAssets && !canStock) {
    return (
      <Alert>
        <AlertTitle>You cannot import</AlertTitle>
        <AlertDescription>
          Importing assets requires permission to write the catalog. Importing stock requires permission to move stock.
        </AlertDescription>
      </Alert>
    );
  }
  const kind: ImportKind =
    search.kind === "stock" && canStock ? "stock" : search.kind === "assets" && canAssets ? "assets" : canAssets ? "assets" : "stock";

  return (
    <Page>
      <PageHeader
        title="Import from CSV"
        description={`Create or update up to ${CSV_IMPORT_MAX_ROWS} rows at a time. A file imports completely or not at all.`}
        eyebrow={
          <Link to={kind === "assets" ? "/assets" : "/inventory"} className="hover:underline">
            ← {kind === "assets" ? "Assets" : "Inventory"}
          </Link>
        }
      />
      {canAssets && canStock ? (
        <Tabs value={kind} onValueChange={(next) => void navigate({ to: "/import", search: { kind: next as ImportKind } })}>
          <TabsList>
            <TabsTrigger value="assets">Assets</TabsTrigger>
            <TabsTrigger value="stock">Stock</TabsTrigger>
          </TabsList>
        </Tabs>
      ) : null}
      <Importer key={kind} kind={kind} />
    </Page>
  );
}

function Importer({ kind }: { kind: ImportKind }) {
  const convex = useConvex();
  const templateFields = useQuery(api.imports.assetTemplateFields, { kind });
  const recent = useQuery(api.imports.recent, { kind });
  const commitAssets = useMutation(api.imports.commitAssets);
  const commitStock = useMutation(api.imports.commitStock);
  const [file, setFile] = useState<{ name: string; text: string; key: number } | null>(null);
  const [activeCsv, setActiveCsv] = useState<string | null>(null);
  const [showMapper, setShowMapper] = useState(false);
  const [mapperDirty, setMapperDirty] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [checking, setChecking] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [done, setDone] = useState<Preview | null>(null);

  const customFields = templateFields?.fields ?? [];
  const noun = kind === "assets" ? "assets" : "stock";

  async function check(fileName: string, csvText: string) {
    setChecking(true);
    setPreview(null);
    setActiveCsv(csvText);
    setMapperDirty(false);
    try {
      const args = { csv: csvText, fileName };
      const result = kind === "assets"
        ? await convex.query(api.imports.previewAssets, args)
        : await convex.query(api.imports.previewStock, args);
      setPreview(result);
    } catch (error) {
      toast.error(readConvexError(error, "The file could not be checked."));
    } finally {
      setChecking(false);
    }
  }

  async function choose(picked: File | undefined) {
    setDone(null);
    setPreview(null);
    setActiveCsv(null);
    setMapperDirty(false);
    if (!picked) {
      setFile(null);
      setShowMapper(false);
      return;
    }
    if (picked.size > CSV_IMPORT_MAX_CHARS * 4) {
      toast.error("That file is too large. Split it into smaller files.");
      return;
    }
    const text = await picked.text();
    const next = { name: picked.name, text, key: Date.now() };
    setFile(next);
    const needsMapping = csvNeedsMappingOrCleanup(kind, text);
    setShowMapper(needsMapping);
    if (!needsMapping) {
      await check(next.name, next.text);
    }
  }

  async function commit() {
    if (!file || !activeCsv || mapperDirty) return;
    setCommitting(true);
    try {
      const args = { csv: activeCsv, fileName: file.name };
      const result = kind === "assets" ? await commitAssets(args) : await commitStock(args);
      if (!result.ok) {
        setPreview(result);
        toast.error("Nothing was imported. The data changed since the check; fix the rows below and try again.");
        return;
      }
      toast.success(`Imported ${file.name}: ${result.created} new, ${result.updated} updated.`);
      setDone(result);
      setPreview(null);
      setFile(null);
      setActiveCsv(null);
      setShowMapper(false);
      setMapperDirty(false);
    } catch (error) {
      toast.error(`Nothing was imported. ${readConvexError(error, "The import failed.")}`);
    } finally {
      setCommitting(false);
    }
  }

  function downloadTemplate() {
    const text = importTemplateCsv(kind, customFields.map((field) => field.key));
    const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `nidus-${kind}-template.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  const changing = preview ? preview.created + preview.updated : 0;

  return (
    <div className="flex flex-col gap-8">
      <Section
        title="1. Fill in the template"
        description={
          kind === "assets"
            ? "Rows whose asset tag already exists update that asset; other rows create one. Blank cells leave the current value alone."
            : "One row per SKU and location. A quantity sets on-hand there with an adjustment movement. Blank cells leave the current value alone."
        }
        actions={
          <Button type="button" variant="outline" onClick={downloadTemplate} disabled={templateFields === undefined}>
            <Download />
            Download template
          </Button>
        }
      >
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-48">Column</TableHead>
                <TableHead className="w-32">Required</TableHead>
                <TableHead>Format</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {importColumns(kind).map((column) => (
                <TableRow key={column.key}>
                  <TableCell className="font-mono text-xs">{column.key}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {column.required === "always" ? "Always" : column.required === "create" ? "New rows" : "No"}
                  </TableCell>
                  <TableCell className="text-sm whitespace-normal">{column.description}</TableCell>
                </TableRow>
              ))}
              {customFields.map((field) => (
                <TableRow key={field.key}>
                  <TableCell className="font-mono text-xs">{`${CUSTOM_FIELD_COLUMN_PREFIX}${field.key}`}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">By category</TableCell>
                  <TableCell className="text-sm whitespace-normal">
                    {field.label} ({field.fieldType}{field.fieldType === "boolean" ? ": yes or no" : ""}). Custom field of {field.categories.join(", ")}.
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableFrame>
      </Section>

      <Section
        title="2. Choose your CSV file"
        description="Upload a template CSV or any spreadsheet CSV to map columns, clean formats, and run a dry run before importing."
        actions={
          file ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={checking || committing}
                onClick={() => setShowMapper((open) => !open)}
              >
                <SlidersHorizontal />
                {showMapper ? "Hide column mapper" : "Map & clean columns"}
              </Button>
              {activeCsv ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={checking || committing || mapperDirty}
                  onClick={() => void check(file.name, activeCsv)}
                >
                  <RefreshCw />
                  Check again
                </Button>
              ) : null}
            </div>
          ) : null
        }
      >
        <FilePicker
          id="import-file"
          accept=".csv,text/csv"
          buttonLabel={kind === "assets" ? "Choose asset CSV" : "Choose stock CSV"}
          hint={`Any .csv file up to ${CSV_IMPORT_MAX_ROWS} rows. Template files run a dry run right away; other headers open the column mapper first.`}
          fileName={file?.name ?? null}
          disabled={checking || committing}
          onFile={(picked) => void choose(picked)}
        />
        {file ? (
          <div className={showMapper ? undefined : "hidden"}>
            <CsvImportMapper
              key={`${kind}:${file.key}`}
              kind={kind}
              fileName={file.name}
              rawCsv={file.text}
              checking={checking}
              disabled={committing}
              onDirtyChange={() => {
                if (preview) setMapperDirty(true);
              }}
              onRunDryRun={(canonicalCsv) => void check(file.name, canonicalCsv)}
            />
          </div>
        ) : null}
        {checking ? <p className="text-sm text-muted-foreground">Checking {file?.name}…</p> : null}
        {preview && mapperDirty ? (
          <Alert>
            <AlertTitle>Mapping changed</AlertTitle>
            <AlertDescription>
              Run the dry run again with your updated column mappings, cleanup rules, or overrides before committing.
            </AlertDescription>
          </Alert>
        ) : null}
        {preview ? <PreviewResult kind={kind} preview={preview} /> : null}
      </Section>

      {preview ? (
        <Section title="3. Import" description="Every row is written in one step. If anything fails, nothing is written.">
          {preview.ok ? (
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" disabled={committing || changing === 0 || mapperDirty} onClick={() => void commit()}>
                <FileUp />
                {committing
                  ? "Importing…"
                  : mapperDirty
                    ? "Run dry run again first"
                    : changing === 0
                      ? "Nothing to change"
                      : `Import ${changing} ${changing === 1 ? "row" : "rows"}`}
              </Button>
              <span className="text-sm text-muted-foreground">
                {preview.created} new, {preview.updated} updated, {preview.unchanged} unchanged.
              </span>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {showMapper
                ? "Adjust column mappings, cleanup rules, or cell overrides above and run the dry run again, or upload a fixed file."
                : "Fix the problems above in the file, or open Map & clean columns to adjust headers and formats."}
            </p>
          )}
        </Section>
      ) : null}

      {done ? (
        <Alert>
          <AlertTitle>Import complete</AlertTitle>
          <AlertDescription>
            {done.created} new, {done.updated} updated, {done.unchanged} unchanged.{" "}
            <Link to={kind === "assets" ? "/assets" : "/inventory"} className="underline">
              View {noun}
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}

      <Section title="Recent imports" description="Each import is also in the audit log.">
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>File</TableHead>
                <TableHead>By</TableHead>
                <TableHead className="text-right">New</TableHead>
                <TableHead className="text-right">Updated</TableHead>
                <TableHead className="text-right">Unchanged</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {recent === undefined ? (
                <TableSkeleton colSpan={6} label="Loading…" />
              ) : recent.runs.length === 0 ? (
                <TableMessage colSpan={6}>No {kind === "assets" ? "asset" : "stock"} imports yet.</TableMessage>
              ) : (
                recent.runs.map((run) => (
                  <TableRow key={run.id}>
                    <TableCell className="text-sm">{formatWhen(run.createdAt)}</TableCell>
                    <TableCell className="text-sm">{run.fileName ?? "—"}</TableCell>
                    <TableCell className="text-sm">{run.actorName}</TableCell>
                    <TableCell className="text-right tabular-nums">{run.created}</TableCell>
                    <TableCell className="text-right tabular-nums">{run.updated}</TableCell>
                    <TableCell className="text-right tabular-nums">{run.unchanged}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </Section>
    </div>
  );
}

function PreviewResult({ kind, preview }: { kind: ImportKind; preview: Preview }) {
  const actionTone = { create: "good", update: "info", unchanged: "muted" } as const;
  return (
    <div className="flex flex-col gap-4">
      <StatGrid className="lg:grid-cols-5">
        <StatTile label="Rows" value={preview.rowCount} />
        <StatTile label="New" value={preview.created} />
        <StatTile label="Updated" value={preview.updated} />
        <StatTile label="Unchanged" value={preview.unchanged} />
        <StatTile label="Problems" value={preview.issues.length} tone={preview.issues.length > 0 ? "bad" : "good"} />
      </StatGrid>
      {preview.issues.length > 0 ? (
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-20">Row</TableHead>
                <TableHead className="w-44">Column</TableHead>
                <TableHead>Problem</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {preview.issues.map((issue, index) => (
                <TableRow key={index}>
                  <TableCell className="tabular-nums">{issue.row ?? "File"}</TableCell>
                  <TableCell className="font-mono text-xs">{issue.column ?? "—"}</TableCell>
                  <TableCell className="text-sm whitespace-normal">{issue.message}</TableCell>
                </TableRow>
              ))}
              {preview.issuesCapped ? (
                <TableMessage colSpan={3}>More problems are not shown. Fix these and check again.</TableMessage>
              ) : null}
            </TableBody>
          </Table>
        </TableFrame>
      ) : (
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-20">Row</TableHead>
                <TableHead className="w-44">{kind === "assets" ? "Asset tag" : "SKU"}</TableHead>
                <TableHead className="w-32">Result</TableHead>
                <TableHead>Changes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {preview.rows.slice(0, ROWS_SHOWN).map((row) => (
                <TableRow key={row.row}>
                  <TableCell className="tabular-nums">{row.row}</TableCell>
                  <TableCell className="font-mono text-xs">{row.key}</TableCell>
                  <TableCell>
                    <ToneBadge tone={actionTone[row.action]}>
                      {row.action === "create" ? "New" : row.action === "update" ? "Update" : "Unchanged"}
                    </ToneBadge>
                  </TableCell>
                  <TableCell className="text-sm whitespace-normal">{row.changes.join(", ") || "—"}</TableCell>
                </TableRow>
              ))}
              {preview.rows.length > ROWS_SHOWN ? (
                <TableMessage colSpan={4}>{preview.rows.length - ROWS_SHOWN} more rows not shown.</TableMessage>
              ) : null}
            </TableBody>
          </Table>
        </TableFrame>
      )}
    </div>
  );
}
