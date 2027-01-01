import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  ASSET_STATUS_LABELS,
  ASSET_STATUSES,
  canExport,
  EXPORT_FEATURES,
  EXPORT_FORMAT_LABELS,
  EXPORT_KIND_LABELS,
  EXPORT_KINDS,
  exportFormatsFor,
  exportHasArchived,
  exportIsPersonal,
  exportPeriodOptional,
  exportUsesPeriod,
  zipStored,
  type AssetStatus,
  type ExportFormat,
  type ExportKind,
  type Permission,
} from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import { useConvex } from "convex/react";
import { File, Paths } from "expo-file-system";
import { Stack, useLocalSearchParams } from "expo-router";
import * as Sharing from "expo-sharing";
import { useEffect, useState } from "react";
import { Alert, Linking } from "react-native";
import { ActionRow, ErrorNote, Field, FormScreen, Message, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { recentPeriodOptions } from "~/lib/buyout";
import { errorMessage, useLive, useMutation, useRun } from "~/lib/data";
import { formatDate, whole } from "~/lib/format";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Background CSV, Excel, and PDF exports plus scheduled recurring reports. */
export default function ExportsScreen() {
  const theme = useTheme();
  const convex = useConvex();
  const { has, access } = useSession();
  const params = useLocalSearchParams<{ kind?: string }>();
  const { busy, run } = useRun();

  const scoped = Boolean(access && "locationScope" in access && access.locationScope);
  const perms = (access?.permissions ?? []) as readonly Permission[];

  const availableKinds = EXPORT_KINDS.filter((k) => {
    const feat = EXPORT_FEATURES[k];
    if (feat && !has(feat)) return false;
    if (scoped && !exportIsPersonal(k)) return false;
    return canExport(k, perms);
  });

  const initialKind: ExportKind =
    availableKinds.find((k) => k === params.kind) ?? availableKinds[0] ?? "assets";
  const [kind, setKind] = useState<ExportKind>(initialKind);
  const formats = exportFormatsFor(kind);
  const [format, setFormat] = useState<ExportFormat>(formats[0] ?? "csv");
  const periods = recentPeriodOptions(12);
  const [period, setPeriod] = useState<string>(periods[0]?.value ?? "");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [status, setStatus] = useState<AssetStatus | "">("");

  const [schedOpen, setSchedOpen] = useState(false);
  const [schedName, setSchedName] = useState("");
  const [schedFreq, setSchedFreq] = useState<"weekly" | "monthly">("weekly");
  const [schedDow, setSchedDow] = useState(1);
  const [schedDom, setSchedDom] = useState(1);
  const [schedHour, setSchedHour] = useState(13);
  const [schedEmail, setSchedEmail] = useState(true);
  const [bundlingJobId, setBundlingJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const allowed = exportFormatsFor(kind);
    if (!allowed.includes(format)) {
      setFormat(allowed[0] ?? "csv");
    }
    if (exportUsesPeriod(kind)) {
      setSchedFreq("monthly");
      if (!period && periods[0]) setPeriod(periods[0].value);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  const jobs = useLive(api.dataExports.listMine, availableKinds.length > 0 ? {} : "skip");
  const schedules = useLive(api.reportSchedules.listMine, availableKinds.length > 0 ? {} : "skip");

  const start = useMutation(api.dataExports.start);
  const createSchedule = useMutation(api.reportSchedules.create);
  const updateSchedule = useMutation(api.reportSchedules.update);
  const removeSchedule = useMutation(api.reportSchedules.remove);
  const runScheduleNow = useMutation(api.reportSchedules.runNow);

  if (availableKinds.length === 0) {
    return (
      <>
        <Stack.Screen options={{ title: "Exports", headerLargeTitle: false }} />
        <Message
          icon="lock"
          title="Not available"
          message={
            scoped
              ? "Company-wide exports require access to all locations."
              : "Your role does not include export permissions."
          }
        />
      </>
    );
  }

  const requiresPeriod = exportUsesPeriod(kind);
  const optionalPeriod = exportPeriodOptional(kind);

  async function downloadMonthEndBundle(jobId: Id<"exportJobs">, reportUrl: string, reportFileName: string) {
    setBundlingJobId(jobId);
    setError(null);
    try {
      const meta = await convex.query(api.dataExports.invoiceFiles, { jobId });
      const entries: Array<{ path: string; data: Uint8Array }> = [];
      const reportRes = await fetch(reportUrl);
      if (!reportRes.ok) throw new Error("Could not download the month-end report.");
      entries.push({ path: reportFileName, data: new Uint8Array(await reportRes.arrayBuffer()) });
      for (const inv of meta.files) {
        const res = await fetch(inv.url);
        if (res.ok) {
          entries.push({ path: inv.path, data: new Uint8Array(await res.arrayBuffer()) });
        }
      }
      const zipped = zipStored(entries);
      const zipName = `${reportFileName.replace(/\.[^.]+$/, "")}-bundle.zip`;
      const out = new File(Paths.cache, zipName);
      if (out.exists) out.delete();
      out.create();
      out.write(bytesToBase64(zipped), { encoding: "base64" });
      await Sharing.shareAsync(out.uri, {
        mimeType: "application/zip",
        dialogTitle: zipName,
      });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBundlingJobId(null);
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: "Exports" }} />
      <FormScreen>
        <ErrorNote message={error} />

        <Section title="New export">
          <Picker selectedValue={kind} onValueChange={(value) => setKind(value as ExportKind)}>
            {availableKinds.map((k) => (
              <Picker.Item key={k} label={EXPORT_KIND_LABELS[k]} value={k} />
            ))}
          </Picker>
          {formats.length > 1 ? (
            <Picker selectedValue={format} onValueChange={(value) => setFormat(value as ExportFormat)}>
              {formats.map((fmt) => (
                <Picker.Item key={fmt} label={`Format: ${EXPORT_FORMAT_LABELS[fmt]}`} value={fmt} />
              ))}
            </Picker>
          ) : null}
          {requiresPeriod || optionalPeriod ? (
            <Picker selectedValue={period} onValueChange={(value) => setPeriod(String(value))}>
              {optionalPeriod ? <Picker.Item label="Period: all dates" value="" /> : null}
              {periods.map((opt) => (
                <Picker.Item key={opt.value} label={`Period: ${opt.label}`} value={opt.value} />
              ))}
            </Picker>
          ) : null}
          {exportHasArchived(kind) ? (
            <Switch label="Include archived" value={includeArchived} onValueChange={setIncludeArchived} />
          ) : null}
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
            disabled={busy || (requiresPeriod && !period)}
            onPress={() =>
              void run(() =>
                start({
                  kind,
                  format,
                  period: (requiresPeriod || optionalPeriod) && period ? period : undefined,
                  includeArchived: exportHasArchived(kind) ? includeArchived : undefined,
                  assetStatus: kind === "assets" && status ? status : undefined,
                }),
              )
            }
          />
          <ActionRow
            icon="calendar"
            label={schedOpen ? "Hide schedule options" : "Schedule recurring report…"}
            onPress={() => setSchedOpen((v) => !v)}
          />
          <SectionFooter>
            <Note>Exports build in the background and stay available for 7 days.</Note>
          </SectionFooter>
        </Section>

        {schedOpen ? (
          <Section title={`Schedule · ${EXPORT_KIND_LABELS[kind]}`}>
            <Field
              label="Report name"
              placeholder={`${EXPORT_KIND_LABELS[kind]} report`}
              defaultValue={schedName}
              onChangeText={setSchedName}
            />
            {!requiresPeriod ? (
              <Picker
                selectedValue={schedFreq}
                onValueChange={(v) => setSchedFreq(v as "weekly" | "monthly")}
              >
                <Picker.Item label="Cadence: Weekly" value="weekly" />
                <Picker.Item label="Cadence: Monthly" value="monthly" />
              </Picker>
            ) : null}
            {schedFreq === "weekly" && !requiresPeriod ? (
              <Picker selectedValue={schedDow} onValueChange={(v) => setSchedDow(Number(v))}>
                {WEEKDAYS.map((day, idx) => (
                  <Picker.Item key={day} label={`Every ${day}`} value={idx} />
                ))}
              </Picker>
            ) : (
              <Picker selectedValue={schedDom} onValueChange={(v) => setSchedDom(Number(v))}>
                {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                  <Picker.Item key={d} label={`Day ${d} of each month`} value={d} />
                ))}
              </Picker>
            )}
            <Picker selectedValue={schedHour} onValueChange={(v) => setSchedHour(Number(v))}>
              {Array.from({ length: 24 }, (_, h) => h).map((h) => (
                <Picker.Item key={h} label={`Hour (UTC): ${String(h).padStart(2, "0")}:00`} value={h} />
              ))}
            </Picker>
            <Switch label="Email me when ready" value={schedEmail} onValueChange={setSchedEmail} />
            <ActionRow
              icon="check"
              label="Save scheduled report"
              disabled={busy}
              onPress={() =>
                void run(async () => {
                  const freq = requiresPeriod ? "monthly" : schedFreq;
                  await createSchedule({
                    name: schedName.trim() || `${EXPORT_KIND_LABELS[kind]} report`,
                    kind,
                    format,
                    includeArchived: exportHasArchived(kind) ? includeArchived : false,
                    assetStatus: kind === "assets" && status ? status : undefined,
                    frequency: freq,
                    dayOfWeek: freq === "weekly" ? schedDow : undefined,
                    dayOfMonth: freq === "monthly" ? schedDom : undefined,
                    hourUtc: schedHour,
                    emailOwner: schedEmail,
                  });
                  setSchedOpen(false);
                  setSchedName("");
                })
              }
            />
          </Section>
        ) : null}

        <Section title="Your exports">
          {(jobs.data?.jobs ?? []).length === 0 ? <NavRow title="No exports yet" /> : null}
          {(jobs.data?.jobs ?? []).map((job) => {
            const hasBundle = job.status === "ready" && job.kind === "month_end" && job.invoiceCount > 0 && job.downloadUrl;
            return (
              <NavRow
                key={job.id}
                icon={job.status === "ready" ? "download" : job.status === "failed" ? "warning" : "clock"}
                iconColor={job.status === "failed" ? theme.danger : undefined}
                title={job.fileName}
                subtitle={
                  job.status === "ready"
                    ? [
                        `${whole(job.rowCount ?? 0)} rows${job.truncated ? " (truncated)" : ""}`,
                        hasBundle ? `${whole(job.invoiceCount)} invoices` : null,
                        `expires ${formatDate(job.expiresAt)}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : job.status === "failed"
                      ? (job.error ?? "Failed")
                      : `${job.status.charAt(0).toUpperCase()}${job.status.slice(1)}…`
                }
                value={bundlingJobId === job.id ? "Zipping…" : undefined}
                onPress={
                  job.downloadUrl
                    ? hasBundle
                      ? () =>
                          Alert.alert(job.fileName, `${whole(job.invoiceCount)} linked invoice files available.`, [
                            { text: "Download report only", onPress: () => void Linking.openURL(job.downloadUrl!) },
                            {
                              text: "Download .zip with invoices",
                              onPress: () => void downloadMonthEndBundle(job.id, job.downloadUrl!, job.fileName),
                            },
                            { text: "Cancel", style: "cancel" },
                          ])
                      : () => void Linking.openURL(job.downloadUrl!)
                    : undefined
                }
              />
            );
          })}
        </Section>

        {(schedules.data?.schedules.length ?? 0) > 0 ? (
          <Section title={`Scheduled reports (${schedules.data!.schedules.length})`}>
            {schedules.data!.schedules.map((sch) => (
              <NavRow
                key={sch.id}
                icon="calendar"
                title={sch.name}
                subtitle={[
                  EXPORT_KIND_LABELS[sch.kind as ExportKind] ?? sch.kind,
                  EXPORT_FORMAT_LABELS[sch.format as ExportFormat] ?? sch.format,
                  sch.cadence,
                  sch.lastError ? `Error: ${sch.lastError}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                value={sch.enabled ? "Active" : "Paused"}
                onPress={() =>
                  Alert.alert(sch.name, sch.cadence, [
                    {
                      text: "Run now",
                      onPress: () => void run(() => runScheduleNow({ scheduleId: sch.id })),
                    },
                    {
                      text: sch.enabled ? "Pause schedule" : "Resume schedule",
                      onPress: () =>
                        void run(() =>
                          updateSchedule({
                            scheduleId: sch.id,
                            enabled: !sch.enabled,
                            name: sch.name,
                            kind: sch.kind,
                            format: sch.format,
                            includeArchived: sch.includeArchived,
                            assetStatus: sch.assetStatus ?? undefined,
                            frequency: sch.frequency,
                            dayOfWeek: sch.dayOfWeek ?? undefined,
                            dayOfMonth: sch.dayOfMonth ?? undefined,
                            hourUtc: sch.hourUtc,
                            emailOwner: sch.emailOwner,
                          }),
                        ),
                    },
                    {
                      text: "Delete schedule",
                      style: "destructive",
                      onPress: () => void run(() => removeSchedule({ scheduleId: sch.id })),
                    },
                    { text: "Cancel", style: "cancel" },
                  ])
                }
              />
            ))}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
