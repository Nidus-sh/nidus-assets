import { useScoped } from "~/components/scope-notice";
import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import { formatMinor, readConvexError } from "@itam/shared";
import { createFileRoute, Link, Outlet, useMatch, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ChevronRight, FileText, Upload } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { invoiceFileError, invoiceFileType, invoiceSaveMessage, postInvoiceFile, prepareInvoiceFile, INVOICE_ACCEPT } from "~/lib/invoice-file";
import {
  Page,
  PageHeader,
  SearchInput,
  SortHeader,
  TableFrame,
  TableMessage,
  Toolbar,
  ariaSortFor,
  clickableRow,
  formatDate,
  type SortState,
} from "~/components/page-kit";
import { TableSkeleton } from "~/components/loading";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldLabel } from "~/components/ui/field";
import { FilePicker } from "~/components/file-picker";
import { SwitchField } from "~/components/switch-field";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { useFeature } from "~/lib/features";
import { useDebounced } from "~/lib/use-debounced";
import { ModuleOff } from "~/components/projects-kit";

export const Route = createFileRoute("/_app/invoices")({
  head: () => ({ meta: [{ title: "Invoices · Nidus" }] }),
  component: InvoicesPage,
});

function InvoicesPage() {
  const on = useFeature("invoices");
  if (on === undefined) return null;
  if (!on) return <ModuleOff feature="invoices" />;
  return <InvoicesPageGated />;
}

function InvoicesPageGated() {
  const detail = useMatch({ from: "/_app/invoices/$invoiceId", shouldThrow: false });
  if (detail) {
    return <Outlet />;
  }
  return <InvoicesList />;
}

type InvoiceSortKey = "invoice" | "file" | "amount" | "covers" | "created";

function InvoicesList() {
  const navigate = useNavigate();
  const access = useMyAccess();
  const [query, setQuery] = useState("");
  const [uploading, setUploading] = useState(false);
  const [sort, setSort] = useState<SortState<InvoiceSortKey>>({ key: "created", direction: "desc" });
  const debouncedQuery = useDebounced(query.trim(), 250);
  const listed = useQuery(api.invoices.search, access ? { query: debouncedQuery } : "skip");
  const scoped = useScoped();
  const canUpload =
    access?.permissions.some((permission) => permission === "assets.write" || permission === "inventory.write") ?? false;

  const rows = useMemo(() => {
    const dir = sort.direction === "asc" ? 1 : -1;
    return [...(listed?.invoices ?? [])].sort((left, right) => {
      switch (sort.key) {
        case "invoice":
          return (left.invoiceNumber ?? "").localeCompare(right.invoiceNumber ?? "") * dir;
        case "file": {
          const leftLabel = `${left.vendor ?? ""} ${left.fileName}`.trim();
          const rightLabel = `${right.vendor ?? ""} ${right.fileName}`.trim();
          return leftLabel.localeCompare(rightLabel) * dir;
        }
        case "amount":
          return ((left.amountMinor ?? -1) - (right.amountMinor ?? -1)) * dir;
        case "covers":
          return (left.assets.length + left.stock.length - (right.assets.length + right.stock.length)) * dir;
        case "created":
          return (left.createdAt - right.createdAt) * dir;
      }
    });
  }, [listed?.invoices, sort]);

  return (
    <Page>
      <PageHeader
        title="Invoices"
        description="One invoice can cover many assets and stock items. The file is stored once."
        actions={
          canUpload ? (
            <>
              {!scoped ? (
                <Button asChild variant="outline">
                  <Link to="/purchase-orders">Purchase orders</Link>
                </Button>
              ) : null}
              <Button type="button" onClick={() => setUploading(true)}>
                <Upload />
                Upload invoice
              </Button>
            </>
          ) : null
        }
      />
      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput value={query} onChange={setQuery} placeholder="Invoice number, file, asset tag, or SKU" className="sm:max-w-sm" />
        </Toolbar>
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead aria-sort={ariaSortFor(sort, "invoice")}>
                  <SortHeader column="invoice" sort={sort} onSort={setSort}>
                    Invoice
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden md:table-cell" aria-sort={ariaSortFor(sort, "file")}>
                  <SortHeader column="file" sort={sort} onSort={setSort}>
                    File
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden text-right lg:table-cell" aria-sort={ariaSortFor(sort, "amount")}>
                  <SortHeader column="amount" sort={sort} onSort={setSort} defaultDirection="desc" align="right">
                    Amount
                  </SortHeader>
                </TableHead>
                <TableHead aria-sort={ariaSortFor(sort, "covers")}>
                  <SortHeader column="covers" sort={sort} onSort={setSort} defaultDirection="desc">
                    Covers
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden text-right sm:table-cell" aria-sort={ariaSortFor(sort, "created")}>
                  <SortHeader column="created" sort={sort} onSort={setSort} defaultDirection="desc" align="right">
                    Added
                  </SortHeader>
                </TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {listed === undefined ? (
                <TableSkeleton colSpan={6} label="Loading invoices…" />
              ) : rows.length === 0 ? (
                <TableMessage colSpan={6}>
                  {debouncedQuery ? "No invoice matches that search." : "No invoices yet. Upload one to start the library."}
                </TableMessage>
              ) : (
                rows.map((invoice) => (
                  <TableRow
                    key={invoice.id}
                    {...clickableRow(() => void navigate({ to: "/invoices/$invoiceId", params: { invoiceId: invoice.id } }))}
                  >
                    <TableCell>
                      <div className="flex items-center gap-3">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                          <FileText className="size-4" />
                        </span>
                        <Link
                          to="/invoices/$invoiceId"
                          params={{ invoiceId: invoice.id }}
                          className="font-medium hover:underline"
                        >
                          {invoice.invoiceNumber ?? "No number"}
                        </Link>
                      </div>
                    </TableCell>
                    <TableCell className="hidden max-w-[16rem] truncate text-muted-foreground md:table-cell">
                      {invoice.vendor ? <span className="text-foreground">{invoice.vendor} · </span> : null}
                      {invoice.fileName}
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums lg:table-cell">
                      {invoice.amountMinor !== null && invoice.currency ? (
                        formatMinor(invoice.amountMinor, invoice.currency)
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-wrap gap-1">
                        {invoice.assets.length > 0 ? (
                          <ToneBadge tone="info">
                            {invoice.assets.length}
                            {invoice.moreAssets ? "+" : ""} asset{invoice.assets.length === 1 && !invoice.moreAssets ? "" : "s"}
                          </ToneBadge>
                        ) : null}
                        {invoice.stock.length > 0 ? (
                          <ToneBadge tone="good">
                            {invoice.stock.length}
                            {invoice.moreStock ? "+" : ""} stock item{invoice.stock.length === 1 && !invoice.moreStock ? "" : "s"}
                          </ToneBadge>
                        ) : null}
                        {invoice.assets.length === 0 && invoice.stock.length === 0 ? (
                          <ToneBadge tone="warn">Not linked</ToneBadge>
                        ) : null}
                      </span>
                    </TableCell>
                    <TableCell className="hidden text-right text-muted-foreground sm:table-cell">
                      {formatDate(invoice.createdAt)}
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
        {listed?.capped ? (
          <p className="text-sm text-muted-foreground">Showing the first matches. Search to narrow the list.</p>
        ) : null}
      </div>

      <Dialog open={uploading} onOpenChange={setUploading}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Upload invoice</DialogTitle>
            <DialogDescription>
              PDF, JPEG, PNG, or WebP, up to 25 MB. The same file or invoice number links the invoice already on file.
            </DialogDescription>
          </DialogHeader>
          <UploadInvoiceForm onDone={() => setUploading(false)} />
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function UploadInvoiceForm({ onDone }: { onDone: () => void }) {
  const generateUploadUrl = useMutation(api.invoices.generateUploadUrl);
  const save = useMutation(api.invoices.save);
  const startRead = useMutation(api.invoiceImport.start);
  const readingState = useQuery(api.invoiceImport.enabled, {});
  const readingEnabled = readingState ?? false;
  const navigate = useNavigate();
  const [readItems, setReadItems] = useState(true);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  async function upload(event: FormEvent) {
    event.preventDefault();
    if (!file) {
      toast.error("Choose an invoice file.");
      return;
    }
    const problem = invoiceFileError(file);
    const contentType = invoiceFileType(file);
    if (problem || !contentType) {
      toast.error(problem ?? "Invoices must be a PDF or an image (JPEG, PNG, or WebP).");
      return;
    }
    setBusy(true);
    try {
      const { uploadUrl } = await generateUploadUrl({});
      const ready = await prepareInvoiceFile(file);
      const storageId = await postInvoiceFile(ready, uploadUrl);
      const result = await save({
        storageId,
        fileName: ready.name,
        contentType: invoiceFileType(ready) ?? contentType,
        ...(invoiceNumber.trim() ? { invoiceNumber: invoiceNumber.trim() } : {}),
      });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      onDone();
      if (readingEnabled && readItems) {
        toast.success(invoiceSaveMessage(result));
        await startRead({ invoiceId: result.invoiceId });
        void navigate({ to: "/invoices/$invoiceId", params: { invoiceId: result.invoiceId } });
      } else {
        toast.success(invoiceSaveMessage(result), {
          action: {
            label: "Open",
            onClick: () => void navigate({ to: "/invoices/$invoiceId", params: { invoiceId: result.invoiceId } }),
          },
        });
      }
    } catch (error) {
      toast.error(readConvexError(error, "Invoice upload failed."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => void upload(event)}>
      <Field>
        <FieldLabel htmlFor="invoice-file">Invoice file</FieldLabel>
        <FilePicker
          id="invoice-file"
          accept={INVOICE_ACCEPT}
          buttonLabel="Choose invoice file"
          hint="PDF, JPEG, PNG, or WebP, up to 25 MB."
          fileName={file?.name ?? null}
          onFile={setFile}
        />
      </Field>
      <Field className="max-w-56">
        <FieldLabel htmlFor="invoice-number">Invoice number</FieldLabel>
        <Input
          id="invoice-number"
          value={invoiceNumber}
          onChange={(event) => setInvoiceNumber(event.target.value)}
          placeholder="INV-1042"
          autoComplete="off"
        />
      </Field>
      {readingEnabled ? (
        <SwitchField
          id="invoice-read"
          label="Read the invoice and suggest assets and stock (you confirm every line)"
          checked={readItems}
          onCheckedChange={setReadItems}
        />
      ) : readingState === false ? (
        <p className="text-sm text-muted-foreground">
          To pull assets and stock out of an invoice, an administrator adds the company&apos;s AI key under{" "}
          <Link to="/admin/ai" className="text-primary underline-offset-4 hover:underline">
            Administration → AI
          </Link>
          .
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button type="submit" disabled={busy}>
          {busy ? <Spinner /> : null}
          Upload
        </Button>
      </div>
    </form>
  );
}
