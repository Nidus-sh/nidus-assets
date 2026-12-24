import { api } from "@itam/convex/api";
import { ASSET_STATUS_LABELS, ASSET_STATUSES, exportHasArchived, type AssetStatus } from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import { Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Linking } from "react-native";
import { ActionRow, FormScreen, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { recentPeriodOptions } from "~/lib/buyout";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDate, whole } from "~/lib/format";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

const KINDS = [
  ["assets", "Assets", ["assets.read"]],
  ["stock", "Stock", ["inventory.read"]],
  ["hardware_refresh", "Hardware refresh forecast", ["reports.read"]],
  ["asset_sales", "Asset sales", ["reports.read"]],
  ["tickets", "Tickets", ["support.read"]],
  ["locations", "Locations", ["assets.read", "inventory.read"]],
  ["categories", "Categories", ["assets.read", "inventory.read"]],
] as const;

/** Background CSV and Excel exports, kept for 7 days. The list updates live as jobs finish. */
export default function ExportsScreen() {
  const theme = useTheme();
  const { can, has, access } = useSession();
  const params = useLocalSearchParams<{ kind?: string }>();
  const { busy, run } = useRun();
  const scoped = access && "locationScope" in access && access.locationScope;
  const kinds = KINDS.filter(
    ([value, , perms]) =>
      (value !== "hardware_refresh" || !scoped) &&
      (value !== "asset_sales" || (!scoped && has("maintenance"))) &&
      perms.some((perm) => can(perm)),
  );
  type Kind = (typeof KINDS)[number][0];
  const [kind, setKind] = useState<Kind>(kinds.find(([value]) => value === params.kind)?.[0] ?? kinds[0]?.[0] ?? "assets");
  const [format, setFormat] = useState<"csv" | "xlsx">("csv");
  const [period, setPeriod] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [status, setStatus] = useState<AssetStatus | "">("");
  const jobs = useLive(api.dataExports.listMine, {});
  const start = useMutation(api.dataExports.start);
  const supportsXlsx = kind === "hardware_refresh" || kind === "asset_sales";
  const periods = recentPeriodOptions(12);
  return (
    <>
      <Stack.Screen options={{ title: "Exports" }} />
      <FormScreen>
        <Section>
          <Picker selectedValue={kind} onValueChange={(value) => setKind(value as Kind)}>
            {kinds.map(([value, label]) => (
              <Picker.Item key={value} label={label} value={value} />
            ))}
          </Picker>
          {supportsXlsx ? (
            <Picker selectedValue={format} onValueChange={(value) => setFormat(value === "xlsx" ? "xlsx" : "csv")}>
              <Picker.Item label="CSV" value="csv" />
              <Picker.Item label="Excel" value="xlsx" />
            </Picker>
          ) : null}
          {kind === "asset_sales" ? (
            <Picker selectedValue={period} onValueChange={(value) => setPeriod(String(value))}>
              <Picker.Item label="Period: all dates" value="" />
              {periods.map((opt) => (
                <Picker.Item key={opt.value} label={`Period: ${opt.label}`} value={opt.value} />
              ))}
            </Picker>
          ) : null}
          {exportHasArchived(kind) ? <Switch label="Include archived" value={includeArchived} onValueChange={setIncludeArchived} /> : null}
          {kind === "assets" ? (
            <Picker selectedValue={status} onValueChange={(value) => setStatus(value as AssetStatus | "")}>
              <Picker.Item label="Status: any" value="" />
              {ASSET_STATUSES.map((value) => (
                <Picker.Item key={value} label={`Status: ${ASSET_STATUS_LABELS[value]}`} value={value} />
              ))}
            </Picker>
          ) : null}
          <ActionRow
            icon="download"
            label="Start export"
            disabled={busy}
            onPress={() =>
              void run(() =>
                start({
                  kind,
                  format: supportsXlsx ? format : "csv",
                  period: kind === "asset_sales" && period ? period : undefined,
                  includeArchived: exportHasArchived(kind) ? includeArchived : undefined,
                  assetStatus: kind === "assets" && status ? status : undefined,
                }),
              )
            }
          />
          <SectionFooter>
            <Note>Exports build in the background. Files are kept for 7 days.</Note>
          </SectionFooter>
        </Section>
        <Section title="Your exports">
          {(jobs.data?.jobs ?? []).length === 0 ? <NavRow title="No exports yet" /> : null}
          {(jobs.data?.jobs ?? []).map((job) => (
            <NavRow
              key={job.id}
              icon={job.status === "ready" ? "download" : job.status === "failed" ? "warning" : "clock"}
              iconColor={job.status === "failed" ? theme.danger : undefined}
              title={job.fileName}
              subtitle={
                job.status === "ready"
                  ? `${whole(job.rowCount ?? 0)} rows${job.truncated ? " (truncated)" : ""} · expires ${formatDate(job.expiresAt)}`
                  : job.status === "failed"
                    ? (job.error ?? "Failed")
                    : `${job.status.charAt(0).toUpperCase()}${job.status.slice(1)}…`
              }
              onPress={job.downloadUrl ? () => void Linking.openURL(job.downloadUrl!) : undefined}
            />
          ))}
        </Section>
      </FormScreen>
    </>
  );
}
