import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { formatMinor, readConvexError } from "@itam/shared";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { InvoicePoMatcher } from "./invoice-po-matcher";
import { OptionSelect } from "./option-select";
import { Section } from "./page-kit";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { useDebounced } from "~/lib/use-debounced";

export function Differences({ issues }: { issues: string[] }) {
  return issues.length ? (
    <ul className="list-disc pl-5 text-sm text-destructive">
      {issues.map((issue, i) => (
        <li key={i}>{issue}</li>
      ))}
    </ul>
  ) : (
    <p className="text-sm text-muted-foreground">Invoice matches the order.</p>
  );
}

export function OrderInvoice({ invoiceId, linked }: { invoiceId: Id<"invoices">; linked: boolean }) {
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState("");
  const [busy, setBusy] = useState(false);
  const term = useDebounced(search, 200);
  const orders = useQuery(api.purchaseOrders.forInvoice, { invoiceId, search: term });
  const setInvoice = useMutation(api.purchaseOrders.setInvoice);
  const order = linked ? orders?.[0] : chosen ? orders?.find((o) => o.id === chosen) : orders?.find((o) => o.suggested);
  async function change() {
    if (!order) return;
    setBusy(true);
    try {
      await setInvoice({ orderId: order.id, invoiceId, unlink: linked });
      setChosen("");
      setSearch("");
      toast.success(linked ? "Purchase order unlinked." : "Purchase order linked.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not update the link."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section
      title="Purchase order"
      description={
        linked
          ? "Deliveries on this order link to this invoice automatically."
          : "Check the match before linking. Receive ordered items from the order to avoid duplicates."
      }
    >
      {!linked ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            aria-label="Search purchase orders"
            placeholder="Vendor or exact PO number"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setChosen("");
            }}
          />
          <OptionSelect
            ariaLabel="Purchase order"
            value={order?.id ?? ""}
            placeholder={orders?.length === 0 ? "No order found" : "Select order"}
            onValueChange={setChosen}
            options={(orders ?? []).map((row) => ({
              value: row.id,
              label: `${row.suggested ? "Suggested · " : ""}${row.number} · ${row.vendor} · ${formatMinor(row.totalMinor, row.currency)}${row.linkedInvoiceCount > 0 ? ` · ${row.linkedInvoiceCount} linked` : ""}`,
            }))}
          />
        </div>
      ) : null}
      {order ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Link className="underline" to="/purchase-orders" search={{ order: order.id }}>
              {order.number} · {order.vendor} · {formatMinor(order.totalMinor, order.currency)}
            </Link>
            <Button disabled={busy || term !== search} variant="outline" onClick={() => void change()}>
              {linked ? "Unlink order" : order.issues.length ? "Link with differences" : "Link order"}
            </Button>
          </div>
          <Differences issues={order.issues} />
        </>
      ) : linked && orders ? (
        <p>This invoice is linked to an order outside your permissions.</p>
      ) : null}
      <InvoicePoMatcher invoiceId={invoiceId} linked={linked} />
    </Section>
  );
}
