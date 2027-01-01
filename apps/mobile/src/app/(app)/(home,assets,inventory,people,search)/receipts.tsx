import { api } from "@itam/convex/api";
import { RECEIPT_KINDS, RECEIPT_KIND_LABELS, type ReceiptKind } from "@itam/shared";
import { Picker } from "@expo/ui";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { HeaderButton } from "~/components/header";
import { RECEIPT_STATUSES, type ReceiptStatus, statusColorFor } from "~/components/receipt-status";
import { toolbarIcons } from "~/components/toolbar";
import { FormScreen, Loading, Message, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { useLive } from "~/lib/data";
import { formatDate, whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { ScreenOptions, useIsSelected, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

const key = (value: string) => value.toLowerCase().replace(/[\s-]/g, "");

/** Staff receipts: everyone's (people.read) or your own. */
export default function ReceiptsScreen() {
  const router = useListRouter();
  const isSelected = useIsSelected();
  const inColumn = Boolean(useListColumn());
  const { can } = useSession();
  const canCompany = can("people.read");
  const canMine = can("acknowledgments.respond");
  const canCheckout = can("assets.assign") || can("inventory.write");
  const [scope, setScope] = useState<"company" | "mine">(canCompany ? "company" : "mine");
  const [status, setStatus] = useState<ReceiptStatus | "">("");
  const [kind, setKind] = useState<ReceiptKind | "">("");
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const effective = canCompany ? scope : "mine";
  const company = useLive(
    api.receipts.list,
    effective === "company" ? { status: status || undefined, kind: kind || undefined, search: debounced || undefined } : "skip",
  );
  const mine = useLive(api.receipts.listMine, effective === "mine" ? {} : "skip");
  const list = effective === "company" ? company : mine;
  const rows = (list.data?.receipts ?? []).filter(
    (row) =>
      effective === "company" ||
      ((!status || row.status === status) &&
        (!kind || row.kind === kind) &&
        (!debounced || key(row.reference).includes(key(debounced)) || key(row.recipientName).includes(key(debounced)))),
  );
  const capped = effective === "company" && !!(company.data as { capped?: boolean } | undefined)?.capped;

  return (
    <>
      <ScreenOptions
        options={{
          title: "Receipts",
          headerSearchBarOptions: {
            placeholder: effective === "company" ? "Person, reference, tag or serial" : "Reference",
            onChangeText: (event) => setSearch(event.nativeEvent.text),
          },
        }}
        columnRight={
          canCheckout
            ? () => (
                <HeaderButton
                  icon="add"
                  label="Checkout cart"
                  onPress={() => router.push(routes.checkoutCart())}
                />
              )
            : undefined
        }
      />
      {!inColumn && canCheckout ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon={toolbarIcons.add()}
            accessibilityLabel="Checkout cart"
            onPress={() => router.push(routes.checkoutCart())}
          />
        </Stack.Toolbar>
      ) : null}
      {list.status === "loading" && !list.data ? (
        <Loading />
      ) : list.status === "error" ? (
        <Message icon="warning" title="Couldn't load" message={list.error} />
      ) : (
        <FormScreen>
          <Section>
            {canCheckout ? (
              <>
                <NavRow
                  icon="receipt"
                  title="Checkout cart"
                  subtitle="Assign multiple assets & stock items on one receipt"
                  onPress={() => router.push(routes.checkoutCart())}
                />
                <NavRow icon="boxFill" title="Kits" onPress={() => router.push("/kits")} />
              </>
            ) : null}
            {canCompany && canMine ? (
              <Picker selectedValue={scope} onValueChange={(value) => setScope(value as "company" | "mine")}>
                <Picker.Item label="Everyone" value="company" />
                <Picker.Item label="Mine" value="mine" />
              </Picker>
            ) : null}
            <Picker selectedValue={kind} onValueChange={(value) => setKind(value as ReceiptKind | "")}>
              <Picker.Item label="All receipt types" value="" />
              {RECEIPT_KINDS.map((value) => (
                <Picker.Item key={value} label={RECEIPT_KIND_LABELS[value]} value={value} />
              ))}
            </Picker>
            <Picker selectedValue={status} onValueChange={(value) => setStatus(value as ReceiptStatus | "")}>
              <Picker.Item label="Any status" value="" />
              {RECEIPT_STATUSES.map((value) => (
                <Picker.Item key={value} label={statusColorFor(value).filter} value={value} />
              ))}
            </Picker>
          </Section>
          <Section>
            {rows.length === 0 ? <NavRow title={search || status || kind ? "No matches" : "No receipts"} /> : null}
            {rows.map((row) => (
              <NavRow
                key={row.id}
                icon={row.kind === "sale" ? "money" : "signature"}
                title={effective === "company" ? row.recipientName : row.reference}
                subtitle={[
                  row.kind === "sale" ? "Sale" : null,
                  effective === "company" ? row.reference : null,
                  `${whole(row.lineCount)} ${row.lineCount === 1 ? "item" : "items"}`,
                  formatDate(row.signedAt ?? row.requestedAt),
                ]
                  .filter(Boolean)
                  .join(" · ")}
                value={(row as { itemsChanged?: boolean }).itemsChanged ? "Items changed" : statusColorFor(row.status).filter}
                onPress={() => router.push(routes.receipt(row.id))} selected={isSelected(routes.receipt(row.id))}
              />
            ))}
            {capped ? (
              <SectionFooter>
                <Note>
                  {search
                    ? "Showing the first 100 matches among recent receipts. Type more to narrow it down."
                    : "Showing the newest 100. Search for a person, reference or asset tag to find older ones."}
                </Note>
              </SectionFooter>
            ) : null}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
