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
import { Camera, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useMyAccess } from "~/components/access-gate";
import { CustomFieldControl, shownValue } from "~/components/category-fields";
import { ItemSearchPicker } from "~/components/item-search-picker";
import { LocationCombobox } from "~/components/location-picker";
import { OptionSelect } from "~/components/option-select";
import { Page, PageHeader, SearchInput, Section, TableFrame, TableMessage, StatGrid, StatTile } from "~/components/page-kit";
import { ModuleOff } from "~/components/projects-kit";
import { useScoped } from "~/components/scope-notice";
import { Button } from "~/components/ui/button";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { useFeature } from "~/lib/features";
import { useDebounced } from "~/lib/use-debounced";
import { CameraScanner } from "./scan";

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

function OrderList() {
  const [search, setSearch] = useState("");
  const orders = useQuery(api.purchaseOrders.list, { search: useDebounced(search, 200) });
  return (
    <Page>
      <PageHeader
        eyebrow={<Link to="/invoices">Invoices</Link>}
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
      <SearchInput
        label="Find purchase orders"
        value={search}
        onChange={setSearch}
        placeholder="Recent vendor, cost center or exact PO number"
        className="sm:max-w-sm"
      />
      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              {["Purchase order", "Vendor", "Cost center", "Expected", "Status", "Total"].map((title) => (
                <TableHead key={title}>{title}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {!orders?.length ? (
              <TableMessage colSpan={6}>
                {!orders ? "Loading…" : search ? "No matching orders." : "No purchase orders yet."}
              </TableMessage>
            ) : (
              orders.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <Link className="font-medium underline underline-offset-4" to="/purchase-orders" search={{ order: row.id }}>
                      {row.number}
                    </Link>
                  </TableCell>
                  <TableCell>{row.vendor}</TableCell>
                  <TableCell>{row.costCenter}</TableCell>
                  <TableCell>{row.expectedDay}</TableCell>
                  <TableCell>{PURCHASE_STATUS[row.status]}</TableCell>
                  <TableCell>{formatMinor(row.totalMinor, row.currency)}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </TableFrame>
    </Page>
  );
}

function NewOrder({ assets, stock }: { assets: boolean; stock: boolean }) {
  const categories = useQuery(api.categories.list, assets ? {} : "skip");
  const [lines, setLines] = useState<Draft[]>([]);
  const [currency, setCurrency] = useState("USD");
  const [busy, setBusy] = useState(false);
  const create = useMutation(api.purchaseOrders.create);
  const navigate = useNavigate();
  const total = lines.reduce((sum, line) => sum + Math.round(Number(line.cost) * 100) * Number(line.quantity), 0);
  return (
    <Page>
      <PageHeader
        eyebrow={<Link to="/purchase-orders">Purchase orders</Link>}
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
              vendor: get("vendor"),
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
          {(
            [
              ["number", "PO number"],
              ["vendor", "Vendor"],
              ["costCenter", "Cost center"],
              ["expectedDay", "Expected delivery"],
            ] as const
          ).map(([name, label]) => (
            <Field key={name}>
              <FieldLabel htmlFor={name}>{label}</FieldLabel>
              <Input id={name} name={name} required type={name === "expectedDay" ? "date" : "text"} />
            </Field>
          ))}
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
                className="grid grid-cols-2 items-end gap-3 rounded-lg border p-3 sm:grid-cols-[1fr_1fr_5rem_7rem_auto]"
              >
                {line.stockItemId ? (
                  <span className="col-span-2 self-center font-medium">{line.name}</span>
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
  const order = useQuery(api.purchaseOrders.get, { orderId: id });
  const cancel = useMutation(api.purchaseOrders.cancel);
  const [receiving, setReceiving] = useState(false);
  if (!order) return <Page>Loading order…</Page>;
  const open = order.status === "ordered" || order.status === "partial";
  return (
    <Page>
      <PageHeader
        eyebrow={<Link to="/purchase-orders">Purchase orders</Link>}
        title={order.number}
        description={order.vendor}
        actions={
          <>
            {order.status === "ordered" && !order.invoiceId ? (
              <Button
                variant="outline"
                onClick={() => {
                  if (window.confirm("Cancel this purchase order?"))
                    void cancel({ orderId: id, revision: order.revision }).catch((error) =>
                      toast.error(readConvexError(error, "Could not cancel.")),
                    );
                }}
              >
                Cancel order
              </Button>
            ) : null}
            {open && !receiving ? <Button onClick={() => setReceiving(true)}>Receive delivery</Button> : null}
          </>
        }
      />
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
              {["Item", "Unit cost", "Ordered", "Received", "Remaining"].map((label) => (
                <TableHead key={label}>{label}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {order.lines.map((line, i) => (
              <TableRow key={i}>
                <TableCell>
                  {line.sku ? `${line.sku} · ` : ""}
                  {line.name}
                </TableCell>
                <TableCell>{formatMinor(line.unitCostMinor, order.currency)}</TableCell>
                <TableCell>{line.quantity}</TableCell>
                <TableCell>{line.received}</TableCell>
                <TableCell>{line.quantity - line.received}</TableCell>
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
      <Section title="Invoice">
        {order.invoiceId && order.invoice ? (
          <>
            <Link className="underline" to="/invoices/$invoiceId" params={{ invoiceId: order.invoiceId }}>
              {order.invoice.label}
            </Link>
            <Differences issues={order.invoice.issues} />
          </>
        ) : (
          <p className="text-sm">
            <Link className="underline" to="/invoices">
              Open or upload the invoice
            </Link>{" "}
            and choose this order.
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
      <LocationCombobox
        ariaLabel="Delivery location"
        locations={locations?.locations ?? []}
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
        <CameraScanner
          onCode={(code) =>
            setLines((prev) => prev.map((line, i) => (i === index ? { ...line, serials: [...line.serials, code] } : line)))
          }
        />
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
