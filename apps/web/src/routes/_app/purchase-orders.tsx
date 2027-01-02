import { Differences } from "~/components/order-invoice";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  DELIVERY_ASSET_LIMIT,
  PURCHASE_STATUS,
  deliveryDraft,
  deliveryInput,
  formatMinor,
  orderLineInput,
  readConvexError,
  type OrderDraftLine,
  type DeliveryDraft,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Camera, ChevronRight, Plus, Trash2 } from "lucide-react";
import { lazy, Suspense, useMemo, useState } from "react";
import { toast } from "sonner";
import { useMyAccess } from "~/components/access-gate";
import { LocationPicker } from "~/components/catalog-pickers";
import { CustomFieldControl, shownValue } from "~/components/category-fields";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { ItemSearchPicker } from "~/components/item-search-picker";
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
  type SortState,
} from "~/components/page-kit";
import { ModuleOff } from "~/components/projects-kit";
import { useScoped } from "~/components/scope-notice";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { VendorInput } from "~/components/vendor-picker";
import { Textarea } from "~/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { useFeature } from "~/lib/features";
import { useDebounced } from "~/lib/use-debounced";

const CameraScanner = lazy(() =>
  import("./scan").then((module) => ({ default: module.CameraScanner })),
);

export const Route = createFileRoute("/_app/purchase-orders")({
  validateSearch: (s: Record<string, unknown>): { order?: string } => (typeof s.order === "string" ? { order: s.order } : {}),
  head: () => ({ meta: [{ title: "Purchase orders · Nidus" }] }),
  component: Orders,
});
type Order = FunctionReturnType<typeof api.purchaseOrders.get>;
type Draft = OrderDraftLine<Id<"categories">, Id<"stockItems">>;
function Orders() {
  const enabled = useFeature("invoices");
  const scoped = useScoped();
  const access = useMyAccess();
  const { order } = Route.useSearch();
  if (!access || enabled === undefined) return null;
  if (!enabled) return <ModuleOff feature="invoices" />;
  const assets = access.permissions.includes("assets.write"),
    stock = access.permissions.includes("inventory.write");
  if (scoped || (!assets && !stock))
    return (
      <Page>
        <PageHeader
          title="Purchase orders"
          description="Purchase orders require access to all locations and permission to create assets or receive stock."
        />
      </Page>
    );
  if (order === "new") return <NewOrder assets={assets} stock={stock} />;
  if (order) return <Detail key={order} id={order as Id<"purchaseOrders">} />;
  return <OrderList />;
}

type OrderStatus = keyof typeof PURCHASE_STATUS;
type OrderSortKey = "number" | "vendor" | "costCenter" | "expectedDay" | "status" | "total";

function orderStatusTone(status: OrderStatus) {
  if (status === "received") return "good" as const;
  if (status === "partial" || status === "pending_approval") return "warn" as const;
  if (status === "ordered") return "info" as const;
  return "muted" as const;
}

function OrderList() {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<OrderStatus | "">("");
  const [sort, setSort] = useState<SortState<OrderSortKey>>({ key: "expectedDay", direction: "desc" });
  const orders = useQuery(api.purchaseOrders.list, { search: useDebounced(search, 200) });

  const visible = useMemo(() => {
    if (!orders) return [];
    const filtered = statusFilter ? orders.filter((row) => row.status === statusFilter) : orders;
    const dir = sort.direction === "asc" ? 1 : -1;
    return [...filtered].sort((left, right) => {
      switch (sort.key) {
        case "number":
          return left.number.localeCompare(right.number) * dir;
        case "vendor":
          return left.vendor.localeCompare(right.vendor) * dir;
        case "costCenter":
          return left.costCenter.localeCompare(right.costCenter) * dir;
        case "expectedDay":
          return left.expectedDay.localeCompare(right.expectedDay) * dir;
        case "status":
          return PURCHASE_STATUS[left.status].localeCompare(PURCHASE_STATUS[right.status]) * dir;
        case "total":
          return (left.totalMinor - right.totalMinor) * dir;
      }
    });
  }, [orders, statusFilter, sort]);

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="invoices" to="/invoices" className="hover:text-foreground hover:underline">
            Invoices
          </Link>,
          "Purchase orders",
        ]}
        title="Purchase orders"
        description="Record orders before invoices arrive. Receive each delivery into a location."
        actions={
          <Button asChild>
            <Link to="/purchase-orders" search={{ order: "new" }}>
              <Plus />
              New order
            </Link>
          </Button>
        }
      />
      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput
            label="Find purchase orders"
            value={search}
            onChange={setSearch}
            placeholder="Recent vendor, cost center or exact PO number"
            className="sm:max-w-sm"
          />
          <FilterSelect
            ariaLabel="Status"
            value={statusFilter}
            onValueChange={(value) => setStatusFilter(value as OrderStatus | "")}
            options={[
              { value: "", label: "All statuses" },
              ...Object.entries(PURCHASE_STATUS).map(([value, label]) => ({ value, label })),
            ]}
          />
        </Toolbar>
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead aria-sort={ariaSortFor(sort, "number")}>
                  <SortHeader column="number" sort={sort} onSort={setSort}>
                    Purchase order
                  </SortHeader>
                </TableHead>
                <TableHead aria-sort={ariaSortFor(sort, "vendor")}>
                  <SortHeader column="vendor" sort={sort} onSort={setSort}>
                    Vendor
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden md:table-cell" aria-sort={ariaSortFor(sort, "costCenter")}>
                  <SortHeader column="costCenter" sort={sort} onSort={setSort}>
                    Cost center
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden sm:table-cell" aria-sort={ariaSortFor(sort, "expectedDay")}>
                  <SortHeader column="expectedDay" sort={sort} onSort={setSort} defaultDirection="desc">
                    Expected
                  </SortHeader>
                </TableHead>
                <TableHead aria-sort={ariaSortFor(sort, "status")}>
                  <SortHeader column="status" sort={sort} onSort={setSort}>
                    Status
                  </SortHeader>
                </TableHead>
                <TableHead className="text-right" aria-sort={ariaSortFor(sort, "total")}>
                  <SortHeader column="total" sort={sort} onSort={setSort} defaultDirection="desc" align="right">
                    Total
                  </SortHeader>
                </TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders === undefined ? (
                <TableSkeleton colSpan={7} label="Loading purchase orders…" />
              ) : visible.length === 0 ? (
                <TableMessage colSpan={7}>
                  {search || statusFilter ? "No matching purchase orders." : "No purchase orders yet."}
                </TableMessage>
              ) : (
                visible.map((row) => (
                  <TableRow
                    key={row.id}
                    {...clickableRow(() => void navigate({ to: "/purchase-orders", search: { order: row.id } }))}
                  >
                    <TableCell>
                      <Link
                        className="font-mono font-medium hover:underline"
                        to="/purchase-orders"
                        search={{ order: row.id }}
                      >
                        {row.number}
                      </Link>
                    </TableCell>
                    <TableCell>{row.vendor}</TableCell>
                    <TableCell className="hidden text-muted-foreground md:table-cell">{row.costCenter}</TableCell>
                    <TableCell className="hidden text-muted-foreground sm:table-cell">{row.expectedDay}</TableCell>
                    <TableCell>
                      <ToneBadge tone={orderStatusTone(row.status)}>{PURCHASE_STATUS[row.status]}</ToneBadge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatMinor(row.totalMinor, row.currency)}</TableCell>
                    <TableCell>
                      <ChevronRight className="size-4 text-muted-foreground" />
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </div>
    </Page>
  );
}

function NewOrder({ assets, stock }: { assets: boolean; stock: boolean }) {
  const categories = useQuery(api.categories.list, assets ? {} : "skip");
  const [lines, setLines] = useState<Draft[]>([]);
  const [vendor, setVendor] = useState("");
  const [vendorId, setVendorId] = useState<Id<"vendors"> | undefined>(undefined);
  const [currency, setCurrency] = useState("USD");
  const [busy, setBusy] = useState(false);
  const create = useMutation(api.purchaseOrders.create);
  const navigate = useNavigate();
  const total = lines.reduce((sum, line) => sum + Math.round(Number(line.cost) * 100) * Number(line.quantity), 0);
  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="po" to="/purchase-orders" className="hover:text-foreground hover:underline">
            Purchase orders
          </Link>,
          "New purchase order",
        ]}
        title="New purchase order"
        description="This records the order in Nidus. Send it to your vendor separately."
      />
      <form
        className="flex flex-col gap-6"
        onSubmit={async (e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          const get = (name: string) => String(form.get(name) ?? "");
          setBusy(true);
          try {
            const order = await create({
              number: get("number"),
              vendor,
              ...(vendorId ? { vendorId } : {}),
              costCenter: get("costCenter"),
              expectedDay: get("expectedDay"),
              currency,
              lines: lines.map((line) => orderLineInput(line)),
            });
            void navigate({ to: "/purchase-orders", search: { order } });
          } catch (error) {
            toast.error(readConvexError(error, error instanceof Error ? error.message : "Could not save the order."));
            setBusy(false);
          }
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field>
            <FieldLabel htmlFor="number">PO number</FieldLabel>
            <Input id="number" name="number" required type="text" />
          </Field>
          <Field>
            <FieldLabel htmlFor="vendor">Vendor</FieldLabel>
            <VendorInput
              id="vendor"
              name="vendor"
              required
              value={vendor}
              onChange={(val, id) => {
                setVendor(val);
                setVendorId(id);
              }}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="costCenter">Cost center</FieldLabel>
            <Input id="costCenter" name="costCenter" required type="text" />
          </Field>
          <Field>
            <FieldLabel htmlFor="expectedDay">Expected delivery</FieldLabel>
            <Input id="expectedDay" name="expectedDay" required type="date" />
          </Field>
          <Field>
            <FieldLabel htmlFor="currency">Currency</FieldLabel>
            <Input
              id="currency"
              required
              maxLength={3}
              value={currency}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())}
            />
          </Field>
        </div>
        <Section
          title="Order lines"
          description="Add tagged devices by model and quantity stock by SKU. Enter the price for one unit."
        >
          {lines.map((line, i) => {
            const patch = (change: Partial<Draft>) => setLines(lines.map((row, j) => (i === j ? { ...row, ...change } : row)));
            return (
              <div
                key={i}
                className="grid grid-cols-1 items-end gap-3 rounded-lg border p-3 sm:grid-cols-2 md:grid-cols-[1fr_1fr_5rem_7rem_auto]"
              >
                {line.stockItemId ? (
                  <span className="self-center font-medium sm:col-span-2">{line.name}</span>
                ) : (
                  <>
                    <Field>
                      <FieldLabel>Category</FieldLabel>
                      <OptionSelect
                        ariaLabel="Asset category"
                        value={line.categoryId ?? ""}
                        onValueChange={(value) => patch({ categoryId: value as Id<"categories"> })}
                        options={(categories?.categories ?? [])
                          .filter((c) => c.kind !== "stock")
                          .map((c) => ({ value: c.id, label: c.name }))}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`model-${i}`}>Model</FieldLabel>
                      <Input
                        id={`model-${i}`}
                        required
                        value={line.model ?? ""}
                        onChange={(e) => patch({ model: e.target.value })}
                      />
                    </Field>
                  </>
                )}
                <Field>
                  <FieldLabel htmlFor={`q-${i}`}>Qty</FieldLabel>
                  <Input
                    id={`q-${i}`}
                    required
                    min={1}
                    type="number"
                    value={line.quantity}
                    onChange={(e) => patch({ quantity: e.target.value })}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`cost-${i}`}>Unit cost</FieldLabel>
                  <Input
                    id={`cost-${i}`}
                    required
                    inputMode="decimal"
                    value={line.cost}
                    onChange={(e) => patch({ cost: e.target.value })}
                  />
                </Field>
                <Button
                  type="button"
                  aria-label="Remove line"
                  variant="ghost"
                  onClick={() => setLines(lines.filter((_, j) => j !== i))}
                >
                  <Trash2 />
                </Button>
              </div>
            );
          })}
          <div className="flex flex-wrap gap-2">
            {assets ? (
              <Button type="button" variant="outline" onClick={() => setLines([...lines, { quantity: "1", cost: "" }])}>
                <Plus />
                Add model
              </Button>
            ) : null}
            {stock ? (
              <ItemSearchPicker
                kind="stock"
                className="sm:w-64"
                selected={null}
                placeholder="Add stock by SKU or name"
                excludeIds={lines.flatMap((l) => (l.stockItemId ? [l.stockItemId] : []))}
                onPick={(hit) =>
                  setLines([
                    ...lines,
                    { stockItemId: hit.id as Id<"stockItems">, name: `${hit.code} · ${hit.name}`, quantity: "1", cost: "" },
                  ])
                }
              />
            ) : null}
          </div>
        </Section>
        <div className="flex flex-wrap items-center justify-end gap-3">
          <span className="mr-auto font-medium">Total {Number.isSafeInteger(total) ? formatMinor(total, currency) : "—"}</span>
          <Button type="button" variant="outline" asChild>
            <Link to="/purchase-orders">Cancel</Link>
          </Button>
          <Button disabled={busy || !lines.length}>Save order</Button>
        </div>
      </form>
    </Page>
  );
}

function Detail({ id }: { id: Id<"purchaseOrders"> }) {
  const access = useMyAccess();
  const order = useQuery(api.purchaseOrders.get, { orderId: id });
  const cancel = useMutation(api.purchaseOrders.cancel);
  const approve = useMutation(api.purchaseOrders.approve);
  const reject = useMutation(api.purchaseOrders.reject);
  const [receiving, setReceiving] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [rejectNote, setRejectNote] = useState("");
  const [busy, setBusy] = useState(false);
  if (!order) return <PageSkeleton variant="detail" label="Loading order…" />;
  const open = order.status === "ordered" || order.status === "partial";
  const canApprovePo = Boolean(
    access && (access.permissions.includes("admin.access") || access.permissions.includes("reports.read")),
  );
  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="po" to="/purchase-orders" className="hover:text-foreground hover:underline">
            Purchase orders
          </Link>,
          order.number,
        ]}
        title={order.number}
        description={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <ToneBadge tone={orderStatusTone(order.status)}>{PURCHASE_STATUS[order.status]}</ToneBadge>
            <span>{order.vendor}</span>
          </span>
        }
        actions={
          <>
            {order.status === "pending_approval" && canApprovePo ? (
              <>
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    void approve({ orderId: id, revision: order.revision })
                      .then(() => toast.success("Purchase order approved."))
                      .catch((error: unknown) => toast.error(readConvexError(error, "Could not approve order.")))
                      .finally(() => setBusy(false));
                  }}
                >
                  Approve order
                </Button>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setRejecting(true)}>
                  Decline
                </Button>
              </>
            ) : null}
            {(order.status === "ordered" || order.status === "pending_approval") && !order.invoiceId ? (
              <ConfirmDialog
                trigger={
                  <Button type="button" variant="outline">
                    Cancel order
                  </Button>
                }
                title={`Cancel purchase order ${order.number}?`}
                description="This marks the purchase order as cancelled. You will not be able to receive deliveries against it."
                confirmLabel="Cancel order"
                cancelLabel="Keep order"
                destructive
                onConfirm={async () => {
                  try {
                    await cancel({ orderId: id, revision: order.revision });
                    toast.success("Purchase order cancelled.");
                  } catch (error) {
                    toast.error(readConvexError(error, "Could not cancel."));
                    return false;
                  }
                }}
              />
            ) : null}
            {open && !receiving ? <Button onClick={() => setReceiving(true)}>Receive delivery</Button> : null}
          </>
        }
      />
      {rejecting ? (
        <form
          className="flex flex-col gap-3 rounded-lg border bg-card p-4"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            void reject({ orderId: id, revision: order.revision, note: rejectNote })
              .then(() => {
                toast.success("Purchase order declined.");
                setRejecting(false);
                setRejectNote("");
              })
              .catch((error: unknown) => toast.error(readConvexError(error, "Could not decline order.")))
              .finally(() => setBusy(false));
          }}
        >
          <Field>
            <FieldLabel htmlFor="po-reject-note">Reason for declining</FieldLabel>
            <Input
              id="po-reject-note"
              required
              maxLength={400}
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              placeholder="Explain what needs to change"
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setRejecting(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={busy || !rejectNote.trim()}>
              Decline order
            </Button>
          </div>
        </form>
      ) : null}
      <StatGrid>
        <StatTile label="Status" value={PURCHASE_STATUS[order.status]} />
        <StatTile label="Expected" value={order.expectedDay} />
        <StatTile label="Cost center" value={order.costCenter} />
        <StatTile label="Total" value={formatMinor(order.totalMinor, order.currency)} />
      </StatGrid>
      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Item</TableHead>
              <TableHead className="text-right">Unit cost</TableHead>
              <TableHead className="text-right">Ordered</TableHead>
              <TableHead className="text-right">Received</TableHead>
              <TableHead className="text-right">Remaining</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {order.lines.map((line, i) => (
              <TableRow key={i}>
                <TableCell>
                  {line.sku ? `${line.sku} · ` : ""}
                  {line.name}
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatMinor(line.unitCostMinor, order.currency)}</TableCell>
                <TableCell className="text-right tabular-nums">{line.quantity}</TableCell>
                <TableCell className="text-right tabular-nums">{line.received}</TableCell>
                <TableCell className="text-right tabular-nums">{line.quantity - line.received}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableFrame>
      {receiving && open ? <Receive key={order.revision} order={order} close={() => setReceiving(false)} /> : null}
      {order.assets.length ? (
        <Section title="Received assets">
          <div className="flex flex-wrap gap-3">
            {order.assets.map((asset) => (
              <Link key={asset.id} className="underline" to="/assets/$assetId" params={{ assetId: asset.id }}>
                {asset.tag}
              </Link>
            ))}
          </div>
        </Section>
      ) : null}
      <Section title={order.linkedInvoices.length > 1 ? `Invoices (${order.linkedInvoices.length} split)` : "Invoice"}>
        {order.linkedInvoices.length > 0 ? (
          <div className="flex flex-col gap-3">
            <ul className="flex flex-col gap-1.5 text-sm">
              {order.linkedInvoices.map((inv) => (
                <li key={inv.id} className="flex flex-wrap items-center gap-2">
                  <Link className="font-medium underline" to="/invoices/$invoiceId" params={{ invoiceId: inv.id }}>
                    {inv.label}
                  </Link>
                  {inv.amountMinor !== null && inv.currency ? (
                    <span className="tabular-nums text-muted-foreground">
                      {formatMinor(inv.amountMinor, inv.currency)}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
            {order.invoice && order.linkedInvoices.length === 1 ? <Differences issues={order.invoice.issues} /> : null}
            {order.linkedInvoices.length > 1 ? (
              <p className="text-xs text-muted-foreground">
                Open any linked invoice to review split-invoice line reconciliation and cumulative billing totals.
              </p>
            ) : null}
          </div>
        ) : (
          <p className="text-sm">
            <Link className="underline" to="/invoices">
              Open or upload the invoice
            </Link>{" "}
            and match or link it to this order.
          </p>
        )}
      </Section>
    </Page>
  );
}
function Receive({ order, close }: { order: Order; close: () => void }) {
  const locations = useQuery(api.locations.list, {});
  const receive = useMutation(api.purchaseOrders.receive);
  const [location, setLocation] = useState("");
  const [lines, setLines] = useState(() => order.lines.map(deliveryDraft));
  const [busy, setBusy] = useState(false);
  const patch = (i: number, change: Partial<DeliveryDraft>) =>
    setLines((prev) => prev.map((line, j) => (i === j ? { ...line, ...change } : line)));
  const delivery = lines.map(deliveryInput);
  const count = delivery.reduce((n, row) => n + row.quantity, 0);
  const valid = delivery.every(
    (row, i) => row.quantity >= 0 && row.quantity <= order.lines[i]!.quantity - order.lines[i]!.received,
  );
  async function submit() {
    setBusy(true);
    try {
      const result = await receive({
        orderId: order.id,
        revision: order.revision,
        locationId: location as Id<"locations">,
        lines: delivery,
      });
      toast.success(result.status === "received" ? "Order received." : "Partial delivery recorded.");
      close();
    } catch (error) {
      toast.error(readConvexError(error, "Could not receive the delivery."));
      setBusy(false);
    }
  }
  return (
    <Section
      title="Receive delivery"
      description={`Leave missing items blank. Scan or enter one serial per device. Nidus generates asset tags. Receive up to ${DELIVERY_ASSET_LIMIT} devices at a time.`}
    >
      <LocationPicker
        ariaLabel="Delivery location"
        locations={locations?.locations ?? []}
        loading={locations === undefined}
        value={location}
        onValueChange={setLocation}
      />
      {order.lines.map((line, i) =>
        line.received === line.quantity ? null : (
          <div key={i} className="flex flex-col gap-3 rounded-lg border p-3">
            <div className="font-medium">
              {line.name} · {line.quantity - line.received} remaining
            </div>
            {line.categoryId ? (
              <Devices categoryId={line.categoryId} index={i} draft={lines[i]!} patch={patch} setLines={setLines} />
            ) : (
              <div className="flex gap-2">
                <Input
                  className="w-32"
                  aria-label={`Receive ${line.name}`}
                  type="number"
                  min={0}
                  max={line.quantity - line.received}
                  placeholder="0"
                  value={lines[i]!.quantity}
                  onChange={(e) => patch(i, { quantity: e.target.value })}
                />
                <Button variant="outline" onClick={() => patch(i, { quantity: String(line.quantity - line.received) })}>
                  All remaining
                </Button>
              </div>
            )}
          </div>
        ),
      )}
      {!valid ? <p className="text-sm text-destructive">A quantity exceeds the outstanding order.</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button disabled={busy || !location || !count || !valid} onClick={() => void submit()}>
          Receive {count} units
        </Button>
      </div>
    </Section>
  );
}
function Devices({
  categoryId,
  index,
  draft,
  patch,
  setLines,
}: {
  categoryId: Id<"categories">;
  index: number;
  draft: DeliveryDraft;
  patch: (i: number, change: Partial<DeliveryDraft>) => void;
  setLines: React.Dispatch<React.SetStateAction<DeliveryDraft[]>>;
}) {
  const category = useQuery(api.categories.get, { categoryId });
  const [scan, setScan] = useState(false);
  const serials = draft.serials.join("\n");
  const raw = Object.fromEntries(Object.entries(draft.fields).map(([k, f]) => [k, f.value]));
  return (
    <>
      <Textarea
        aria-label="Asset serials"
        placeholder="One serial per line"
        value={serials}
        onChange={(e) => patch(index, { serials: e.target.value.split("\n") })}
      />
      <Button className="self-start" variant="outline" onClick={() => setScan(!scan)}>
        <Camera />
        {scan ? "Stop scanning" : "Scan serials"}
      </Button>
      {scan ? (
        <Suspense fallback={<p className="text-sm text-muted-foreground">Loading camera scanner…</p>}>
          <CameraScanner
            onCode={(code) =>
              setLines((prev) => prev.map((line, i) => (i === index ? { ...line, serials: [...line.serials, code] } : line)))
            }
          />
        </Suspense>
      ) : null}
      {category?.fields
        .filter((field) => !field.isArchived)
        .map((field) => (
          <CustomFieldControl
            key={field.key}
            field={field}
            idPrefix={`po-${index}`}
            value={shownValue(field, raw)}
            onChange={(value) => patch(index, { fields: { ...draft.fields, [field.key]: { type: field.fieldType, value } } })}
          />
        ))}
    </>
  );
}
