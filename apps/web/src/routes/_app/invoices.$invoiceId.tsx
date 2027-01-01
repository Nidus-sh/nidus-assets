import { OrderInvoice } from "~/components/order-invoice";
import { useScoped } from "~/components/scope-notice";
import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import { formatMinor, readConvexError } from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ExternalLink, FileUp, Link2, Pencil, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ItemSearchPicker } from "~/components/item-search-picker";
import {
  Page,
  PageHeader,
  Section,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  clickableRow,
  formatDate,
} from "~/components/page-kit";
import { PageSkeleton } from "~/components/loading";
import { InvoiceReview } from "~/components/invoice-review";
import { isoDate, utcDateMs } from "~/components/category-fields";
import { MoneyFields, moneyDraft, readMoney } from "~/components/money-fields";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { FilePicker } from "~/components/file-picker";
import { Spinner } from "~/components/ui/spinner";
import { INVOICE_ACCEPT, invoiceFileError, invoiceFileType, postInvoiceFile, prepareInvoiceFile } from "~/lib/invoice-file";
import { Input } from "~/components/ui/input";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { RecordProjects } from "~/components/record-projects";
import { useFeature } from "~/lib/features";
import { ModuleOff } from "~/components/projects-kit";

export const Route = createFileRoute("/_app/invoices/$invoiceId")({
  head: () => ({ meta: [{ title: "Invoice · Nidus" }] }),
  component: InvoicePage,
});

function InvoicePage() {
  const { invoiceId } = Route.useParams();
  const on = useFeature("invoices");
  if (on === undefined) return null;
  if (!on) return <ModuleOff feature="invoices" />;
  return <InvoicePageGated key={invoiceId} />;
}

function InvoicePageGated() {
  const { invoiceId } = Route.useParams();
  const navigate = useNavigate();
  const access = useMyAccess();
  const invoice = useQuery(api.invoices.get, access ? { invoiceId: invoiceId as Id<"invoices"> } : "skip");
  const unlink = useMutation(api.invoices.unlink);
  const [busy, setBusy] = useState(false);
  const [linking, setLinking] = useState(false);
  const [editing, setEditing] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const canReadAssets = access?.permissions.includes("assets.read") ?? false;
  const canReadStock = access?.permissions.includes("inventory.read") ?? false;
  const canWriteAssets = access?.permissions.includes("assets.write") ?? false;
  const canWriteStock = access?.permissions.includes("inventory.write") ?? false;
  const canLink = (canReadAssets && canWriteAssets) || (canReadStock && canWriteStock);
  const scoped = useScoped();
  const canEdit = canWriteAssets || canWriteStock;

  async function remove(target: { assetId: Id<"assets"> } | { stockItemId: Id<"stockItems"> }) {
    setBusy(true);
    try {
      await unlink({ invoiceId: invoiceId as Id<"invoices">, ...target });
      toast.success("Unlinked. The invoice stays in the library.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not unlink the invoice."));
    } finally {
      setBusy(false);
    }
  }

  if (invoice === undefined) {
    return <PageSkeleton variant="detail" label="Loading invoice…" />;
  }
  if (invoice === null) {
    return (
      <Page>
        <PageHeader
          eyebrow={
            <Link to="/invoices" className="hover:text-foreground hover:underline">
              Invoices
            </Link>
          }
          title="Invoice not found"
          description="This invoice was not found in your company."
        />
      </Page>
    );
  }

  const isPdf = invoice.contentType === "application/pdf";
  const isImage = invoice.contentType.startsWith("image/");
  const nothingLinked = invoice.assets.length === 0 && invoice.stock.length === 0;

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="invoices" to="/invoices" className="hover:text-foreground hover:underline">
            Invoices
          </Link>,
          invoice.invoiceNumber ?? invoice.fileName,
        ]}
        title={invoice.invoiceNumber ?? "No number"}
        description={[
          invoice.vendor,
          invoice.invoiceDate !== null ? `dated ${formatDate(invoice.invoiceDate)}` : null,
          invoice.fileName,
          `added ${formatDate(invoice.createdAt)}`,
        ]
          .filter(Boolean)
          .join(" · ")}
        actions={
          <>
            {invoice.url ? (
              <Button asChild variant="outline">
                <a href={invoice.url} target="_blank" rel="noreferrer">
                  <ExternalLink />
                  Open file
                </a>
              </Button>
            ) : null}
            {canEdit ? (
              <>
                <Button type="button" variant="outline" onClick={() => setReplacing(true)}>
                  <FileUp />
                  Replace file
                </Button>
                <Button type="button" variant="outline" onClick={() => setEditing(true)}>
                  <Pencil />
                  Edit invoice
                </Button>
              </>
            ) : null}
            {canLink ? (
              <Button type="button" onClick={() => setLinking(true)}>
                <Link2 />
                Link items
              </Button>
            ) : null}
          </>
        }
      />

      <StatGrid>
        <StatTile
          label="Amount"
          value={
            invoice.amountMinor !== null && invoice.currency ? (
              <span className="tabular-nums">{formatMinor(invoice.amountMinor, invoice.currency)}</span>
            ) : (
              <span className="text-lg">Not recorded</span>
            )
          }
          hint={invoice.amountMinor === null && canEdit ? "Add it from Edit invoice" : undefined}
          {...(canEdit ? { onClick: () => setEditing(true) } : {})}
        />
        <StatTile
          label="Assets"
          value={`${invoice.assets.length}${invoice.moreAssets ? "+" : ""}`}
          hint="Covered by this invoice"
        />
        <StatTile
          label="Stock items"
          value={`${invoice.stock.length}${invoice.moreStock ? "+" : ""}`}
          hint="Covered by this invoice"
        />
        <StatTile
          label="File"
          value={<span className="text-lg">{isPdf ? "PDF" : isImage ? "Image" : "File"}</span>}
          tone={nothingLinked ? "warn" : undefined}
          hint={nothingLinked ? "Not linked to anything yet" : undefined}
        />
      </StatGrid>

      {canEdit && !scoped ? <OrderInvoice invoiceId={invoice.id} linked={invoice.hasPurchaseOrder} /> : null}
      <InvoiceReview invoice={invoice} canWriteAssets={canWriteAssets} canWriteStock={canWriteStock} />

      <RecordProjects kind="invoice" targetId={invoice.id} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Section title="Covers">
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Item</TableHead>
                  <TableHead className="hidden sm:table-cell">Type</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {nothingLinked ? (
                  <TableMessage colSpan={3}>Nothing is linked to this invoice yet.</TableMessage>
                ) : (
                  <>
                    {invoice.assets.map((asset) => (
                      <TableRow
                        key={asset.id}
                        {...(canReadAssets
                          ? clickableRow(() => void navigate({ to: "/assets/$assetId", params: { assetId: asset.id } }))
                          : {})}
                      >
                        <TableCell>
                          {canReadAssets ? (
                            <Link
                              to="/assets/$assetId"
                              params={{ assetId: asset.id }}
                              className="block font-medium hover:underline"
                            >
                              {asset.name}
                            </Link>
                          ) : (
                            <div className="font-medium">{asset.name}</div>
                          )}
                          <div className="font-mono text-xs text-muted-foreground">{asset.assetTag}</div>
                        </TableCell>
                        <TableCell className="hidden sm:table-cell">
                          <ToneBadge tone="info">Asset</ToneBadge>
                        </TableCell>
                        <TableCell>
                          {canWriteAssets && !asset.fromOrder ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-8"
                              aria-label={`Unlink ${asset.assetTag}`}
                              disabled={busy}
                              onClick={(event) => {
                                event.stopPropagation();
                                void remove({ assetId: asset.id });
                              }}
                            >
                              <X />
                            </Button>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                    {invoice.stock.map((item) => (
                      <TableRow
                        key={item.id}
                        {...(canReadStock
                          ? clickableRow(() => void navigate({ to: "/inventory/$itemId", params: { itemId: item.id } }))
                          : {})}
                      >
                        <TableCell>
                          {canReadStock ? (
                            <Link
                              to="/inventory/$itemId"
                              params={{ itemId: item.id }}
                              className="block font-medium hover:underline"
                            >
                              {item.name}
                            </Link>
                          ) : (
                            <div className="font-medium">{item.name}</div>
                          )}
                          <div className="font-mono text-xs text-muted-foreground">{item.sku}</div>
                        </TableCell>
                        <TableCell className="hidden sm:table-cell">
                          <ToneBadge tone="good">Stock</ToneBadge>
                        </TableCell>
                        <TableCell>
                          {canWriteStock && !item.fromOrder ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-8"
                              aria-label={`Unlink ${item.sku}`}
                              disabled={busy}
                              onClick={(event) => {
                                event.stopPropagation();
                                void remove({ stockItemId: item.id });
                              }}
                            >
                              <X />
                            </Button>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </>
                )}
              </TableBody>
            </Table>
          </TableFrame>
          {invoice.moreAssets || invoice.moreStock ? (
            <p className="text-sm text-muted-foreground">More items are linked than shown here.</p>
          ) : null}
        </Section>

        <Section title="Preview">
          {invoice.url && isPdf ? (
            <iframe
              title={`Invoice ${invoice.invoiceNumber ?? invoice.fileName}`}
              src={invoice.url}
              className="h-[22rem] w-full rounded-lg border bg-muted sm:h-[36rem]"
            />
          ) : invoice.url && isImage ? (
            <img src={invoice.url} alt={invoice.fileName} className="w-full rounded-lg border object-contain" />
          ) : (
            <p className="rounded-lg border px-4 py-10 text-center text-sm text-muted-foreground">No preview for this file.</p>
          )}
        </Section>
      </div>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit invoice</DialogTitle>
            <DialogDescription>The number, file name, and what the invoice says. Leave a field blank to clear it.</DialogDescription>
          </DialogHeader>
          {editing ? <InvoiceDetailsForm invoice={invoice} onSaved={() => setEditing(false)} /> : null}
        </DialogContent>
      </Dialog>

      <Dialog open={replacing} onOpenChange={setReplacing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Replace file</DialogTitle>
            <DialogDescription>
              Upload a corrected or clearer copy. Links, number, amount, date, and vendor stay; the current file is deleted.
            </DialogDescription>
          </DialogHeader>
          {replacing ? <ReplaceFileForm invoice={invoice} onDone={() => setReplacing(false)} /> : null}
        </DialogContent>
      </Dialog>

      <Dialog open={linking} onOpenChange={setLinking}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Link items</DialogTitle>
            <DialogDescription>Search, then link. One invoice can cover many assets and stock items.</DialogDescription>
          </DialogHeader>
          <LinkPicker
            invoiceId={invoiceId as Id<"invoices">}
            linkedAssetIds={invoice.assets.map((row) => row.id)}
            linkedStockIds={invoice.stock.map((row) => row.id)}
            showAssets={canReadAssets && canWriteAssets}
            showStock={canReadStock && canWriteStock}
          />
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function InvoiceDetailsForm({
  invoice,
  onSaved,
}: {
  invoice: {
    id: Id<"invoices">;
    invoiceNumber: string | null;
    fileName: string;
    amountMinor: number | null;
    currency: string | null;
    invoiceDate: number | null;
    vendor: string | null;
  };
  onSaved: () => void;
}) {
  const rename = useMutation(api.invoices.update);
  const save = useMutation(api.invoices.setDetails);
  const [invoiceNumber, setInvoiceNumber] = useState(invoice.invoiceNumber ?? "");
  const [fileName, setFileName] = useState(invoice.fileName);
  const [amount, setAmount] = useState(() => moneyDraft(invoice.amountMinor, invoice.currency));
  const [date, setDate] = useState(() => isoDate(invoice.invoiceDate));
  const [vendor, setVendor] = useState(invoice.vendor ?? "");
  const [busy, setBusy] = useState(false);

  async function submit() {
    const money = readMoney(amount, "Amount");
    if (!money.ok) {
      toast.error(money.error);
      return;
    }
    const invoiceDate = date ? utcDateMs(date) : null;
    if (invoiceDate === undefined) {
      toast.error("Invoice date is not a date.");
      return;
    }
    if (!fileName.trim()) {
      toast.error("A file name is required.");
      return;
    }
    setBusy(true);
    try {
      if (fileName.trim() !== invoice.fileName || (invoiceNumber.trim() || null) !== invoice.invoiceNumber) {
        await rename({ invoiceId: invoice.id, fileName, invoiceNumber: invoiceNumber.trim() || null });
      }
      await save({
        invoiceId: invoice.id,
        amountMinor: money.value?.minor ?? null,
        currency: money.value?.currency ?? null,
        invoiceDate,
        vendor: vendor.trim() || null,
      });
      toast.success("Invoice saved.");
      onSaved();
    } catch (error) {
      toast.error(readConvexError(error, "Could not save the invoice."));
    } finally {
      setBusy(false);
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
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="invoice-number">Invoice number</FieldLabel>
          <Input
            id="invoice-number"
            value={invoiceNumber}
            maxLength={64}
            autoComplete="off"
            onChange={(event) => setInvoiceNumber(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="invoice-file-name">File name</FieldLabel>
          <Input
            id="invoice-file-name"
            value={fileName}
            maxLength={120}
            autoComplete="off"
            required
            onChange={(event) => setFileName(event.target.value)}
          />
        </Field>
      </div>
      <MoneyFields id="invoice-amount" label="Total" value={amount} onChange={setAmount} placeholder="2598.00" />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="invoice-date">Invoice date</FieldLabel>
          <Input id="invoice-date" type="date" value={date} onChange={(event) => setDate(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="invoice-vendor">Vendor</FieldLabel>
          <Input
            id="invoice-vendor"
            value={vendor}
            maxLength={120}
            autoComplete="off"
            onChange={(event) => setVendor(event.target.value)}
          />
        </Field>
      </div>
      <div className="flex justify-end">
        <Button type="submit" disabled={busy}>
          Save
        </Button>
      </div>
    </form>
  );
}

/** Name for the new file: the current name with the new file's extension. */
function nameForReplacement(current: string, contentType: string) {
  const ext = contentType === "application/pdf" ? ".pdf" : contentType === "image/png" ? ".png" : contentType === "image/webp" ? ".webp" : ".jpg";
  return `${current.replace(/\.(pdf|png|jpe?g|webp)$/i, "")}${ext}`;
}

function ReplaceFileForm({
  invoice,
  onDone,
}: {
  invoice: { id: Id<"invoices">; fileName: string };
  onDone: () => void;
}) {
  const generateUploadUrl = useMutation(api.invoices.generateUploadUrl);
  const replace = useMutation(api.invoices.replaceFile);
  const [file, setFile] = useState<File | null>(null);
  const [fileName, setFileName] = useState(invoice.fileName);
  const [busy, setBusy] = useState(false);

  function pick(next: File) {
    const problem = invoiceFileError(next);
    if (problem) {
      toast.error(problem);
      return;
    }
    setFile(next);
    const type = invoiceFileType(next);
    if (type) setFileName((current) => nameForReplacement(current.trim() || invoice.fileName, type));
  }

  async function submit() {
    if (!file) {
      toast.error("Choose the new file.");
      return;
    }
    setBusy(true);
    try {
      const { uploadUrl } = await generateUploadUrl({});
      const ready = await prepareInvoiceFile(file);
      const storageId = await postInvoiceFile(ready, uploadUrl);
      const contentType = invoiceFileType(ready) ?? invoiceFileType(file) ?? "application/pdf";
      const result = await replace({
        invoiceId: invoice.id,
        storageId,
        fileName: nameForReplacement(fileName.trim() || invoice.fileName, contentType),
        contentType,
      });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success("File replaced.");
      onDone();
    } catch (error) {
      toast.error(readConvexError(error, "Could not replace the file."));
    } finally {
      setBusy(false);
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
      <FilePicker
        id="invoice-replace-file"
        accept={INVOICE_ACCEPT}
        buttonLabel="Choose new file"
        hint="PDF, JPEG, PNG, or WebP, up to 25 MB."
        fileName={file?.name ?? null}
        disabled={busy}
        onFile={pick}
      />
      <Field>
        <FieldLabel htmlFor="invoice-replace-name">File name</FieldLabel>
        <Input
          id="invoice-replace-name"
          value={fileName}
          maxLength={120}
          autoComplete="off"
          onChange={(event) => setFileName(event.target.value)}
        />
        <FieldDescription>Keeps the current name unless you change it. The extension follows the new file.</FieldDescription>
      </Field>
      <div className="flex justify-end">
        <Button type="submit" disabled={busy || !file}>
          {busy ? <Spinner /> : <FileUp />}
          Replace file
        </Button>
      </div>
    </form>
  );
}

function LinkPicker({
  invoiceId,
  linkedAssetIds,
  linkedStockIds,
  showAssets,
  showStock,
}: {
  invoiceId: Id<"invoices">;
  linkedAssetIds: string[];
  linkedStockIds: string[];
  showAssets: boolean;
  showStock: boolean;
}) {
  const link = useMutation(api.invoices.link);
  const [busy, setBusy] = useState(false);

  async function run(target: { assetId: Id<"assets"> } | { stockItemId: Id<"stockItems"> }) {
    setBusy(true);
    try {
      const result = await link({ invoiceId, ...target });
      toast.success(result.alreadyLinked ? "Already linked to this invoice." : "Linked.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not link the invoice."));
    } finally {
      setBusy(false);
    }
  }

  const assetPane = (
    <Field>
      <FieldLabel htmlFor="invoice-link-asset">Asset</FieldLabel>
      <ItemSearchPicker
        id="invoice-link-asset"
        kind="asset"
        selected={null}
        placeholder="Choose an asset to link"
        excludeIds={linkedAssetIds}
        disabled={busy}
        onPick={(hit) => void run({ assetId: hit.id as Id<"assets"> })}
      />
      <FieldDescription>
        {linkedAssetIds.length > 0
          ? `${linkedAssetIds.length} ${linkedAssetIds.length === 1 ? "asset" : "assets"} currently linked. Pick another to add it.`
          : "Recent active assets appear immediately. Type to search by tag, serial, or name."}
      </FieldDescription>
    </Field>
  );

  const stockPane = (
    <Field>
      <FieldLabel htmlFor="invoice-link-stock">Stock item</FieldLabel>
      <ItemSearchPicker
        id="invoice-link-stock"
        kind="stock"
        selected={null}
        placeholder="Choose a stock item to link"
        excludeIds={linkedStockIds}
        disabled={busy}
        onPick={(hit) => void run({ stockItemId: hit.id as Id<"stockItems"> })}
      />
      <FieldDescription>
        {linkedStockIds.length > 0
          ? `${linkedStockIds.length} stock ${linkedStockIds.length === 1 ? "item" : "items"} currently linked. Pick another to add it.`
          : "Recent active stock items appear immediately. Type to search by SKU or name."}
      </FieldDescription>
    </Field>
  );

  if (showAssets && showStock) {
    return (
      <Tabs defaultValue="assets" className="gap-3">
        <TabsList>
          <TabsTrigger value="assets">Assets</TabsTrigger>
          <TabsTrigger value="stock">Stock</TabsTrigger>
        </TabsList>
        <TabsContent value="assets">{assetPane}</TabsContent>
        <TabsContent value="stock">{stockPane}</TabsContent>
      </Tabs>
    );
  }
  return showAssets ? assetPane : stockPane;
}
