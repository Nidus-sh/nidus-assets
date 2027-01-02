import { api } from "@itam/convex/api";
import { VENDOR_KIND_LABELS, type VendorKind } from "@itam/shared";
import { Switch } from "@expo/ui";
import { Stack } from "expo-router";
import { useMemo, useState } from "react";
import { Alert } from "react-native";
import { HeaderButton } from "~/components/header";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, EmptyState, FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { ScreenOptions, useIsSelected, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function VendorsScreen() {
  const { can } = useSession();
  const theme = useTheme();
  const router = useListRouter();
  const inColumn = Boolean(useListColumn());
  const isSelected = useIsSelected();
  const [includeArchived, setIncludeArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [importing, setImporting] = useState(false);

  const canRead = can("assets.read") || can("inventory.read");
  const listed = useLive(api.vendors.list, canRead ? { includeArchived } : "skip");
  const discovered = useLive(
    api.vendors.discoverUnlinked,
    listed.data?.canManage && (listed.data.totals.unlinkedVendorNames ?? 0) > 0 ? {} : "skip",
  );
  const importDiscovered = useMutation(api.vendors.importDiscovered);

  const vendors = useMemo(() => {
    const rows = listed.data?.vendors ?? [];
    const term = search.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter(
      (v) =>
        v.name.toLowerCase().includes(term) ||
        v.aliases.some((alias) => alias.toLowerCase().includes(term)) ||
        (v.accountNumber ?? "").toLowerCase().includes(term) ||
        (v.contactName ?? "").toLowerCase().includes(term) ||
        VENDOR_KIND_LABELS[v.kind as VendorKind].toLowerCase().includes(term),
    );
  }, [listed.data?.vendors, search]);

  const canManage = listed.data?.canManage ?? false;
  const openAdd = () => router.push(routes.vendorForm());

  function confirmImport() {
    const suggestions = discovered.data?.suggestions ?? [];
    if (suggestions.length === 0) return;
    Alert.alert(
      `Import ${suggestions.length} vendor${suggestions.length === 1 ? "" : "s"}?`,
      `Create vendor records for: ${suggestions.slice(0, 6).map((s) => s.name).join(", ")}${suggestions.length > 6 ? "…" : ""}`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Import",
          onPress: () => {
            setImporting(true);
            void importDiscovered({
              items: suggestions.slice(0, 50).map((s) => ({ name: s.name, kind: s.suggestedKind })),
            })
              .then((res) => Alert.alert("Vendors imported", `Created ${res.created} vendor record${res.created === 1 ? "" : "s"}.`))
              .catch((caught) => Alert.alert("Couldn't import vendors", errorMessage(caught)))
              .finally(() => setImporting(false));
          },
        },
      ],
    );
  }

  return (
    <>
      <ScreenOptions
        options={{
          title: "Vendors",
          headerSearchBarOptions: {
            placeholder: "Search vendors",
            onChangeText: (e) => setSearch(e.nativeEvent.text),
            onCancelButtonPress: () => setSearch(""),
          },
        }}
        columnRight={canManage ? () => <HeaderButton icon="add" label="Add vendor" onPress={openAdd} /> : undefined}
      />
      {!inColumn && canManage ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon={toolbarIcons.add()} accessibilityLabel="Add vendor" onPress={openAdd} />
        </Stack.Toolbar>
      ) : null}

      {listed.status === "loading" && !listed.data ? (
        <Loading />
      ) : listed.status === "error" ? (
        <Message icon="warning" title="Couldn't load vendors" message={listed.error} />
      ) : (
        <FormScreen>
          <Section>
            <InfoRow label="Active vendors" value={whole(listed.data.totals.count)} />
            {listed.data.totals.withOpenRmas > 0 ? (
              <InfoRow label="With open RMAs" value={whole(listed.data.totals.withOpenRmas)} />
            ) : null}
            {canManage && listed.data.totals.unlinkedVendorNames > 0 ? (
              <ActionRow
                icon="download"
                label={
                  importing
                    ? "Importing vendors…"
                    : `Import ${listed.data.totals.unlinkedVendorNames} vendor name${listed.data.totals.unlinkedVendorNames === 1 ? "" : "s"} from records`
                }
                onPress={confirmImport}
              />
            ) : null}
            <Switch label="Include archived" value={includeArchived} onValueChange={setIncludeArchived} />
          </Section>

          <Section title={`Vendors (${vendors.length})`}>
            {vendors.length === 0 ? (
              <EmptyState
                icon="company"
                title={listed.data.vendors.length === 0 ? "No vendors yet" : "No match"}
                message={
                  listed.data.vendors.length === 0
                    ? "Tap + to add a vendor or import names from existing records."
                    : "Try a different search."
                }
              />
            ) : null}
            {vendors.map((vendor) => {
              const href = routes.vendor(vendor.id);
              const subtitle = [
                VENDOR_KIND_LABELS[vendor.kind as VendorKind],
                vendor.accountNumber ? `Acct ${vendor.accountNumber}` : null,
                vendor.counts.assets > 0 ? `${vendor.counts.assets} asset${vendor.counts.assets === 1 ? "" : "s"}` : null,
                vendor.counts.contracts > 0 ? `${vendor.counts.contracts} contract${vendor.counts.contracts === 1 ? "" : "s"}` : null,
                vendor.isArchived ? "Archived" : null,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <NavRow
                  key={vendor.id}
                  icon="company"
                  iconColor={vendor.counts.openRmas > 0 ? theme.warning : undefined}
                  title={vendor.name}
                  subtitle={subtitle}
                  value={vendor.counts.openRmas > 0 ? `${vendor.counts.openRmas} RMA` : undefined}
                  selected={isSelected(href)}
                  onPress={() => router.push(href)}
                />
              );
            })}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
