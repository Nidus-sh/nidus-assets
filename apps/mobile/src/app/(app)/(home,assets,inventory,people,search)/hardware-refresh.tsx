import { api } from "@itam/convex/api";
import { forecastGroupKey, forecastYears, formatMinor, groupForecast, isoDate, validateMoney } from "@itam/shared";
import { Picker } from "@expo/ui";
import { usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Stack, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert } from "react-native";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, NavRow, Note, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDay, minorToInput } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";

export { RouteError as ErrorBoundary } from "~/components/ui";

type Category = FunctionReturnType<typeof api.fiscal.policy>["refreshCategories"][number];

export default function HardwareRefresh() {
  const { access, can } = useSession();
  if (!access) return <Loading />;
  if (!can("reports.read") || ("locationScope" in access && access.locationScope)) {
    return (
      <FormScreen>
        <ErrorNote message="Hardware refresh requires report access across all locations." />
      </FormScreen>
    );
  }
  return <Forecast />;
}

function Forecast() {
  const router = useRouter();
  const { has } = useSession();
  const policy = useLive(api.fiscal.policy, {});
  const replacementStatus = useLive(api.hardwareReplacements.status, {});
  const { results, status, loadMore } = usePaginatedQuery(api.fiscal.refreshForecast, {}, { initialNumItems: 250 });
  const [year, setYear] = useState<number>();
  const [quarter, setQuarter] = useState(0);
  const [center, setCenter] = useState("");
  const [limit, setLimit] = useState(30);
  const [editing, setEditing] = useState(false);
  const [categoryId, setCategoryId] = useState("");
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(250);
  }, [loadMore, status]);
  if (policy.error)
    return (
      <FormScreen>
        <ErrorNote message={policy.error} />
      </FormScreen>
    );
  if (!policy.data || status !== "Exhausted") return <Loading />;
  const { currentFiscalYear, refreshCategories, canEdit, maxMonths } = policy.data;
  const category = refreshCategories.find((row) => row.id === categoryId) ?? refreshCategories[0];
  const selected = year ?? currentFiscalYear;
  const due = results.filter((row) => row.fiscalYear === selected);
  const groups = groupForecast(due);
  const activeCenter = groups.some((row) => row.key === center) ? center : "";
  const devices = (
    quarter === -1
      ? results.filter((row) => row.due === null)
      : due.filter(
          (row) => (!quarter || quarter === row.quarter) && (!activeCenter || forecastGroupKey(row) === activeCenter),
        )
  ).sort((a, b) => (a.due ?? 0) - (b.due ?? 0) || a.assetTag.localeCompare(b.assetTag));
  return (
    <>
      <Stack.Screen options={{ title: "Hardware refresh", headerLargeTitle: false }} />
      <FormScreen>
        <Section>
          <Picker
            selectedValue={selected}
            onValueChange={(value) => {
              setYear(Number(value));
              setQuarter(0);
              setCenter("");
              setLimit(30);
            }}
          >
            {forecastYears(results, currentFiscalYear).map((y) => (
              <Picker.Item key={y} label={`FY${y}`} value={y} />
            ))}
          </Picker>
          <NavRow
            title="Prioritized replacements (AI)"
            icon="sparkles"
            subtitle={
              replacementStatus.data?.latestRun
                ? replacementStatus.data.latestRun.status === "ready"
                  ? `${replacementStatus.data.latestRun.recommendationCount} prioritized · ${replacementStatus.data.latestRun.plannedCount} planned`
                  : replacementStatus.data.latestRun.status === "running"
                    ? "Analysis running…"
                    : "Last run failed — tap to retry"
                : "Weigh age, warranty, repair costs, and support tickets alongside policy dates."
            }
            onPress={() => router.push(routes.hardwareReplacements())}
          />
          {has("exports") ? (
            <NavRow
              title="Export forecast"
              icon="download"
              onPress={() => router.push({ pathname: "/exports", params: { kind: "hardware_refresh" } })}
            />
          ) : null}
          {canEdit ? (
            <ActionRow label={editing ? "Hide policies" : "Refresh policies"} onPress={() => setEditing(!editing)} />
          ) : null}
        </Section>
        {canEdit && editing ? (
          <Section title="Refresh policies">
            {category ? (
              <>
                <Picker selectedValue={category.id} onValueChange={(value) => setCategoryId(String(value))}>
                  {refreshCategories.map((row) => (
                    <Picker.Item key={row.id} label={row.name} value={row.id} />
                  ))}
                </Picker>
                <PolicyFields
                  key={category.id + JSON.stringify(category.policy)}
                  category={category}
                  maxMonths={maxMonths}
                />
              </>
            ) : (
              <Note>Add an asset category first.</Note>
            )}
          </Section>
        ) : null}
        <Section title={`FY${selected} · ${due.length} due`}>
          <Note>Balance is the annual budget minus planned replacements. Actual spend is separate.</Note>
          {!groups.length ? (
            <Note>
              {refreshCategories.some((row) => row.policy)
                ? "No replacements due this year."
                : "An admin can turn on a refresh policy for each category."}
            </Note>
          ) : null}
        </Section>
        {groups.map((row) => (
          <Section key={row.key} title={`${row.center} · ${row.currency ?? "Missing cost"}`}>
            {row.quarters.map((bucket, index) =>
              bucket.count ? (
                <InfoRow
                  key={index}
                  label={`Q${index + 1} · ${bucket.count} due`}
                  value={row.currency ? formatMinor(bucket.cost, row.currency) : "Unknown"}
                />
              ) : null,
            )}
            <InfoRow label="Forecast" value={row.currency ? formatMinor(row.total, row.currency) : "Unknown"} />
            {row.budget !== null && row.currency ? (
              <>
                <InfoRow label="Budget" value={formatMinor(row.budget, row.currency)} />
                <InfoRow label="Balance" value={formatMinor(row.budget - row.total, row.currency)} />
              </>
            ) : (
              <Note>No matching budget</Note>
            )}
          </Section>
        ))}
        <Section title="Devices">
          <Picker
            selectedValue={quarter}
            onValueChange={(value) => {
              setQuarter(Number(value));
              setLimit(30);
            }}
          >
            <Picker.Item label="All quarters" value={0} />
            {[1, 2, 3, 4].map((q) => (
              <Picker.Item key={q} label={`Q${q}`} value={q} />
            ))}
            <Picker.Item label="Missing dates · all years" value={-1} />
          </Picker>
          {quarter !== -1 ? (
            <Picker
              selectedValue={activeCenter}
              onValueChange={(value) => {
                setCenter(String(value));
                setLimit(30);
              }}
            >
              <Picker.Item label="All cost centers" value="" />
              {groups.map((row) => (
                <Picker.Item key={row.key} label={`${row.center} · ${row.currency ?? "Missing cost"}`} value={row.key} />
              ))}
            </Picker>
          ) : null}
          {!devices.length ? <Note>No devices match this selection.</Note> : null}
          {devices.slice(0, limit).map((row) => (
            <NavRow
              key={row.assetId}
              title={`${row.assetTag} · ${row.name}`}
              subtitle={[
                row.due === null ? "Date missing" : `Q${row.quarter} · ${formatDay(isoDate(row.due))}`,
                row.basis === "warranty" ? "Warranty end" : `${row.months} months after purchase`,
                row.costCenter ?? "No cost center",
                row.currency && row.estimateMinor !== null ? formatMinor(row.estimateMinor, row.currency) : "Missing cost",
              ].join(" · ")}
              onPress={() => router.push(routes.asset(row.assetId))}
            />
          ))}
          {devices.length > limit ? <ActionRow label="Show more devices" onPress={() => setLimit(limit + 30)} /> : null}
        </Section>
      </FormScreen>
    </>
  );
}

function PolicyFields({ category, maxMonths }: { category: Category; maxMonths: number }) {
  const save = useMutation(api.fiscal.setRefreshPolicy);
  const { run, busy } = useRun();
  const { policy } = category;
  const [basis, setBasis] = useState<string>(policy?.schedule.basis ?? "off");
  const [months, setMonths] = useState(policy?.schedule.basis === "purchase" ? String(policy.schedule.months) : "");
  const [cost, setCost] = useState(minorToInput(policy?.replacement?.amountMinor));
  const [currency, setCurrency] = useState(policy?.replacement?.currency ?? "USD");
  const amount = cost.trim().replace(",", ".");
  const amountMinor = Math.round(Number(amount) * 100);
  const badPrice =
    basis !== "off" && !!amount && (!/^\d+(\.\d{1,2})?$/.test(amount) || !!validateMoney(amountMinor, currency));
  const badAge = basis === "purchase" && (!/^\d+$/.test(months) || Number(months) < 1 || Number(months) > maxMonths);
  return (
    <>
      <Picker selectedValue={basis} onValueChange={(value) => setBasis(String(value))}>
        <Picker.Item label="Off" value="off" />
        <Picker.Item label="Age since purchase" value="purchase" />
        <Picker.Item label="Warranty end" value="warranty" />
      </Picker>
      {basis === "purchase" ? (
        <Field label="Months" keyboardType="number-pad" defaultValue={months} onChangeText={setMonths} />
      ) : null}
      {badAge ? <Note tone="danger">{`Enter 1 to ${maxMonths} whole months.`}</Note> : null}
      {basis !== "off" ? (
        <>
          <Field label="Replacement cost" defaultValue={cost} keyboardType="decimal-pad" onChangeText={setCost} />
          <Field
            label="Currency"
            defaultValue={currency}
            maxLength={3}
            autoCapitalize="characters"
            onChangeText={setCurrency}
          />
          <Note>Leave cost blank to use each device’s purchase price.</Note>
          {badPrice ? <Note tone="danger">Check the price and three-letter currency code.</Note> : null}
        </>
      ) : null}
      <ActionRow
        label="Save policy"
        disabled={busy || badPrice || badAge}
        onPress={() =>
          void run(async () => {
            await save({
              categoryId: category.id,
              policy:
                basis === "off"
                  ? null
                  : {
                      schedule: basis === "purchase" ? { basis, months: Number(months) } : { basis: "warranty" },
                      ...(amount ? { replacement: { amountMinor, currency } } : {}),
                    },
            });
            Alert.alert("Refresh policy saved", category.name);
          })
        }
      />
    </>
  );
}
