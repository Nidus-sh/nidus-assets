import { useOrdersAccess } from "~/components/order-invoice";
import { api } from "@itam/convex/api";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { HeaderButton } from "~/components/header";
import { toolbarIcons } from "~/components/toolbar";
import { FormScreen, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive } from "~/lib/data";
import { formatMoney, formatUtcDate } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { ScreenOptions, useIsSelected, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function InvoicesScreen() {
  const router = useListRouter();
  const isSelected = useIsSelected();
  const inColumn = Boolean(useListColumn());
  const { can } = useSession();
  const showOrders = useOrdersAccess();
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const invoices = useLive(api.invoices.search, { query: debounced });
  const canUpload = can("assets.write") || can("inventory.write");
  return (
    <>
      <ScreenOptions
        options={{
          title: "Invoices",
          headerSearchBarOptions: { placeholder: "Vendor, number or file", onChangeText: (event) => setQuery(event.nativeEvent.text) },
        }}
        columnRight={canUpload ? () => <HeaderButton icon="add" label="Upload invoice" onPress={() => router.push("/invoice-upload")} /> : undefined}
      />
      {!inColumn && canUpload ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon={toolbarIcons.add()} accessibilityLabel="Upload invoice" onPress={() => router.push("/invoice-upload")} />
        </Stack.Toolbar>
      ) : null}
      {invoices.status === "loading" && !invoices.data ? (
        <Loading />
      ) : invoices.status === "error" ? (
        <Message icon="warning" title="Couldn't load" message={invoices.error} />
      ) : (
        <FormScreen>
          {showOrders ? <Section><NavRow title="Purchase orders" onPress={() => router.push("/purchase-orders")} /></Section> : null}
          <Section>
            {invoices.data.invoices.length === 0 ? <NavRow title="No invoices" /> : null}
            {invoices.data.invoices.map((invoice) => (
              <NavRow
                key={invoice.id}
                icon="document"
                title={invoice.vendor ?? invoice.fileName}
                subtitle={[invoice.invoiceNumber, invoice.invoiceDate ? formatUtcDate(invoice.invoiceDate) : null].filter(Boolean).join(" · ") || undefined}
                value={invoice.amountMinor != null ? formatMoney(invoice.amountMinor, invoice.currency ?? "USD") : undefined}
                onPress={() => router.push(routes.invoice(invoice.id))} selected={isSelected(routes.invoice(invoice.id))}
              />
            ))}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
