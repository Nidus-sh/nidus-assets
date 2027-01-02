import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { DEPRECIATION_METHODS, DEPRECIATION_METHOD_LABELS, MAX_SALVAGE_PCT, type DepreciationMethod } from "@itam/shared";
import { Picker, Row } from "@expo/ui";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { PromptModal } from "~/components/prompt-modal";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, Message, NavRow, Note, RouteError, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation, useRun } from "~/lib/data";
import { formatMoney, minorToInput, parseMoneyToMinor } from "~/lib/format";
import { useSession } from "~/lib/session";

export { RouteError as ErrorBoundary };

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const COMMON_ZONES = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Phoenix",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
  "America/Toronto",
  "America/Vancouver",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Dublin",
  "Europe/Paris",
  "Europe/Berlin",
  "Europe/Amsterdam",
  "Europe/Madrid",
  "Europe/Stockholm",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Australia/Sydney",
  "Pacific/Auckland",
];

function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export default function AdminFinanceScreen() {
  const { can } = useSession();
  const { busy, run } = useRun();
  const policy = useLive(api.fiscal.policy, can("admin.access") ? {} : "skip");
  const setPolicy = useMutation(api.fiscal.setPolicy);
  const savePoThreshold = useMutation(api.fiscal.setPoApprovalThreshold);
  const setTimeZone = useMutation(api.fiscal.setTimeZone);
  const setCategoryDep = useMutation(api.fiscal.setCategoryDepreciation);
  const setRefreshPolicy = useMutation(api.fiscal.setRefreshPolicy);

  const [depMonths, setDepMonths] = useState("");
  const [depMethod, setDepMethod] = useState<DepreciationMethod>("straight_line");
  const [salvagePct, setSalvagePct] = useState("");
  const [poThreshold, setPoThreshold] = useState("");
  const [startMonth, setStartMonth] = useState(1);
  const [zone, setZone] = useState("UTC");
  const [customZoneOpen, setCustomZoneOpen] = useState(false);
  const [editingDepCat, setEditingDepCat] = useState<{
    id: Id<"categories">;
    name: string;
    months: number | null;
  } | null>(null);

  const [refreshCatId, setRefreshCatId] = useState<Id<"categories"> | null>(null);
  const [refreshBasis, setRefreshBasis] = useState<"none" | "purchase" | "warranty">("none");
  const [refreshMonths, setRefreshMonths] = useState("36");
  const [refreshCost, setRefreshCost] = useState("");
  const [refreshCurrency, setRefreshCurrency] = useState("USD");
  const [formKey, setFormKey] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!policy.data) return;
    setDepMonths(policy.data.companyMonths ? String(policy.data.companyMonths) : "");
    setDepMethod(policy.data.depreciationMethod);
    setSalvagePct(policy.data.salvageValuePct > 0 ? String(policy.data.salvageValuePct) : "");
    setPoThreshold(
      policy.data.poApprovalThresholdMinor != null
        ? minorToInput(policy.data.poApprovalThresholdMinor)
        : "",
    );
    setStartMonth(policy.data.fiscalYearStartMonth);
    setZone(policy.data.timeZone);
    setFormKey((k) => k + 1);
  }, [policy.data]);

  if (!can("admin.access")) {
    return (
      <>
        <Stack.Screen options={{ title: "Finance" }} />
        <Message icon="lock" title="Admin access required" message="Only company administrators can change fiscal and depreciation policy." />
      </>
    );
  }
  if (policy.status === "loading" && !policy.data) {
    return (
      <>
        <Stack.Screen options={{ title: "Finance" }} />
        <Loading />
      </>
    );
  }
  if (policy.status === "error") {
    return (
      <>
        <Stack.Screen options={{ title: "Finance" }} />
        <Message icon="warning" title="Couldn't load policy" message={policy.error} />
      </>
    );
  }

  const p = policy.data;
  const devZone = deviceTimeZone();
  const zoneChoices = [...new Set([p.timeZone, devZone, ...COMMON_ZONES])];

  async function saveCompanyPolicy() {
    setError(null);
    setNotice(null);
    const trimmed = depMonths.trim();
    let months: number | null = null;
    if (trimmed) {
      const parsed = Number(trimmed);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > p.maxMonths) {
        setError(`Depreciation must be 1 to ${p.maxMonths} whole months, or blank for ${p.defaultMonths}.`);
        return;
      }
      months = parsed;
    }
    let salvage = 0;
    if (salvagePct.trim()) {
      const parsedSalvage = Number(salvagePct.trim());
      if (!Number.isInteger(parsedSalvage) || parsedSalvage < 0 || parsedSalvage > MAX_SALVAGE_PCT) {
        setError(`Salvage floor must be a whole percentage from 0 to ${MAX_SALVAGE_PCT}.`);
        return;
      }
      salvage = parsedSalvage;
    }
    await run(async () => {
      await setPolicy({
        depreciationMonths: months,
        fiscalYearStartMonth: startMonth,
        depreciationMethod: depMethod,
        salvageValuePct: salvage,
      });
      setNotice("Fiscal & depreciation policy saved.");
    });
  }

  function pickRefreshCategory(cat: (typeof p.refreshCategories)[number]) {
    setRefreshCatId(cat.id);
    if (!cat.policy) {
      setRefreshBasis("none");
      setRefreshMonths(String(p.effectiveMonths));
      setRefreshCost("");
      setRefreshCurrency("USD");
    } else {
      if (cat.policy.schedule.basis === "purchase") {
        setRefreshBasis("purchase");
        setRefreshMonths(String(cat.policy.schedule.months));
      } else {
        setRefreshBasis("warranty");
      }
      setRefreshCost(minorToInput(cat.policy.replacement?.amountMinor));
      setRefreshCurrency(cat.policy.replacement?.currency ?? "USD");
    }
    setFormKey((k) => k + 1);
  }

  async function saveRefresh() {
    if (!refreshCatId) return;
    setError(null);
    setNotice(null);
    if (refreshBasis === "none") {
      await run(async () => {
        await setRefreshPolicy({ categoryId: refreshCatId, policy: null });
        setRefreshCatId(null);
        setNotice("Hardware refresh rule cleared.");
      });
      return;
    }
    let schedule: { basis: "purchase"; months: number } | { basis: "warranty" };
    if (refreshBasis === "purchase") {
      const m = Number(refreshMonths.trim());
      if (!Number.isInteger(m) || m < 1 || m > p.maxMonths) {
        setError(`Refresh age must be 1 to ${p.maxMonths} whole months.`);
        return;
      }
      schedule = { basis: "purchase", months: m };
    } else {
      schedule = { basis: "warranty" };
    }

    let replacement: { amountMinor: number; currency: string } | undefined;
    if (refreshCost.trim()) {
      const minor = parseMoneyToMinor(refreshCost);
      const cur = refreshCurrency.trim().toUpperCase();
      if (minor === null || minor < 0 || cur.length !== 3) {
        setError("Enter a valid replacement cost and 3-letter currency code.");
        return;
      }
      replacement = { amountMinor: minor, currency: cur };
    }

    await run(async () => {
      await setRefreshPolicy({
        categoryId: refreshCatId,
        policy: { schedule, ...(replacement ? { replacement } : {}) },
      });
      setRefreshCatId(null);
      setNotice("Hardware refresh rule saved.");
    });
  }

  return (
    <>
      <Stack.Screen options={{ title: "Finance" }} />
      <FormScreen>
        {notice ? (
          <Section>
            <SectionFooter>
              <Note>{notice}</Note>
            </SectionFooter>
          </Section>
        ) : null}
        <ErrorNote message={error} />

        <Section title="Fiscal year & default depreciation">
          <InfoRow label="Current fiscal year" value={`FY ${p.currentFiscalYear}`} />
          <Picker selectedValue={startMonth} onValueChange={(v) => setStartMonth(Number(v))}>
            {MONTHS.map((name, idx) => (
              <Picker.Item key={name} label={`Fiscal year starts: ${name}`} value={idx + 1} />
            ))}
          </Picker>
          <Field
            key={`dep-${formKey}`}
            label="Default life (months)"
            placeholder={`${p.defaultMonths} (default)`}
            defaultValue={depMonths}
            keyboardType="number-pad"
            onChangeText={setDepMonths}
          />
          <Picker selectedValue={depMethod} onValueChange={(v) => setDepMethod(v as DepreciationMethod)}>
            {DEPRECIATION_METHODS.map((m) => (
              <Picker.Item key={m} label={`Method: ${DEPRECIATION_METHOD_LABELS[m]}`} value={m} />
            ))}
          </Picker>
          <Field
            key={`salv-${formKey}`}
            label={`Salvage value floor (0–${MAX_SALVAGE_PCT}%)`}
            placeholder="0"
            defaultValue={salvagePct}
            keyboardType="number-pad"
            onChangeText={setSalvagePct}
          />
          <ActionRow
            icon="check"
            label="Save fiscal & depreciation policy"
            disabled={busy}
            onPress={() => void saveCompanyPolicy()}
          />
          <SectionFooter>
            <Note>{`Assets without a category override depreciate via ${DEPRECIATION_METHOD_LABELS[p.depreciationMethod]} over ${p.effectiveMonths} months (${p.salvageValuePct}% salvage floor).`}</Note>
          </SectionFooter>
        </Section>

        <Section title="Purchase order approvals">
          <Field
            key={`poth-${formKey}`}
            label="Approval threshold (blank = off)"
            placeholder="e.g. 2500"
            defaultValue={poThreshold}
            keyboardType="decimal-pad"
            onChangeText={setPoThreshold}
          />
          <ActionRow
            icon="check"
            label="Save PO approval threshold"
            disabled={busy}
            onPress={() => {
              setError(null);
              setNotice(null);
              const trimmed = poThreshold.trim();
              if (!trimmed) {
                void run(async () => {
                  await savePoThreshold({ thresholdMinor: null });
                  setNotice("Purchase order approval threshold turned off.");
                });
                return;
              }
              const minor = parseMoneyToMinor(trimmed);
              if (minor === null || minor < 0) {
                setError("Enter a valid non-negative amount, or leave blank to turn off.");
                return;
              }
              void run(async () => {
                await savePoThreshold({ thresholdMinor: minor });
                setNotice("Purchase order approval threshold saved.");
              });
            }}
          />
          <SectionFooter>
            <Note>Purchase orders at or above this amount wait in Approvals before receiving.</Note>
          </SectionFooter>
        </Section>

        <Section title="Company time zone">
          <Picker
            selectedValue={zone}
            onValueChange={(next) => {
              const nextZone = String(next);
              setZone(nextZone);
              void run(async () => {
                await setTimeZone({ timeZone: nextZone === "UTC" ? null : nextZone });
                setNotice(`Time zone set to ${nextZone}.`);
              });
            }}
          >
            {zoneChoices.map((tz) => (
              <Picker.Item key={tz} label={tz === devZone ? `${tz} (device)` : tz} value={tz} />
            ))}
          </Picker>
          <ActionRow
            icon="clock"
            label="Enter another IANA time zone…"
            onPress={() => setCustomZoneOpen(true)}
          />
          <SectionFooter>
            <Note>Month-end reports and scheduled email deliveries use this time zone.</Note>
          </SectionFooter>
        </Section>

        <Section title="Category depreciation overrides">
          {p.categories.length === 0 ? <InfoRow label="No asset categories yet" value="" /> : null}
          {p.categories.map((cat) => (
            <NavRow
              key={cat.id}
              title={cat.name}
              value={cat.months ? `${cat.months} mo` : `Default (${cat.effectiveMonths} mo)`}
              onPress={() => setEditingDepCat({ id: cat.id, name: cat.name, months: cat.months })}
            />
          ))}
          <SectionFooter>
            <Note>Tap a category to override its straight-line depreciation life, or clear it to follow the company default.</Note>
          </SectionFooter>
        </Section>

        <Section title="Hardware refresh schedule">
          {p.refreshCategories.map((cat) => {
            const summary = !cat.policy
              ? "Off"
              : cat.policy.schedule.basis === "purchase"
                ? `${cat.policy.schedule.months} mo${cat.policy.replacement ? ` · ${formatMoney(cat.policy.replacement.amountMinor, cat.policy.replacement.currency)}` : ""}`
                : `Warranty end${cat.policy.replacement ? ` · ${formatMoney(cat.policy.replacement.amountMinor, cat.policy.replacement.currency)}` : ""}`;
            return (
              <NavRow
                key={cat.id}
                title={cat.name}
                value={summary}
                onPress={() => pickRefreshCategory(cat)}
              />
            );
          })}
          <SectionFooter>
            <Note>Tap a category to configure when its equipment appears in Hardware Refresh forecasts.</Note>
          </SectionFooter>
        </Section>

        {refreshCatId ? (
          <Section
            title={`Edit refresh · ${p.refreshCategories.find((c) => c.id === refreshCatId)?.name ?? "Category"}`}
          >
            <Picker
              selectedValue={refreshBasis}
              onValueChange={(v) => setRefreshBasis(v as "none" | "purchase" | "warranty")}
            >
              <Picker.Item label="Schedule: Do not forecast" value="none" />
              <Picker.Item label="Schedule: Months from purchase" value="purchase" />
              <Picker.Item label="Schedule: At warranty expiration" value="warranty" />
            </Picker>
            {refreshBasis === "purchase" ? (
              <Field
                key={`rm-${formKey}`}
                label="Refresh age (months)"
                defaultValue={refreshMonths}
                keyboardType="number-pad"
                onChangeText={setRefreshMonths}
              />
            ) : null}
            {refreshBasis !== "none" ? (
              <Row spacing={8} alignment="center">
                <Field
                  key={`rc-${formKey}`}
                  label="Replacement cost"
                  placeholder="Optional"
                  defaultValue={refreshCost}
                  keyboardType="decimal-pad"
                  onChangeText={setRefreshCost}
                />
                <Field
                  key={`rcur-${formKey}`}
                  placeholder="USD"
                  defaultValue={refreshCurrency}
                  autoCapitalize="characters"
                  maxLength={3}
                  onChangeText={(t) => setRefreshCurrency(t.toUpperCase())}
                />
              </Row>
            ) : null}
            <ActionRow icon="check" label="Save refresh rule" disabled={busy} onPress={() => void saveRefresh()} />
            <ActionRow label="Cancel" onPress={() => setRefreshCatId(null)} />
          </Section>
        ) : null}
      </FormScreen>

      <PromptModal
        visible={customZoneOpen}
        title="IANA time zone"
        message="Enter an IANA time zone name such as Europe/Zurich or America/Bogota."
        defaultValue={zone}
        placeholder="Continent/City"
        confirmLabel="Save"
        onCancel={() => setCustomZoneOpen(false)}
        onConfirm={(val) => {
          setCustomZoneOpen(false);
          const trimmed = val.trim();
          if (!trimmed) return;
          void run(async () => {
            try {
              await setTimeZone({ timeZone: trimmed === "UTC" ? null : trimmed });
              setZone(trimmed);
              setNotice(`Time zone set to ${trimmed}.`);
            } catch (caught) {
              setError(errorMessage(caught));
            }
          });
        }}
      />

      <PromptModal
        visible={Boolean(editingDepCat)}
        title={editingDepCat ? `${editingDepCat.name} depreciation` : "Depreciation"}
        message={`Enter whole months (1–${p.maxMonths}), or leave blank to use the company default (${p.effectiveMonths} months).`}
        defaultValue={editingDepCat?.months ? String(editingDepCat.months) : ""}
        placeholder={`${p.effectiveMonths} (company default)`}
        confirmLabel="Save"
        onCancel={() => setEditingDepCat(null)}
        onConfirm={(val) => {
          const target = editingDepCat;
          setEditingDepCat(null);
          if (!target) return;
          const trimmed = val.trim();
          const parsed = trimmed ? Number(trimmed) : null;
          if (parsed !== null && (!Number.isInteger(parsed) || parsed < 1 || parsed > p.maxMonths)) {
            setError(`Enter 1 to ${p.maxMonths} whole months, or leave blank.`);
            return;
          }
          void run(async () => {
            await setCategoryDep({ categoryId: target.id, depreciationMonths: parsed });
            setNotice(`${target.name} depreciation updated.`);
          });
        }}
      />
    </>
  );
}
