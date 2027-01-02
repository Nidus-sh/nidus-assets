import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  ASSET_CONDITION_LABELS,
  ASSET_CONDITIONS,
  ASSET_OWNERSHIP,
  ASSET_OWNERSHIP_LABELS,
  ASSET_STATUS_LABELS,
  ASSET_STATUSES,
  BULK_ASSETS_MAX,
  type AssetAssignmentFilter,
  type AssetCondition,
  type AssetOwnership,
  type AssetSavedViewFilters,
  type AssetStatus,
  type AssetWarrantyFilter,
} from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Platform, View } from "react-native";
import { HeaderButton, HeaderScanButton } from "~/components/header";
import { PromptModal } from "~/components/prompt-modal";
import { AssetRow } from "~/components/rows";
import { ActionRow, EmptyState, FormScreen, LoadMore, NavRow, Section } from "~/components/ui";
import { useDebounced, useLive, useLivePage, useMutation, useRun } from "~/lib/data";
import { whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { ScreenOptions, useIsSelected, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function AssetsScreen() {
  const { can } = useSession();
  const theme = useTheme();
  const router = useListRouter();
  const isSelected = useIsSelected();
  const { run, busy } = useRun();
  const params = useLocalSearchParams<{ status?: string }>();
  const [status, setStatus] = useState<AssetStatus | "">((params.status as AssetStatus) ?? "");
  const [ownership, setOwnership] = useState<AssetOwnership | "">("");
  const [condition, setCondition] = useState<AssetCondition | "">("");
  const [warranty, setWarranty] = useState<AssetWarrantyFilter | "">("");
  const [assignment, setAssignment] = useState<AssetAssignmentFilter | "">("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [query, setQuery] = useState("");
  const [activeViewId, setActiveViewId] = useState("");
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const debouncedQuery = useDebounced(query.trim(), 250);

  // Home's KPI tiles open this tab with a status.
  useEffect(() => {
    if (params.status !== undefined) setStatus((params.status as AssetStatus) ?? "");
  }, [params.status]);

  const counts = useLive(api.assets.statusCounts, {});
  const savedViews = useLive(api.savedViews.list, {});
  const viewsList = savedViews.data?.views ?? [];
  const saveView = useMutation(api.savedViews.save);
  const removeView = useMutation(api.savedViews.remove);
  const bulkArchive = useMutation(api.assets.bulkArchive);
  const bulkUpdate = useMutation(api.assets.bulkUpdate);
  const createAudit = useMutation(api.auditCampaigns.create);

  const { results, status: pageStatus, loadMore } = useLivePage(
    api.assets.listPage,
    {
      query: debouncedQuery || undefined,
      status: status || undefined,
      ownership: ownership || undefined,
      condition: condition || undefined,
      warranty: warranty || undefined,
      assignment: assignment || undefined,
      includeArchived,
    },
    { initialNumItems: 40 },
  );

  const selectedSet = new Set(selectedIds);
  function toggleSelected(id: string) {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= BULK_ASSETS_MAX) {
        Alert.alert("Selection limit", `You can select up to ${BULK_ASSETS_MAX} assets at once.`);
        return prev;
      }
      return [...prev, id];
    });
  }

  function applySavedView(viewId: string) {
    setActiveViewId(viewId);
    if (!viewId) return;
    const found = viewsList.find((v) => v.id === viewId);
    if (!found) return;
    const f = found.filters;
    setStatus(f.status ?? "");
    setOwnership(f.ownership ?? "");
    setCondition(f.condition ?? "");
    setWarranty(f.warranty ?? "");
    setAssignment(f.assignment ?? "");
    setIncludeArchived(Boolean(f.includeArchived));
    setQuery(f.query ?? "");
  }

  function commitSaveView(name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    const filters: AssetSavedViewFilters = {
      ...(debouncedQuery ? { query: debouncedQuery } : {}),
      ...(status ? { status } : {}),
      ...(ownership ? { ownership } : {}),
      ...(condition ? { condition } : {}),
      ...(warranty ? { warranty } : {}),
      ...(assignment ? { assignment } : {}),
      ...(includeArchived ? { includeArchived: true } : {}),
    };
    void run(async () => {
      const res = await saveView({ name: trimmed, filtersJson: JSON.stringify(filters), shared: false });
      setActiveViewId(res.viewId);
    }, "Couldn't save view");
  }

  function openSaveViewPrompt() {
    if (Platform.OS === "ios" && typeof Alert.prompt === "function") {
      Alert.prompt("Save asset view", undefined, (name) => commitSaveView(name), "plain-text", "");
    } else {
      setSaveViewOpen(true);
    }
  }

  function openBulkActions() {
    if (selectedIds.length === 0) return;
    const ids = selectedIds as Id<"assets">[];
    Alert.alert(`${selectedIds.length} asset${selectedIds.length === 1 ? "" : "s"} selected`, "Choose a bulk action.", [
      {
        text: "Mark in stock",
        onPress: () =>
          void run(async () => {
            const res = await bulkUpdate({ assetIds: ids, status: "in_stock" });
            setSelectedIds([]);
            setSelectMode(false);
            Alert.alert("Updated", `${res.updated} updated, ${res.skipped} skipped.`);
          }, "Couldn't update assets"),
      },
      {
        text: "Launch self-audit",
        onPress: () =>
          void run(async () => {
            const dueDay = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
            const res = await createAudit({
              name: `Spot audit (${ids.length} assets)`,
              dueDay,
              assetIds: ids,
              sendEmails: true,
            });
            setSelectedIds([]);
            setSelectMode(false);
            router.push(routes.audit(res.campaignId));
          }, "Couldn't launch self-audit"),
      },
      {
        text: "Archive selected",
        style: "destructive",
        onPress: () =>
          void run(async () => {
            const res = await bulkArchive({ assetIds: ids });
            setSelectedIds([]);
            setSelectMode(false);
            Alert.alert("Archived", `${res.archived} archived, ${res.skipped.length} skipped.`);
          }, "Couldn't archive assets"),
      },
      { text: "Cancel", style: "cancel" },
    ]);
  }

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
        <Section title="Views & filters">
          {viewsList.length > 0 ? (
            <Picker selectedValue={activeViewId} onValueChange={(value) => applySavedView(String(value))}>
              <Picker.Item label="Saved view: none" value="" />
              {viewsList.map((v) => (
                <Picker.Item key={v.id} label={`${v.name}${v.shared ? " (Shared)" : ""}`} value={v.id} />
              ))}
            </Picker>
          ) : null}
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
          <Picker selectedValue={ownership} onValueChange={(value) => setOwnership(value as AssetOwnership | "")}>
            <Picker.Item label="All ownership" value="" />
            {ASSET_OWNERSHIP.map((value) => (
              <Picker.Item key={value} label={ASSET_OWNERSHIP_LABELS[value]} value={value} />
            ))}
          </Picker>
          <Picker selectedValue={condition} onValueChange={(value) => setCondition(value as AssetCondition | "")}>
            <Picker.Item label="All conditions" value="" />
            {ASSET_CONDITIONS.map((value) => (
              <Picker.Item key={value} label={`Condition: ${ASSET_CONDITION_LABELS[value]}`} value={value} />
            ))}
          </Picker>
          <Picker selectedValue={warranty} onValueChange={(value) => setWarranty(value as AssetWarrantyFilter | "")}>
            <Picker.Item label="Warranty: any" value="" />
            <Picker.Item label="Warranty: expiring in 30d" value="expiring_30" />
            <Picker.Item label="Warranty: under warranty" value="active" />
            <Picker.Item label="Warranty: expired" value="expired" />
            <Picker.Item label="Warranty: none recorded" value="missing" />
          </Picker>
          <Picker selectedValue={assignment} onValueChange={(value) => setAssignment(value as AssetAssignmentFilter | "")}>
            <Picker.Item label="Assignment: any" value="" />
            <Picker.Item label="Assigned only" value="assigned" />
            <Picker.Item label="Unassigned only" value="unassigned" />
          </Picker>
          <Switch label="Include archived" value={includeArchived} onValueChange={setIncludeArchived} />
          <ActionRow icon="star" label="Save current filters as view" onPress={openSaveViewPrompt} />
          {activeViewId && viewsList.find((v) => v.id === activeViewId)?.canDelete ? (
            <ActionRow
              icon="trash"
              label="Delete active saved view"
              destructive
              onPress={() =>
                void run(async () => {
                  await removeView({ viewId: activeViewId as Id<"savedViews"> });
                  setActiveViewId("");
                }, "Couldn't delete view")
              }
            />
          ) : null}
          {can("assets.write") ? (
            <>
              <ActionRow
                icon="checklist"
                label={selectMode ? `Done selecting (${selectedIds.length})` : "Bulk select assets"}
                onPress={() => {
                  if (selectMode) setSelectedIds([]);
                  setSelectMode((v) => !v);
                }}
              />
              {selectMode && selectedIds.length > 0 ? (
                <ActionRow
                  icon="bolt"
                  label={busy ? "Applying…" : `Bulk actions (${selectedIds.length} selected)`}
                  disabled={busy}
                  onPress={openBulkActions}
                />
              ) : null}
              <ActionRow
                icon="camera"
                label="New asset from photo (AI)"
                onPress={() => router.push(routes.newAsset({ photo: "1" }))}
              />
            </>
          ) : null}
        </Section>
        <Section>
          {results.map((asset) =>
            selectMode ? (
              <NavRow
                key={asset.id}
                icon={selectedSet.has(asset.id) ? "checkCircle" : "checkCircleOutline"}
                iconColor={selectedSet.has(asset.id) ? theme.tint : theme.secondaryText}
                title={asset.name}
                subtitle={[asset.assetTag, ASSET_STATUS_LABELS[asset.status]].filter(Boolean).join(" · ")}
                onPress={() => toggleSelected(asset.id)}
              />
            ) : (
              <AssetRow
                key={asset.id}
                asset={asset}
                onPress={() => router.push(routes.asset(asset.id))}
                selected={isSelected(routes.asset(asset.id))}
              />
            ),
          )}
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
      <PromptModal
        visible={saveViewOpen}
        title="Save asset view"
        placeholder="View name"
        onCancel={() => setSaveViewOpen(false)}
        onConfirm={(name) => {
          setSaveViewOpen(false);
          commitSaveView(name);
        }}
      />
    </>
  );
}
