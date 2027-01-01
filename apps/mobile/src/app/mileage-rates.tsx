import { api } from "@itam/convex/api";
import type { DistanceUnit } from "@itam/shared";
import { Picker, Row, Switch } from "@expo/ui";
import { useState } from "react";
import { Alert } from "react-native";
import { DateRow } from "~/components/date-row";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, EmptyState, ErrorNote, Field, FormScreen, Loading, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation, useRun } from "~/lib/data";
import { dayString, formatDay, formatMoney, parseMoneyToMinor } from "~/lib/format";

export default function MileageRatesSheet() {
  const { busy, run } = useRun();
  const config = useLive(api.mileage.config, {});
  const addRate = useMutation(api.mileage.addRate);
  const removeRate = useMutation(api.mileage.removeRate);

  const [unit, setUnit] = useState<DistanceUnit>("mi");
  const [rateText, setRateText] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [effectiveDate, setEffectiveDate] = useState<Date | null>(new Date(new Date().getFullYear(), 0, 1));
  const [fillMissing, setFillMissing] = useState(true);
  const [formKey, setFormKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (config.status === "loading" && !config.data) {
    return (
      <>
        <SheetHeader title="Mileage rates" cancelLabel="Done" />
        <Loading />
      </>
    );
  }

  const c = config.data;
  const canEdit = Boolean(c?.canEditRates);
  const rates = c?.rates ?? [];

  async function onAdd() {
    if (!effectiveDate) return;
    setError(null);
    const minor = parseMoneyToMinor(rateText);
    const cur = currency.trim().toUpperCase();
    if (minor === null || minor < 0 || cur.length !== 3) {
      setError("Enter a rate per mile/km (for example 0.70) and a 3-letter currency code.");
      return;
    }
    setSaving(true);
    try {
      await addRate({
        unit,
        currency: cur,
        rateMinor: minor,
        effectiveFrom: dayString(effectiveDate),
        fillMissing: fillMissing || undefined,
      });
      setRateText("");
      setFormKey((k) => k + 1);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <SheetHeader title="Mileage rates" cancelLabel="Done" />
      <FormScreen>
        <Section title={`Rates (${rates.length})`}>
          {rates.length === 0 ? (
            <EmptyState
              icon="money"
              title="No mileage rates configured"
              message="Add a reimbursement rate so logged trips calculate reimbursement automatically."
            />
          ) : null}
          {rates.map((r) => (
            <NavRow
              key={r.id}
              icon="money"
              title={`${formatMoney(r.rateMinor, r.currency)} / ${r.unit}`}
              subtitle={`Effective ${formatDay(r.effectiveFrom)}`}
              value={canEdit ? "Remove" : undefined}
              onPress={
                canEdit
                  ? () =>
                      Alert.alert(
                        `Remove ${formatMoney(r.rateMinor, r.currency)}/${r.unit} rate?`,
                        "Already-logged trips keep their recorded reimbursement.",
                        [
                          { text: "Cancel", style: "cancel" },
                          {
                            text: "Remove",
                            style: "destructive",
                            onPress: () => void run(() => removeRate({ rateId: r.id })),
                          },
                        ],
                      )
                  : undefined
              }
            />
          ))}
        </Section>

        {canEdit ? (
          <Section title="Add rate">
            <Picker selectedValue={unit} onValueChange={(v) => setUnit(v as DistanceUnit)}>
              <Picker.Item label="Per mile (mi)" value="mi" />
              <Picker.Item label="Per kilometer (km)" value="km" />
            </Picker>
            <Row spacing={8} alignment="center">
              <Field
                key={`rt-${formKey}`}
                label="Rate"
                placeholder="0.70"
                keyboardType="decimal-pad"
                onChangeText={setRateText}
              />
              <Field
                key={`rc-${formKey}`}
                placeholder="USD"
                defaultValue={currency}
                autoCapitalize="characters"
                maxLength={3}
                onChangeText={(t) => setCurrency(t.toUpperCase())}
              />
            </Row>
            <DateRow title="Effective from" value={effectiveDate} onChange={setEffectiveDate} optional={false} />
            <Switch
              label="Fill trips missing a rate"
              value={fillMissing}
              onValueChange={setFillMissing}
            />
            <ActionRow
              icon="add"
              label={saving ? "Adding…" : "Add mileage rate"}
              disabled={saving || busy || !rateText.trim() || !effectiveDate}
              onPress={() => void onAdd()}
            />
            <SectionFooter>
              <Note>IRS standard mileage rates and local rates apply starting on their effective date.</Note>
            </SectionFooter>
          </Section>
        ) : (
          <Section>
            <SectionFooter>
              <Note>Company administrators manage reimbursement rates.</Note>
            </SectionFooter>
          </Section>
        )}

        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
