import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { formatMinor } from "@itam/shared";
import { Picker } from "@expo/ui";
import { useRouter } from "expo-router";
import { useState } from "react";
import { useLive, useMutation, useRun } from "~/lib/data";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { ActionRow, Field, NavRow, Section } from "./ui";

export function useOrdersAccess() {
  const { access, can, has } = useSession();
  return (
    !!access &&
    has("invoices") &&
    !("locationScope" in access && access.locationScope) &&
    (can("assets.write") || can("inventory.write"))
  );
}

export function OrderInvoice({ invoiceId, linked }: { invoiceId: Id<"invoices">; linked: boolean }) {
  const enabled = useOrdersAccess();
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [id, setId] = useState("");
  const orders = useLive(api.purchaseOrders.forInvoice, enabled ? { invoiceId, search } : "skip");
  const setInvoice = useMutation(api.purchaseOrders.setInvoice);
  const { busy, run } = useRun();
  const selected = linked
    ? orders.data?.[0]
    : id
      ? orders.data?.find((row) => row.id === id)
      : orders.data?.find((row) => row.suggested);
  if (!enabled) return null;
  return (
    <Section title="Purchase order">
      {!linked ? (
        <>
          <Field
            placeholder="Vendor or exact PO number"
            onChangeText={(value) => {
              setSearch(value);
              setId("");
            }}
          />
          <Picker selectedValue={selected?.id ?? ""} onValueChange={(value) => setId(String(value))}>
            <Picker.Item label="Choose order" value="" />
            {orders.data?.map((o) => (
              <Picker.Item
                key={o.id}
                value={o.id}
                label={`${o.suggested ? "Suggested · " : ""}${o.number} · ${o.vendor}${o.linkedInvoiceCount > 0 ? ` (${o.linkedInvoiceCount} linked)` : ""}`}
              />
            ))}
          </Picker>
        </>
      ) : null}
      {selected ? (
        <>
          <NavRow
            title={selected.number}
            subtitle={selected.vendor}
            value={formatMinor(selected.totalMinor, selected.currency)}
            onPress={() => router.push({ pathname: "/purchase-orders", params: { id: selected.id } })}
          />
          {selected.issues.length ? (
            selected.issues.map((issue, i) => <NavRow key={i} icon="warning" title={issue} />)
          ) : (
            <NavRow title="Invoice matches the order" />
          )}
          <ActionRow
            disabled={busy}
            label={linked ? "Unlink order" : selected.issues.length ? "Link with differences" : "Link order"}
            onPress={() =>
              void run(async () => {
                await setInvoice({ orderId: selected.id, invoiceId, unlink: linked });
                setId("");
                setSearch("");
              })
            }
          />
        </>
      ) : linked ? (
        <NavRow title="Receive items from the linked order." />
      ) : null}
      <NavRow
        icon="sparkles"
        title="Match lines & check discrepancies"
        subtitle="Compare quantities, prices, taxes, split invoices & duplicates"
        onPress={() => router.push(routes.invoicePoMatch(invoiceId))}
      />
    </Section>
  );
}
