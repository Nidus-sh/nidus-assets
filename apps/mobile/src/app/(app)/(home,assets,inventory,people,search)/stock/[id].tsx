import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Column, Row, Text } from "@expo/ui";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert } from "react-native";
import { PromptModal } from "~/components/prompt-modal";
import { RecordFieldsSection } from "~/components/record-fields";
import { toolbarIcons } from "~/components/toolbar";
import { FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDateTime, formatMoney, formatUtcDate, minorToInput, parseMoneyToMinor, whole } from "~/lib/format";
import { useRecents } from "~/lib/recents";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

const MOVEMENTS = [
  { type: "receipt", label: "Receive", icon: "download" },
  { type: "issue", label: "Issue", icon: "person" },
  { type: "transfer", label: "Transfer", icon: "move" },
  { type: "return", label: "Return", icon: "undo" },
  { type: "adjustment", label: "Adjust", icon: "tune" },
] as const;

export default function StockDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const stockItemId = id as Id<"stockItems">;
  const router = useRouter();
  const { can, has, access } = useSession();
  const theme = useTheme();
  const recents = useRecents();
  const { run } = useRun();
  const stock = useLive(api.stock.get, { stockItemId });
  const invoices = useLive(api.invoices.listForStock, has("invoices") ? { stockItemId } : "skip");
  const archive = useMutation(api.stock.archive);
  const restore = useMutation(api.stock.restore);
  const setUnitCost = useMutation(api.stock.setUnitCost);
  const [unitCostOpen, setUnitCostOpen] = useState(false);
  const unscoped = !(access && "locationScope" in access && access.locationScope);

  useEffect(() => {
    if (stock.data) recents.remember({ kind: "stock", id: stock.data.id, title: stock.data.name, subtitle: stock.data.sku });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stock.data?.id]);

  if (stock.status === "loading") return <Loading />;
  if (stock.status === "error") return <Message icon="warning" title="Couldn't load" message={stock.error} />;
  const item = stock.data;
  const onHand = item.balances.reduce((sum, row) => sum + row.quantity, 0);
  const low = onHand <= item.effectiveReorderPoint;
  const move = (type: string) => router.push({ pathname: "/stock-move/[id]", params: { id: stockItemId, type } });

  const confirmArchive = () =>
    Alert.alert(
      `Remove ${item.name}?`,
      onHand > 0 ? "Stock still on hand is recorded as an adjustment to zero." : "It leaves the inventory list. You can restore it later.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: onHand > 0 ? `Remove and write off ${whole(onHand)} ${item.unit}` : "Remove",
          style: "destructive",
          onPress: () => void run(() => archive({ stockItemId, writeOffRemaining: onHand > 0 })),
        },
      ],
    );

  const movementLine = (row: (typeof item.movements)[number]) => {
    const parts: string[] = [];
    if (row.fromLocationName && row.toLocationName) parts.push(`${row.fromLocationName} → ${row.toLocationName}`);
    else if (row.fromLocationName) parts.push(`from ${row.fromLocationName}`);
    else if (row.toLocationName) parts.push(`at ${row.toLocationName}`);
    if (row.recipient?.name) parts.push(`to ${row.recipient.name}`);
    if (row.issuedToLocationName) parts.push(`used at ${row.issuedToLocationName}`);
    if (row.actorName) parts.push(`by ${row.actorName}`);
    parts.push(formatDateTime(row.createdAt));
    return parts.join(" · ");
  };

  return (
    <>
      <Stack.Screen options={{ title: item.sku, headerLargeTitle: false }} />
      {can("inventory.write") ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon={toolbarIcons.more()} accessibilityLabel="More">
            <Stack.Toolbar.MenuAction
              icon={toolbarIcons.qr()}
              onPress={() => router.push({ pathname: "/label", params: { code: `SKU:${item.sku}`, title: item.name, subtitle: item.unit } })}
            >
              Label
            </Stack.Toolbar.MenuAction>
            {!item.isArchived ? (
              <Stack.Toolbar.MenuAction icon={toolbarIcons.edit()} onPress={() => router.push({ pathname: "/stock-form", params: { id: stockItemId } })}>
                Edit
              </Stack.Toolbar.MenuAction>
            ) : null}
            {!item.isArchived && has("invoices") ? (
              <Stack.Toolbar.MenuAction icon={toolbarIcons.link()} onPress={() => router.push({ pathname: "/invoice-upload", params: { stockItemId } })}>
                Attach invoice
              </Stack.Toolbar.MenuAction>
            ) : null}
            {item.isArchived ? (
              <Stack.Toolbar.MenuAction icon={toolbarIcons.restore()} onPress={() => void run(() => restore({ stockItemId }))}>
                Restore
              </Stack.Toolbar.MenuAction>
            ) : (
              <Stack.Toolbar.MenuAction icon={toolbarIcons.archive()} destructive onPress={confirmArchive}>
                Remove
              </Stack.Toolbar.MenuAction>
            )}
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}
      <FormScreen>
        <Section>
          <Column spacing={4}>
            <Text textStyle={{ fontSize: 22, fontWeight: "bold", color: theme.text }}>{item.name}</Text>
            <Text textStyle={{ color: theme.secondaryText }}>{item.sku}</Text>
            <Row spacing={6} alignment="center">
              <Text textStyle={{ fontSize: 40, fontWeight: "bold", color: low ? theme.warning : theme.text }}>{whole(onHand)}</Text>
              <Text textStyle={{ color: theme.secondaryText }}>{`${item.unit} on hand`}</Text>
            </Row>
            {low ? (
              <Text textStyle={{ color: theme.warning, fontSize: 15 }}>{`At or below the reorder point (${whole(item.effectiveReorderPoint)})`}</Text>
            ) : null}
            {item.isArchived ? <Text textStyle={{ color: theme.warning }}>Removed from inventory</Text> : null}
          </Column>
        </Section>

        {can("inventory.write") && !item.isArchived ? (
          <Section>
            {MOVEMENTS.map((movement) => (
              <NavRow key={movement.type} icon={movement.icon} title={movement.label} onPress={() => move(movement.type)} />
            ))}
          </Section>
        ) : null}

        <Section title="By location">
          {item.balances.length === 0 ? <InfoRow label="None on hand" value="" /> : null}
          {item.balances.map((balance) => (
            <NavRow
              key={balance.locationId}
              icon="location"
              title={balance.locationName ?? "Unknown location"}
              value={whole(balance.quantity)}
              onPress={() => router.push(routes.location(balance.locationId))}
            />
          ))}
        </Section>

        <Section title="Details">
          <InfoRow label="Unit" value={item.unit} />
          <InfoRow
            label="Reorder point"
            value={`${whole(item.effectiveReorderPoint)}${item.reorderPoint == null ? " (company default)" : ""}`}
            onPress={can("inventory.write") && !item.isArchived ? () => router.push({ pathname: "/reorder-point/[id]", params: { id: stockItemId } }) : undefined}
          />
          <InfoRow
            label="Unit cost"
            value={
              item.unitCostMinor != null && item.unitCurrency
                ? formatMoney(item.unitCostMinor, item.unitCurrency)
                : unscoped && can("inventory.write") && !item.isArchived
                  ? "Set…"
                  : "—"
            }
            onPress={
              unscoped && can("inventory.write") && !item.isArchived
                ? () => setUnitCostOpen(true)
                : undefined
            }
          />
          {item.conditionLabel ? <InfoRow label="Condition" value={item.conditionLabel} /> : null}
          {item.description?.trim() ? <Text textStyle={{ color: theme.text }}>{item.description}</Text> : null}
          {item.fieldRows.map((field) => (
            <InfoRow key={field.label} label={field.label} value={field.value} />
          ))}
          {item.extraFields.map((field) => (
            <InfoRow key={field.label} label={field.label} value={field.value} />
          ))}
        </Section>

        <RecordFieldsSection kind="stockItems" id={stockItemId} />

        {has("invoices") && (invoices.data?.invoices.length ?? 0) > 0 ? (
          <Section title="Invoices">
            {invoices.data!.invoices.map((invoice) => (
              <NavRow
                key={invoice.id}
                icon="document"
                title={invoice.vendor ?? invoice.fileName}
                subtitle={[invoice.invoiceNumber, invoice.invoiceDate ? formatUtcDate(invoice.invoiceDate) : null].filter(Boolean).join(" · ")}
                value={invoice.amountMinor != null ? formatMoney(invoice.amountMinor, invoice.currency ?? "USD") : undefined}
                onPress={() => router.push(routes.invoice(invoice.id))}
              />
            ))}
          </Section>
        ) : null}

        {item.movements.length > 0 ? (
          <Section title="Recent movements">
            {item.movements.map((row) => (
              <NavRow
                key={row.id}
                title={row.movementType.charAt(0).toUpperCase() + row.movementType.slice(1)}
                subtitle={movementLine(row)}
                value={row.quantity > 0 ? `+${whole(row.quantity)}` : whole(row.quantity)}
              />
            ))}
          </Section>
        ) : null}
      </FormScreen>
      <PromptModal
        visible={unitCostOpen}
        title="Unit cost"
        message={`Enter unit cost (${item.unitCurrency ?? "USD"}), or leave blank to clear it.`}
        defaultValue={minorToInput(item.unitCostMinor)}
        placeholder="0.00"
        confirmLabel="Save"
        onCancel={() => setUnitCostOpen(false)}
        onConfirm={(val) => {
          setUnitCostOpen(false);
          const trimmed = val.trim();
          if (!trimmed) {
            void run(() => setUnitCost({ stockItemId, unitCostMinor: null }));
            return;
          }
          const minor = parseMoneyToMinor(trimmed);
          if (minor === null || minor < 0) {
            Alert.alert("Invalid cost", "Enter a non-negative number.");
            return;
          }
          void run(() =>
            setUnitCost({
              stockItemId,
              unitCostMinor: minor,
              unitCurrency: item.unitCurrency ?? "USD",
            }),
          );
        }}
      />
    </>
  );
}
