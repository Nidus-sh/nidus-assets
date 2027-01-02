import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { STOCK_FORECAST_RISK_LABELS } from "@itam/shared";
import { Stack, useRouter } from "expo-router";
import { Alert } from "react-native";
import { ActionRow, FormScreen, InfoRow, Loading, Message, NavRow, Note, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatMoney, whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function StockForecastScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { run, busy } = useRun();
  const state = useLive(api.stockForecast.live, {});
  const startAi = useMutation(api.stockForecast.startAiAnalysis);
  const applyReorder = useMutation(api.stockForecast.applyReorderPoint);
  const createPo = useMutation(api.stockForecast.createReplenishmentPo);

  if (state.status === "loading") {
    return (
      <>
        <Stack.Screen options={{ title: "Demand Forecast" }} />
        <Loading />
      </>
    );
  }
  if (state.status === "error" || !state.data) {
    return (
      <>
        <Stack.Screen options={{ title: "Demand Forecast" }} />
        <Message icon="warning" title="Couldn't load forecast" message={state.error ?? "Unavailable."} />
      </>
    );
  }

  const { snapshot, latestRun, aiEnabled, canWriteStock, canCreatePo } = state.data;
  const orderable = snapshot.items.filter((i) => i.suggestedOrderQty > 0);

  async function draftPoForItems(items: typeof orderable) {
    if (items.length === 0) return;
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const expectedDay = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    const firstVendor = items.find((i) => i.lastVendorName)?.lastVendorName ?? "Replenishment Vendor";
    const firstCurrency = items.find((i) => i.unitCurrency)?.unitCurrency ?? "USD";
    const res = await createPo({
      number: `PO-RESTOCK-${today}`,
      vendor: firstVendor,
      expectedDay,
      costCenter: "IT",
      currency: firstCurrency,
      lines: items.map((i) => ({
        stockItemId: i.stockItemId as Id<"stockItems">,
        quantity: Math.max(1, i.suggestedOrderQty || i.currentReorderPoint || 5),
        unitCostMinor: i.unitCostMinor ?? 0,
      })),
    });
    router.push(routes.purchaseOrders(res.orderId));
  }

  return (
    <>
      <Stack.Screen options={{ title: "Demand Forecast" }} />
      <FormScreen>
        <Section title="Overview">
          <InfoRow label="Out of stock" value={whole(snapshot.counts.stockout_now)} />
          <InfoRow label="Critical (< 14d)" value={whole(snapshot.counts.critical)} />
          <InfoRow label="Reorder soon" value={whole(snapshot.counts.soon)} />
          <InfoRow label="Slow / dead stock" value={whole(snapshot.counts.dead_stock)} />
          <InfoRow label="Total SKUs" value={whole(snapshot.totalSkus)} />
        </Section>

        <Section title="Actions">
          {aiEnabled && canWriteStock ? (
            <ActionRow
              icon="sparkles"
              label={busy ? "Analyzing…" : "Run AI demand brief"}
              disabled={busy}
              onPress={() => void run(() => startAi({}), "Couldn't run AI demand brief")}
            />
          ) : null}
          {canCreatePo && orderable.length > 0 ? (
            <ActionRow
              icon="truck"
              label={`Create replenishment PO (${orderable.length} SKU${orderable.length === 1 ? "" : "s"})`}
              disabled={busy}
              onPress={() => void run(() => draftPoForItems(orderable), "Couldn't create replenishment PO")}
            />
          ) : null}
        </Section>

        {latestRun?.aiResult?.overview ? (
          <Section title="AI replenishment brief">
            <Note>{latestRun.aiResult.overview}</Note>
            {latestRun.aiResult.insights.map((ins) => (
              <InfoRow key={ins.id} label={ins.title} value={ins.severity} />
            ))}
          </Section>
        ) : null}

        <Section title={`SKUs (${snapshot.items.length})`}>
          {snapshot.items.map((item) => (
            <NavRow
              key={item.stockItemId}
              icon={item.risk === "stockout_now" || item.risk === "critical" ? "warning" : item.risk === "soon" ? "clock" : "boxFill"}
              iconColor={
                item.risk === "stockout_now" || item.risk === "critical"
                  ? theme.danger
                  : item.risk === "soon"
                    ? theme.warning
                    : theme.secondaryText
              }
              title={item.name}
              subtitle={[
                item.sku,
                STOCK_FORECAST_RISK_LABELS[item.risk],
                `${whole(item.onHand)} on hand`,
                item.daysOfCover !== null ? `${item.daysOfCover}d cover` : "No recent burn",
                item.projectedStockoutDay ? `out ~${item.projectedStockoutDay}` : null,
                item.suggestedOrderQty > 0
                  ? `Order +${whole(item.suggestedOrderQty)}${
                      item.estimatedOrderMinor != null && item.unitCurrency
                        ? ` (${formatMoney(item.estimatedOrderMinor, item.unitCurrency)})`
                        : ""
                    }`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              onPress={() => {
                const buttons: { text: string; style?: "default" | "cancel" | "destructive"; onPress?: () => void }[] = [
                  { text: "Open stock item", onPress: () => router.push(routes.stock(item.stockItemId)) },
                ];
                if (canWriteStock && item.suggestedReorderPoint !== item.currentReorderPoint) {
                  buttons.push({
                    text: `Set reorder point to ${item.suggestedReorderPoint}`,
                    onPress: () =>
                      void run(
                        () =>
                          applyReorder({
                            stockItemId: item.stockItemId as Id<"stockItems">,
                            reorderPoint: item.suggestedReorderPoint,
                          }),
                        "Couldn't update reorder point",
                      ),
                  });
                }
                if (canCreatePo && item.suggestedOrderQty > 0) {
                  buttons.push({
                    text: `Draft PO for ${item.suggestedOrderQty}`,
                    onPress: () => void run(() => draftPoForItems([item]), "Couldn't draft PO"),
                  });
                }
                buttons.push({ text: "Cancel", style: "cancel" });
                Alert.alert(
                  `${item.sku} · ${item.name}`,
                  `30d/90d issued: ${item.issued30d}/${item.issued90d} · Lead: ${item.avgLeadTimeDays ?? snapshot.defaultLeadTimeDays}d`,
                  buttons,
                );
              }}
            />
          ))}
        </Section>
      </FormScreen>
    </>
  );
}
