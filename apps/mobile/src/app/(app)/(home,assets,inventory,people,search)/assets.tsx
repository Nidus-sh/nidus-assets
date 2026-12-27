import { api } from "@itam/convex/api";
import { ASSET_STATUS_LABELS, ASSET_STATUSES, type AssetStatus } from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { Platform, View } from "react-native";
import { AssetRow } from "~/components/rows";
import { HeaderButton, HeaderScanButton } from "~/components/header";
import { EmptyState, FormScreen, LoadMore, Section } from "~/components/ui";
import { useLive, useLivePage } from "~/lib/data";
import { whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { ScreenOptions, useIsSelected, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function AssetsScreen() {
  const { can } = useSession();
  const router = useListRouter();
  const isSelected = useIsSelected();
  const params = useLocalSearchParams<{ status?: string }>();
  const [status, setStatus] = useState<AssetStatus | "">((params.status as AssetStatus) ?? "");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [query, setQuery] = useState("");

  // Home's KPI tiles open this tab with a status.
  useEffect(() => {
    if (params.status !== undefined) setStatus((params.status as AssetStatus) ?? "");
  }, [params.status]);

  const counts = useLive(api.assets.statusCounts, {});
  const { results, status: pageStatus, loadMore } = useLivePage(
    api.assets.listPage,
    { query: query.trim() || undefined, status: status || undefined, includeArchived },
    { initialNumItems: 40 },
  );

  return (
    <>
      <ScreenOptions
        options={{
          title: "Assets",
          headerSearchBarOptions: {
            placeholder: "Name, tag, serial or person",
            onChangeText: (event) => setQuery(event.nativeEvent.text),
            hideWhenScrolling: true,
          },
          headerRight: () => (
            <View style={{ flexDirection: "row", gap: Platform.OS === "ios" ? 16 : 20 }}>
              <HeaderScanButton />
              {can("assets.write") ? (
                <HeaderButton icon="add" label="New asset" onPress={() => router.push(routes.newAsset())} />
              ) : null}
            </View>
          ),
        }}
      />
      <FormScreen>
        <Section>
          <Picker selectedValue={status} onValueChange={(value) => setStatus(value as AssetStatus | "")}>
            <Picker.Item label="All statuses" value="" />
            {ASSET_STATUSES.map((value) => (
              <Picker.Item
                key={value}
                label={`${ASSET_STATUS_LABELS[value]}${counts.data ? ` (${whole(counts.data.counts[value] ?? 0)})` : ""}`}
                value={value}
              />
            ))}
          </Picker>
          <Switch label="Include archived" value={includeArchived} onValueChange={setIncludeArchived} />
        </Section>
        <Section>
          {results.map((asset) => (
            <AssetRow key={asset.id} asset={asset} onPress={() => router.push(routes.asset(asset.id))} selected={isSelected(routes.asset(asset.id))} />
          ))}
          {pageStatus === "Exhausted" && results.length === 0 ? (
            <EmptyState
              icon="assets"
              title={query ? "No matches" : "No assets"}
              message={query ? `Nothing matches “${query}”.` : "Assets you can see will show up here."}
            />
          ) : null}
          <LoadMore status={pageStatus} onLoad={() => loadMore(40)} />
        </Section>
      </FormScreen>
    </>
  );
}
