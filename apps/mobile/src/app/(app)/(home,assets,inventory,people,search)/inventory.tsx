import { api } from "@itam/convex/api";
import { Switch } from "@expo/ui";
import { useLocalSearchParams, Stack } from "expo-router";
import { useEffect, useState } from "react";
import { Platform, View } from "react-native";
import { HeaderButton, HeaderScanButton } from "~/components/header";
import { toolbarIcons } from "~/components/toolbar";
import { FormScreen, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive } from "~/lib/data";
import { whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { ScreenOptions, useIsSelected, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function InventoryScreen() {
  const { can } = useSession();
  const theme = useTheme();
  const router = useListRouter();
  const isSelected = useIsSelected();
  const inColumn = Boolean(useListColumn());
  const params = useLocalSearchParams<{ low?: string }>();
  const [lowOnly, setLowOnly] = useState(params.low === "1");
  const [query, setQuery] = useState("");
  const stock = useLive(api.stock.list, {});
  useEffect(() => {
    if (params.low !== undefined) setLowOnly(params.low === "1");
  }, [params.low]);

  const term = query.trim().toLowerCase();
  const items = (stock.data?.items ?? [])
    .filter((item) => !lowOnly || (item.onHand ?? Number.POSITIVE_INFINITY) <= item.effectiveReorderPoint)
    .filter((item) => !term || item.name.toLowerCase().includes(term) || item.sku.toLowerCase().includes(term) || (item.categoryName ?? "").toLowerCase().includes(term));

  return (
    <>
      <ScreenOptions
        options={{
          title: "Inventory",
          headerSearchBarOptions: { placeholder: "SKU, name or category", onChangeText: (event) => setQuery(event.nativeEvent.text) },
        }}
        columnRight={() => (
          <View style={{ flexDirection: "row", gap: Platform.OS === "ios" ? 16 : 20 }}>
            <HeaderScanButton />
            {can("inventory.write") ? (
              <HeaderButton icon="add" label="New stock item" onPress={() => router.push("/stock-form")} />
            ) : null}
          </View>
        )}
      />
      {!inColumn ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon={toolbarIcons.scan()} accessibilityLabel="Scan" onPress={() => router.push(routes.scan)} />
          {can("inventory.write") ? (
            <Stack.Toolbar.Button icon={toolbarIcons.add()} accessibilityLabel="New stock item" onPress={() => router.push("/stock-form")} />
          ) : null}
        </Stack.Toolbar>
      ) : null}
      {stock.status === "loading" ? (
        <Loading />
      ) : stock.status === "error" ? (
        <Message icon="warning" title="Couldn't load" message={stock.error} />
      ) : (
        <FormScreen>
          <Section>
            {can("inventory.write") || can("assets.assign") ? (
              <NavRow icon="boxFill" title="Kits" subtitle="Reusable equipment & stock bundles" onPress={() => router.push("/kits")} />
            ) : null}
            <NavRow icon="chart" title="Demand forecast" subtitle="Burn velocity, stockout ETAs & replenishment POs" onPress={() => router.push(routes.stockForecast)} />
            <Switch label="Low stock only" value={lowOnly} onValueChange={setLowOnly} />
          </Section>
          <Section>
            {items.map((item) => {
              const low = (item.onHand ?? Number.POSITIVE_INFINITY) <= item.effectiveReorderPoint;
              return (
                <NavRow
                  key={item.id}
                  title={item.name}
                  subtitle={[item.sku, item.categoryName].filter(Boolean).join(" · ")}
                  value={item.onHand == null ? undefined : `${whole(item.onHand)} ${item.unit}`}
                  iconColor={low ? theme.warning : undefined}
                  icon={low ? "warning" : undefined}
                  onPress={() => router.push(routes.stock(item.id))} selected={isSelected(routes.stock(item.id))}
                />
              );
            })}
            {items.length === 0 ? <NavRow title={lowOnly ? "Nothing is low" : term ? "No matches" : "No stock items"} /> : null}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
