import { api } from "@itam/convex/api";
import { Picker } from "@expo/ui";
import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { statusColorFor } from "~/components/receipt-status";
import { ErrorNote, FormScreen, InfoRow, Loading, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { useLive } from "~/lib/data";
import { formatDay, formatMoney, whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";

export { RouteError as ErrorBoundary } from "~/components/ui";

/** Fiscal budgets and asset sale proceeds by cost center for a fiscal year. */
export default function SaleProceedsScreen() {
  const { access, can } = useSession();
  if (!access) return <Loading />;
  if (!can("reports.read") || ("locationScope" in access && access.locationScope)) {
    return (
      <>
        <Stack.Screen options={{ title: "Budgets & sales", headerLargeTitle: false }} />
        <FormScreen>
          <ErrorNote message="Budgets and sale proceeds require report access across all locations." />
        </FormScreen>
      </>
    );
  }
  return <FiscalSummary />;
}

function FiscalSummary() {
  const router = useRouter();
  const { has } = useSession();
  const [fiscalYear, setFiscalYear] = useState<number | undefined>(undefined);
  const budgets = useLive(api.fiscal.budgets, fiscalYear !== undefined ? { fiscalYear } : {});

  if (budgets.status === "loading" && !budgets.data) return <Loading />;
  if (budgets.status === "error") {
    return (
      <>
        <Stack.Screen options={{ title: "Budgets & sales", headerLargeTitle: false }} />
        <FormScreen>
          <ErrorNote message={budgets.error} />
        </FormScreen>
      </>
    );
  }
  const data = budgets.data;
  if (!data) return <Loading />;

  const years = [
    data.currentFiscalYear - 2,
    data.currentFiscalYear - 1,
    data.currentFiscalYear,
    data.currentFiscalYear + 1,
  ];
  const selectedYear = fiscalYear ?? data.fiscalYear;
  const proceeds = data.saleProceeds;
  const activeCenters = data.rows.filter(
    (row) => row.budgetMinor !== null || row.actualMinor > 0 || row.proceedsMinor > 0,
  );

  return (
    <>
      <Stack.Screen options={{ title: "Budgets & sales", headerLargeTitle: false }} />
      <FormScreen>
        <Section>
          <Picker
            selectedValue={selectedYear}
            onValueChange={(value) => setFiscalYear(Number(value))}
          >
            {years.map((y) => (
              <Picker.Item key={y} label={`FY${y}`} value={y} />
            ))}
          </Picker>
          {has("exports") && has("maintenance") ? (
            <NavRow
              title="Export asset sales"
              icon="download"
              onPress={() => router.push({ pathname: "/exports", params: { kind: "asset_sales" } })}
            />
          ) : null}
        </Section>

        <Section title={`Sale proceeds · FY${selectedYear}`}>
          {proceeds.totals.length === 0 ? (
            <InfoRow label="No asset sales" value="—" />
          ) : (
            proceeds.totals.map((total) => (
              <InfoRow
                key={total.currency}
                label={`${total.currency} · ${whole(total.count)} ${total.count === 1 ? "sale" : "sales"}`}
                value={formatMoney(total.proceedsMinor, total.currency)}
              />
            ))
          )}
          {proceeds.unassigned.length > 0 ? (
            proceeds.unassigned.map((bucket) => (
              <InfoRow
                key={`unassigned-${bucket.currency}`}
                label={`No cost center (${bucket.currency})`}
                value={`${formatMoney(bucket.proceedsMinor, bucket.currency)} · ${whole(bucket.count)}`}
              />
            ))
          ) : null}
          <SectionFooter>
            <Note>Sale proceeds reduce net spend for each cost center.</Note>
          </SectionFooter>
        </Section>

        {activeCenters.length > 0 ? (
          activeCenters.map((row) => (
            <Section key={row.key} title={`${row.costCenter} · ${row.currency}`}>
              {row.budgetMinor !== null ? (
                <InfoRow label="Budget" value={formatMoney(row.budgetMinor, row.currency)} />
              ) : null}
              <InfoRow label={`Purchases (${whole(row.assetCount)})`} value={formatMoney(row.actualMinor, row.currency)} />
              <InfoRow label={`Sale proceeds (${whole(row.soldCount)})`} value={formatMoney(row.proceedsMinor, row.currency)} />
              <InfoRow label="Net spend" value={formatMoney(row.netSpendMinor, row.currency)} />
            </Section>
          ))
        ) : (
          <Section title="Cost centers">
            <InfoRow label="No budgets or spend" value="—" />
          </Section>
        )}

        <Section title={`Asset sales (${proceeds.sales.length})`}>
          {proceeds.sales.length === 0 ? (
            <InfoRow label="No sales recorded in this fiscal year" value="" />
          ) : (
            proceeds.sales.map((sale) => (
              <NavRow
                key={sale.disposalId}
                icon="money"
                title={`${sale.assetTag} · ${sale.assetName}`}
                subtitle={[
                  formatDay(sale.soldDay),
                  sale.buyerName,
                  sale.costCenter,
                  sale.receiptStatus ? `Receipt: ${statusColorFor(sale.receiptStatus).label}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                value={formatMoney(sale.proceedsMinor, sale.currency)}
                onPress={() => {
                  if (sale.receiptId) {
                    Alert.alert(`${sale.assetTag} · ${sale.assetName}`, undefined, [
                      { text: "Open asset", onPress: () => router.push(routes.asset(sale.assetId)) },
                      { text: "Open sale receipt", onPress: () => router.push(routes.receipt(sale.receiptId!)) },
                      { text: "Cancel", style: "cancel" },
                    ]);
                  } else {
                    router.push(routes.asset(sale.assetId));
                  }
                }}
              />
            ))
          )}
          {proceeds.capped ? (
            <SectionFooter>
              <Note>Showing the first sales for this fiscal year. Export asset sales for the full list.</Note>
            </SectionFooter>
          ) : null}
        </Section>
      </FormScreen>
    </>
  );
}
