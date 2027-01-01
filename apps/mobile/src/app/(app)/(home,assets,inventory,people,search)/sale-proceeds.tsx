import { api } from "@itam/convex/api";
import { PROJECT_STATUS_LABELS, type ProjectStatus } from "@itam/shared";
import { Picker, Row } from "@expo/ui";
import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { statusColorFor } from "~/components/receipt-status";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation, useRun } from "~/lib/data";
import { formatDay, formatMoney, minorToInput, parseMoneyToMinor, whole } from "~/lib/format";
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
  const { busy, run } = useRun();
  const [fiscalYear, setFiscalYear] = useState<number | undefined>(undefined);
  const budgets = useLive(api.fiscal.budgets, fiscalYear !== undefined ? { fiscalYear } : {});
  const setBudget = useMutation(api.fiscal.setBudget);
  const deleteBudget = useMutation(api.fiscal.deleteBudget);

  const [formOpen, setFormOpen] = useState(false);
  const [costCenter, setCostCenter] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [notes, setNotes] = useState("");
  const [formKey, setFormKey] = useState(0);
  const [error, setError] = useState<string | null>(null);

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

  async function onSaveBudget() {
    setError(null);
    const minor = parseMoneyToMinor(amount);
    const cur = currency.trim().toUpperCase();
    if (!costCenter.trim()) {
      setError("Enter a cost center name.");
      return;
    }
    if (minor === null || minor < 0 || cur.length !== 3) {
      setError("Enter a valid budget amount and 3-letter currency code.");
      return;
    }
    try {
      await setBudget({
        fiscalYear: selectedYear,
        costCenter: costCenter.trim(),
        currency: cur,
        amountMinor: minor,
        notes: notes.trim() || undefined,
      });
      setFormOpen(false);
      setCostCenter("");
      setAmount("");
      setNotes("");
      setFormKey((k) => k + 1);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: "Budgets & sales", headerLargeTitle: false }} />
      <FormScreen>
        <ErrorNote message={error} />
        <Section>
          <Picker
            selectedValue={selectedYear}
            onValueChange={(value) => setFiscalYear(Number(value))}
          >
            {years.map((y) => (
              <Picker.Item key={y} label={`FY${y}`} value={y} />
            ))}
          </Picker>
          {data.canEdit ? (
            <ActionRow
              icon="add"
              label={formOpen ? "Hide budget form" : `Set FY${selectedYear} cost-center budget`}
              onPress={() => setFormOpen((v) => !v)}
            />
          ) : null}
          {has("exports") && has("maintenance") ? (
            <NavRow
              title="Export asset sales"
              icon="download"
              onPress={() => router.push({ pathname: "/exports", params: { kind: "asset_sales" } })}
            />
          ) : null}
        </Section>

        {formOpen && data.canEdit ? (
          <Section title={`Budget · FY${selectedYear}`}>
            <Field
              key={`cc-${formKey}`}
              label="Cost center"
              placeholder="Engineering"
              defaultValue={costCenter}
              onChangeText={setCostCenter}
            />
            <Row spacing={8} alignment="center">
              <Field
                key={`amt-${formKey}`}
                label="Budget"
                placeholder="50000.00"
                defaultValue={amount}
                keyboardType="decimal-pad"
                onChangeText={setAmount}
              />
              <Field
                key={`cur-${formKey}`}
                placeholder="USD"
                defaultValue={currency}
                autoCapitalize="characters"
                maxLength={3}
                onChangeText={(t) => setCurrency(t.toUpperCase())}
              />
            </Row>
            <Field
              key={`nt-${formKey}`}
              label="Notes"
              placeholder="Optional"
              defaultValue={notes}
              onChangeText={setNotes}
            />
            <ActionRow icon="check" label="Save budget" disabled={busy} onPress={() => void onSaveBudget()} />
          </Section>
        ) : null}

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
          activeCenters.map((row) => {
            const pct =
              row.budgetMinor && row.budgetMinor > 0
                ? `${Math.round((row.actualMinor / row.budgetMinor) * 100)}%`
                : null;
            return (
              <Section key={row.key} title={`${row.costCenter} · ${row.currency}`}>
                {row.budgetMinor !== null ? (
                  <InfoRow
                    label="Budget"
                    value={`${formatMoney(row.budgetMinor, row.currency)}${pct ? ` (${pct} used)` : ""}`}
                  />
                ) : null}
                <InfoRow label={`Purchases (${whole(row.assetCount)})`} value={formatMoney(row.actualMinor, row.currency)} />
                {row.remainingMinor !== null ? (
                  <InfoRow
                    label={row.remainingMinor < 0 ? "Over budget" : "Remaining"}
                    value={formatMoney(Math.abs(row.remainingMinor), row.currency)}
                  />
                ) : null}
                <InfoRow label={`Sale proceeds (${whole(row.soldCount)})`} value={formatMoney(row.proceedsMinor, row.currency)} />
                <InfoRow label="Net spend" value={formatMoney(row.netSpendMinor, row.currency)} />
                {row.notes ? <InfoRow label="Notes" value={row.notes} /> : null}
                {data.canEdit ? (
                  <>
                    <ActionRow
                      icon="edit"
                      label={row.budgetMinor !== null ? "Edit budget" : "Set budget"}
                      onPress={() => {
                        setCostCenter(row.costCenter);
                        setAmount(minorToInput(row.budgetMinor));
                        setCurrency(row.currency);
                        setNotes(row.notes ?? "");
                        setFormKey((k) => k + 1);
                        setFormOpen(true);
                      }}
                    />
                    {row.budgetId ? (
                      <ActionRow
                        icon="trash"
                        destructive
                        label="Delete budget"
                        onPress={() =>
                          Alert.alert(`Delete ${row.costCenter} (${row.currency}) budget?`, undefined, [
                            { text: "Cancel", style: "cancel" },
                            {
                              text: "Delete",
                              style: "destructive",
                              onPress: () => void run(() => deleteBudget({ budgetId: row.budgetId! })),
                            },
                          ])
                        }
                      />
                    ) : null}
                  </>
                ) : null}
              </Section>
            );
          })
        ) : (
          <Section title="Cost centers">
            <InfoRow label="No budgets or spend" value="—" />
          </Section>
        )}

        {data.projectBudgets.length > 0 ? (
          <Section title={`Project budgets (${data.projectBudgets.length})`}>
            {data.projectBudgets.map((proj) => (
              <NavRow
                key={proj.id}
                icon="folder"
                title={proj.name}
                subtitle={`${proj.costCenter} · ${PROJECT_STATUS_LABELS[proj.status as ProjectStatus] ?? proj.status}`}
                value={formatMoney(proj.budgetMinor, proj.currency)}
                onPress={() => router.push(routes.project(proj.id))}
              />
            ))}
          </Section>
        ) : null}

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
