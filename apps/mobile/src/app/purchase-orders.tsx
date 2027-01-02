import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  DELIVERY_ASSET_LIMIT,
  PURCHASE_STATUS,
  deliveryDraft,
  deliveryInput,
  formatMinor,
  orderLineInput,
  type OrderDraftLine,
  type DeliveryDraft,
} from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import type { FunctionReturnType } from "convex/server";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useRef, useState } from "react";
import { Alert } from "react-native";
import { DateRow } from "~/components/date-row";
import { useOrdersAccess } from "~/components/order-invoice";
import { LocationPicker } from "~/components/pickers";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, NavRow, PrimaryButton, Section } from "~/components/ui";
import { useDebounced, useLive, useMutation, useRun } from "~/lib/data";
import { dayString, formatDay } from "~/lib/format";
import { awaitPick } from "~/lib/pick-bus";
import { routes } from "~/lib/routes";
import { pickCode } from "~/lib/scan-bus";
import { useSession } from "~/lib/session";

type Order = FunctionReturnType<typeof api.purchaseOrders.get>;
type Draft = OrderDraftLine<Id<"categories">, Id<"stockItems">> & { key: number };

export default function PurchaseOrders() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const access = useOrdersAccess();
  if (!access)
    return (
      <FormScreen>
        <ErrorNote message="Purchase orders require access to all locations and permission to create assets or receive stock." />
      </FormScreen>
    );
  if (id === "new") return <Create />;
  return id ? <Detail id={id as Id<"purchaseOrders">} /> : <Orders />;
}

function Orders() {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search.trim(), 250);
  const orders = useLive(api.purchaseOrders.list, { search: debouncedSearch });
  return (
    <>
      <SheetHeader title="Purchase orders" cancelLabel="Close" />
      <FormScreen>
        <Section>
          <ActionRow
            icon="add"
            label="New order"
            onPress={() => router.push({ pathname: "/purchase-orders", params: { id: "new" } })}
          />
          <Field placeholder="Vendor, cost center or PO number" onChangeText={setSearch} />
        </Section>
        <Section title="Recent orders">
          {orders.data?.map((order) => (
            <NavRow
              key={order.id}
              title={`${order.number} · ${order.vendor}`}
              subtitle={`${PURCHASE_STATUS[order.status]} · ${formatDay(order.expectedDay)}`}
              value={formatMinor(order.totalMinor, order.currency)}
              onPress={() => router.push({ pathname: "/purchase-orders", params: { id: order.id } })}
            />
          ))}
          {!orders.data?.length ? <NavRow title={orders.error ?? (orders.data ? "No matching orders" : "Loading…")} /> : null}
        </Section>
      </FormScreen>
    </>
  );
}

function Create() {
  const { can } = useSession();
  const router = useRouter();
  const [number, setNumber] = useState("");
  const [vendor, setVendor] = useState("");
  const [costCenter, setCostCenter] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [date, setDate] = useState<Date | null>(new Date());
  const [lines, setLines] = useState<Draft[]>([]);
  const next = useRef(0);
  const categories = useLive(api.categories.list, can("assets.write") ? {} : "skip");
  const create = useMutation(api.purchaseOrders.create);
  const { run, busy } = useRun();
  const total = lines.reduce((sum, line) => sum + Math.round(Number(line.cost) * 100) * Number(line.quantity), 0);
  function submit() {
    void run(async () => {
      if (!date) return;
      const id = await create({
        number,
        vendor,
        costCenter,
        currency,
        expectedDay: dayString(date),
        lines: lines.map((line) => orderLineInput(line)),
      });
      router.replace({ pathname: "/purchase-orders", params: { id } });
    });
  }
  async function stock() {
    const item = await awaitPick(() => router.push("/stock-picker"));
    if (!item) return;
    setLines([
      ...lines,
      { key: next.current++, stockItemId: item.id as Id<"stockItems">, name: item.name, quantity: "1", cost: "" },
    ]);
  }
  return (
    <>
      <SheetHeader
        title="New order"
        confirm="Save"
        onConfirm={submit}
        busy={busy}
        disabled={!number.trim() || !vendor.trim() || !costCenter.trim() || !date || !lines.length}
      />
      <FormScreen>
        <Section>
          <Field label="PO number" onChangeText={setNumber} />
          <Field label="Vendor" onChangeText={setVendor} />
          <Field label="Cost center" onChangeText={setCostCenter} />
          <Field label="Currency" defaultValue="USD" maxLength={3} autoCapitalize="characters" onChangeText={setCurrency} />
          <DateRow title="Expected delivery" value={date} onChange={setDate} />
        </Section>
        {lines.map((line, i) => {
          const patch = (change: Partial<Draft>) =>
            setLines((prev) => prev.map((row) => (row.key === line.key ? { ...row, ...change } : row)));
          return (
            <Section key={line.key} title={line.name ?? `Model ${i + 1}`}>
              {!line.stockItemId ? (
                <>
                  <Picker
                    selectedValue={line.categoryId ?? ""}
                    onValueChange={(value) => patch({ categoryId: value as Id<"categories"> })}
                  >
                    <Picker.Item value="" label="Choose category" />
                    {categories.data?.categories
                      .filter((c) => c.kind !== "stock")
                      .map((c) => (
                        <Picker.Item key={c.id} label={c.name} value={c.id} />
                      ))}
                  </Picker>
                  <Field label="Model" onChangeText={(model) => patch({ model })} />
                </>
              ) : null}
              <Field
                label="Quantity"
                keyboardType="number-pad"
                defaultValue="1"
                onChangeText={(quantity) => patch({ quantity })}
              />
              <Field label="Unit cost" keyboardType="decimal-pad" onChangeText={(cost) => patch({ cost })} />
              <ActionRow destructive label="Remove line" onPress={() => setLines(lines.filter((l) => l.key !== line.key))} />
            </Section>
          );
        })}
        <Section>
          {can("assets.write") ? (
            <ActionRow
              icon="add"
              label="Add model"
              onPress={() => setLines([...lines, { key: next.current++, quantity: "1", cost: "" }])}
            />
          ) : null}
          {can("inventory.write") ? <ActionRow icon="add" label="Add stock" onPress={() => void stock()} /> : null}
          <InfoRow label="Total" value={Number.isSafeInteger(total) ? formatMinor(total, currency) : "—"} />
        </Section>
      </FormScreen>
    </>
  );
}

function Detail({ id }: { id: Id<"purchaseOrders"> }) {
  const { can } = useSession();
  const router = useRouter();
  const state = useLive(api.purchaseOrders.get, { orderId: id });
  const cancel = useMutation(api.purchaseOrders.cancel);
  const approve = useMutation(api.purchaseOrders.approve);
  const reject = useMutation(api.purchaseOrders.reject);
  const { run, busy } = useRun();
  const [receiving, setReceiving] = useState(false);
  if (!state.data)
    return state.error ? (
      <FormScreen>
        <ErrorNote message={state.error} />
      </FormScreen>
    ) : (
      <Loading />
    );
  const order = state.data;
  const open = order.status === "ordered" || order.status === "partial";
  const canApprovePo = can("admin.access") || can("reports.read");
  return (
    <>
      <SheetHeader title={order.number} cancelLabel="Close" />
      <FormScreen>
        <Section title={order.vendor}>
          <InfoRow label="Status" value={PURCHASE_STATUS[order.status]} />
          <InfoRow label="Expected" value={formatDay(order.expectedDay)} />
          <InfoRow label="Cost center" value={order.costCenter} />
          <InfoRow label="Total" value={formatMinor(order.totalMinor, order.currency)} />
        </Section>
        <Section title="Order lines">
          {order.lines.map((line, i) => (
            <NavRow
              key={i}
              title={line.name}
              value={`${line.received} / ${line.quantity}`}
              subtitle={`${formatMinor(line.unitCostMinor, order.currency)} each · ${line.quantity - line.received} remaining`}
            />
          ))}
          {open && !receiving ? <ActionRow label="Receive delivery" onPress={() => setReceiving(true)} /> : null}
          {!receiving && order.status === "pending_approval" && canApprovePo ? (
            <>
              <ActionRow
                icon="check"
                label="Approve purchase order"
                disabled={busy}
                onPress={() => void run(() => approve({ orderId: id, revision: order.revision }))}
              />
              <ActionRow
                icon="cancel"
                label="Decline purchase order"
                destructive
                disabled={busy}
                onPress={() =>
                  Alert.alert("Decline purchase order?", order.number, [
                    { text: "Keep", style: "cancel" },
                    {
                      text: "Decline",
                      style: "destructive",
                      onPress: () =>
                        void run(() =>
                          reject({ orderId: id, revision: order.revision, note: "Declined on mobile." }),
                        ),
                    },
                  ])
                }
              />
            </>
          ) : null}
          {!receiving && (order.status === "ordered" || order.status === "pending_approval") && !order.invoiceId ? (
            <ActionRow
              label="Cancel order"
              destructive
              disabled={busy}
              onPress={() =>
                Alert.alert("Cancel order?", order.number, [
                  { text: "Keep", style: "cancel" },
                  {
                    text: "Cancel order",
                    style: "destructive",
                    onPress: () => void run(() => cancel({ orderId: id, revision: order.revision })),
                  },
                ])
              }
            />
          ) : null}
        </Section>
        {open && receiving ? <Receive key={order.revision} order={order} close={() => setReceiving(false)} /> : null}
        {order.assets.length ? (
          <Section title="Received assets">
            {order.assets.map((asset) => (
              <NavRow
                key={asset.id}
                title={asset.tag}
                onPress={() => {
                  if (router.canDismiss()) router.dismissAll();
                  router.push(routes.asset(asset.id));
                }}
              />
            ))}
          </Section>
        ) : null}
        <Section title={order.linkedInvoices.length > 1 ? `Invoices (${order.linkedInvoices.length} split)` : "Invoice"}>
          {order.linkedInvoices.length > 0 ? (
            <>
              {order.linkedInvoices.map((inv) => (
                <NavRow
                  key={inv.id}
                  title={inv.label}
                  value={inv.amountMinor !== null && inv.currency ? formatMinor(inv.amountMinor, inv.currency) : undefined}
                  onPress={() => {
                    if (router.canDismiss()) router.dismissAll();
                    router.push(routes.invoice(inv.id));
                  }}
                />
              ))}
              {order.invoice && order.linkedInvoices.length === 1 ? (
                order.invoice.issues.length ? (
                  order.invoice.issues.map((issue, i) => <NavRow key={i} title={issue} icon="warning" />)
                ) : (
                  <NavRow title="Invoice matches the order" />
                )
              ) : null}
            </>
          ) : (
            <NavRow title="Choose this order on the invoice to link it." />
          )}
        </Section>
      </FormScreen>
    </>
  );
}

function Receive({ order, close }: { order: Order; close: () => void }) {
  const [lines, setLines] = useState(() => order.lines.map(deliveryDraft));
  const [location, setLocation] = useState<string | null>(null);
  const { busy, run } = useRun();
  const receive = useMutation(api.purchaseOrders.receive);
  const delivery = lines.map(deliveryInput);
  const count = delivery.reduce((n, line) => n + line.quantity, 0);
  function submit() {
    void run(async () => {
      if (!location) return;
      await receive({ orderId: order.id, revision: order.revision, locationId: location as Id<"locations">, lines: delivery });
      close();
    }, "Couldn’t receive the delivery");
  }
  return (
    <>
      <Section title="Delivery location">
        <LocationPicker value={location} onChange={setLocation} />
      </Section>
      {order.lines.map((line, i) =>
        line.received === line.quantity ? null : (
          <Section key={i} title={`${line.name} · ${line.quantity - line.received} remaining`}>
            {line.categoryId ? (
              <Devices
                id={line.categoryId}
                draft={lines[i]!}
                patch={(change) => setLines((prev) => prev.map((row, j) => (j === i ? { ...row, ...change } : row)))}
              />
            ) : (
              <Field
                label="Units received"
                keyboardType="number-pad"
                placeholder="0"
                onChangeText={(quantity) => setLines((prev) => prev.map((row, j) => (j === i ? { ...row, quantity } : row)))}
              />
            )}
          </Section>
        ),
      )}
      <Section title={`Up to ${DELIVERY_ASSET_LIMIT} tagged devices per delivery`}>
        <PrimaryButton label={`Receive ${count} units`} disabled={busy || !location || !count} onPress={submit} />
        <ActionRow label="Cancel" onPress={close} />
      </Section>
    </>
  );
}

function Devices({
  id,
  draft,
  patch,
}: {
  id: Id<"categories">;
  draft: DeliveryDraft;
  patch: (change: Partial<DeliveryDraft>) => void;
}) {
  const router = useRouter();
  const category = useLive(api.categories.get, { categoryId: id });
  const [version, setVersion] = useState(0);
  async function scan() {
    const serial = await pickCode(router, "Scan serial number");
    if (serial) {
      patch({ serials: [...draft.serials.filter((s) => s.trim()), serial] });
      setVersion((v) => v + 1);
    }
  }
  return (
    <>
      <Field
        key={version}
        placeholder="One serial per line"
        multiline
        autoCorrect={false}
        defaultValue={draft.serials.join("\n")}
        onChangeText={(text) => patch({ serials: text.split("\n") })}
      />
      <ActionRow label="Scan serial" icon="scan" onPress={() => void scan()} />
      {category.data?.fields
        .filter((f) => !f.isArchived)
        .map((f) => {
          const change = (value: string) => patch({ fields: { ...draft.fields, [f.key]: { type: f.fieldType, value } } });
          const value = draft.fields[f.key]?.value ?? (f.defaultJson ? String(JSON.parse(f.defaultJson)) : "");
          if (f.fieldType === "boolean")
            return <Switch key={f.key} label={f.label} value={value === "true"} onValueChange={(on) => change(String(on))} />;
          if (f.fieldType === "select")
            return (
              <Picker key={f.key} selectedValue={value} onValueChange={(next) => change(String(next))}>
                <Picker.Item label={f.label} value="" />
                {f.allowedValues.map((item) => (
                  <Picker.Item key={item} value={item} label={item} />
                ))}
              </Picker>
            );
          return <Field key={f.key} label={f.label} defaultValue={value} onChangeText={change} />;
        })}
    </>
  );
}
