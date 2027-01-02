import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { ASSET_STATUS_LABELS, ASSET_STATUSES, type AssetStatus } from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import { useConvex } from "convex/react";
import { File, Paths } from "expo-file-system";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { Stack, useRouter } from "expo-router";
import * as Sharing from "expo-sharing";
import { useState } from "react";
import { Alert, Platform } from "react-native";
import { LocationPicker } from "~/components/pickers";
import { PromptModal } from "~/components/prompt-modal";
import { toolbarIcons } from "~/components/toolbar";
import { FormScreen, InfoRow, Message, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

const FAMILIES = [
  ["assets", "Asset inventory"],
  ["custody", "Custody and acknowledgments"],
  ["stock", "Stock balances"],
  ["discovery", "Discovery queue"],
  ["reliability", "Reliability reviews"],
  ["financial", "Financial forecast"],
] as const;
type Family = (typeof FAMILIES)[number][0];
type Filters = { includeArchived?: boolean; assetStatus?: AssetStatus; warrantyWithinDays?: number; locationId?: Id<"locations"> };

export default function ReportsScreen() {
  const theme = useTheme();
  const { access, can } = useSession();
  const router = useRouter();
  const convex = useConvex();
  const { run } = useRun();
  const [family, setFamily] = useState<Family>("assets");
  const [filters, setFilters] = useState<Filters>({});
  const [saveOpen, setSaveOpen] = useState(false);
  const locationScoped = Boolean(access && "locationScope" in access && access.locationScope);
  const report = useLive(api.reporting.run, locationScoped ? "skip" : { family, filters });
  const saved = useLive(api.reporting.listSaved, locationScoped ? "skip" : {});
  const save = useMutation(api.reporting.save);
  const remove = useMutation(api.reporting.removeSaved);
  const assetFilters = family === "assets" || family === "financial";
  const set = (patch: Partial<Filters>) => setFilters((current) => ({ ...current, ...patch }));

  if (locationScoped) {
    return (
      <>
        <Stack.Screen options={{ title: "Reports", headerLargeTitle: false }} />
        <Message icon="lock" title="Not available" message="Company-wide reports require access to all locations." />
      </>
    );
  }

  async function exportAs(format: "excel" | "pdf") {
    await run(async () => {
      const doc = await convex.query(api.reporting.exportDocument, { family, filters, format });
      const file = new File(Paths.cache, doc.filename);
      if (file.exists) file.delete();
      file.create();
      if (format === "pdf") file.write(doc.body, { encoding: "base64" });
      else file.write(doc.body);
      await Sharing.shareAsync(file.uri, { mimeType: doc.contentType, dialogTitle: doc.filename });
    }, "Couldn't export");
  }

  const defaultFilterLabel = FAMILIES.find(([value]) => value === family)?.[1] ?? "Report";
  const commitSavedFilters = (name?: string) =>
    void run(() => save({ name: (name || defaultFilterLabel).trim() || defaultFilterLabel, family, filters }));

  const saveFilters = () => {
    if (Platform.OS === "ios" && typeof Alert.prompt === "function") {
      Alert.prompt("Save filters", undefined, (name) => commitSavedFilters(name), "plain-text", defaultFilterLabel);
    } else {
      setSaveOpen(true);
    }
  };

  return (
    <>
      <Stack.Screen options={{ title: "Reports", headerLargeTitle: false }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Menu icon={toolbarIcons.share()} accessibilityLabel="Export">
          <Stack.Toolbar.MenuAction onPress={() => void exportAs("excel")}>Excel</Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction onPress={() => void exportAs("pdf")}>PDF</Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction onPress={saveFilters}>Save filters…</Stack.Toolbar.MenuAction>
        </Stack.Toolbar.Menu>
      </Stack.Toolbar>
      <FormScreen>
        {access && can("reports.read") && !("locationScope" in access && access.locationScope) ? (
          <Section>
            <NavRow title="Endpoint posture & OS EOL" icon="verified" onPress={() => router.push(routes.endpointPosture)} />
            <NavRow title="Monthly executive summary" icon="sparkles" onPress={() => router.push(routes.monthlySummary())} />
            <NavRow title="Fleet hygiene & ghost assets" icon="verified" onPress={() => router.push(routes.fleetHygiene)} />
            <NavRow title="Budgets and sale proceeds" icon="money" onPress={() => router.push(routes.saleProceeds)} />
            <NavRow title="Hardware refresh forecast" icon="chart" onPress={() => router.push(routes.hardwareRefresh)} />
          </Section>
        ) : null}
        <Section>
          <Picker selectedValue={family} onValueChange={(value) => setFamily(value as Family)}>
            {FAMILIES.map(([value, label]) => (
              <Picker.Item key={value} label={label} value={value} />
            ))}
          </Picker>
          <Switch label="Include archived" value={!!filters.includeArchived} onValueChange={(on) => set({ includeArchived: on || undefined })} />
          {assetFilters ? (
            <>
              <Picker selectedValue={filters.assetStatus ?? ""} onValueChange={(value) => set({ assetStatus: (value || undefined) as AssetStatus | undefined })}>
                <Picker.Item label="Status: any" value="" />
                {ASSET_STATUSES.map((value) => (
                  <Picker.Item key={value} label={`Status: ${ASSET_STATUS_LABELS[value]}`} value={value} />
                ))}
              </Picker>
              <Picker selectedValue={filters.warrantyWithinDays ?? 0} onValueChange={(value) => set({ warrantyWithinDays: Number(value) || undefined })}>
                <Picker.Item label="Warranty ends: any time" value={0} />
                {[30, 60, 90, 180, 365].map((days) => (
                  <Picker.Item key={days} label={`Warranty ends within ${days} days`} value={days} />
                ))}
              </Picker>
              <LocationPicker value={filters.locationId ?? null} onChange={(id) => set({ locationId: (id ?? undefined) as Id<"locations"> | undefined })} noneLabel="Location: all" />
            </>
          ) : null}
        </Section>

        {saved.data && saved.data.saved.length > 0 ? (
          <Section title="Saved">
            {saved.data.saved.map((item) => (
              <NavRow
                key={item.id}
                icon="star"
                title={item.name}
                value={FAMILIES.find(([value]) => value === item.family)?.[1]}
                onPress={() =>
                  Alert.alert(item.name, undefined, [
                    {
                      text: "Use these filters",
                      onPress: () => {
                        setFamily(item.family as Family);
                        setFilters(item.filters as Filters);
                      },
                    },
                    { text: "Delete", style: "destructive", onPress: () => void run(() => remove({ savedId: item.id })) },
                    { text: "Cancel", style: "cancel" },
                  ])
                }
              />
            ))}
          </Section>
        ) : null}

        {report.status === "error" ? (
          <Section>
            <NavRow icon="warning" iconColor={theme.danger} title={report.error} />
          </Section>
        ) : null}
        {report.data ? (
          <>
            <Section>
              {report.data.summary.map((line) => (
                <Note key={line}>{line}</Note>
              ))}
              {report.data.capped ? (
                <SectionFooter>
                  <Note>Showing the first 50 rows. Export for all of them.</Note>
                </SectionFooter>
              ) : null}
            </Section>
            <Section title={report.data.title}>
              {report.data.rows.length === 0 ? <InfoRow label="No rows" value="" /> : null}
              {report.data.rows.map((row, index) => (
                <NavRow
                  key={index}
                  title={row[0] ?? ""}
                  subtitle={report
                    .data!.headers.slice(1)
                    .map((header, i) => (row[i + 1] ? `${header}: ${row[i + 1]}` : null))
                    .filter(Boolean)
                    .join("\n")}
                />
              ))}
            </Section>
          </>
        ) : report.status === "loading" ? (
          <Section>
            <NavRow title="Running…" />
          </Section>
        ) : null}
      </FormScreen>
      <PromptModal
        visible={saveOpen}
        title="Save filters"
        placeholder="Filter name"
        defaultValue={defaultFilterLabel}
        onCancel={() => setSaveOpen(false)}
        onConfirm={(name) => {
          setSaveOpen(false);
          commitSavedFilters(name);
        }}
      />
    </>
  );
}
