import { api } from "@itam/convex/api";
import { COMPANY_FEATURE_DETAILS, type CompanyFeature, type DistanceUnit } from "@itam/shared";
import { Picker, Row, Switch } from "@expo/ui";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { ActionRow, ErrorNote, Field, FormScreen, Loading, Message, Note, RouteError, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { minorToInput, parseMoneyToMinor } from "~/lib/format";
import { useSession } from "~/lib/session";

export { RouteError as ErrorBoundary };

export default function AdminFeaturesScreen() {
  const { can } = useSession();
  const settings = useLive(api.companyModules.settings, can("admin.access") ? {} : "skip");
  const save = useMutation(api.companyModules.save);

  const [enabledSet, setEnabledSet] = useState<Set<CompanyFeature>>(new Set());
  const [distanceUnit, setDistanceUnit] = useState<DistanceUnit>("mi");
  const [entriesNeedProject, setEntriesNeedProject] = useState(false);
  const [laborRate, setLaborRate] = useState("");
  const [laborCurrency, setLaborCurrency] = useState("USD");
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const snapshotKey = settings.data ? JSON.stringify(settings.data) : "";
  useEffect(() => {
    if (!settings.data) return;
    setEnabledSet(
      new Set(settings.data.modules.filter((m) => m.enabled).map((m) => m.key as CompanyFeature)),
    );
    setDistanceUnit(settings.data.distanceUnit);
    setEntriesNeedProject(settings.data.entriesNeedProject);
    setLaborRate(minorToInput(settings.data.laborRateMinor));
    setLaborCurrency(settings.data.laborCurrency ?? "USD");
    setFormKey((k) => k + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshotKey]);

  if (!can("admin.access")) {
    return (
      <>
        <Stack.Screen options={{ title: "Features" }} />
        <Message icon="lock" title="Admin access required" message="Only company administrators can change company features." />
      </>
    );
  }
  if (settings.status === "loading" && !settings.data) {
    return (
      <>
        <Stack.Screen options={{ title: "Features" }} />
        <Loading />
      </>
    );
  }
  if (settings.status === "error") {
    return (
      <>
        <Stack.Screen options={{ title: "Features" }} />
        <Message icon="warning" title="Couldn't load features" message={settings.error} />
      </>
    );
  }

  const modules = settings.data.modules;
  const coreModules = modules.filter((m) => m.group === "core");
  const workModules = modules.filter((m) => m.group === "work");

  function toggle(key: CompanyFeature, on: boolean) {
    setEnabledSet((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  async function onSave() {
    setError(null);
    setNotice(null);
    let laborRateMinor: number | null = null;
    let currencyOut: string | null = null;
    if (laborRate.trim()) {
      const parsed = parseMoneyToMinor(laborRate);
      if (parsed === null || parsed < 0) {
        setError("Enter the hourly labor cost as a non-negative number.");
        return;
      }
      const code = laborCurrency.trim().toUpperCase();
      if (code.length !== 3) {
        setError("Use a 3-letter currency code such as USD.");
        return;
      }
      laborRateMinor = parsed;
      currencyOut = code;
    }

    setBusy(true);
    try {
      await save({
        enabled: [...enabledSet],
        distanceUnit,
        entriesNeedProject,
        laborRateMinor,
        laborCurrency: currencyOut,
      });
      setNotice("Features saved.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  function renderModuleRow(m: (typeof modules)[number]) {
    const deps = [
      ...m.requires.map((r) => COMPANY_FEATURE_DETAILS[r as CompanyFeature]?.label ?? r),
      ...(m.requiresAny.length > 0
        ? [
            `any of ${m.requiresAny
              .map((r) => COMPANY_FEATURE_DETAILS[r as CompanyFeature]?.label ?? r)
              .join(" or ")}`,
          ]
        : []),
    ];
    const hint = [
      m.description,
      deps.length > 0 ? `Requires ${deps.join(", ")}.` : null,
      m.planBlocked ? "Not included on your current plan." : null,
    ]
      .filter(Boolean)
      .join(" ");
    return (
      <Section key={m.key}>
        <Switch
          label={m.label}
          value={enabledSet.has(m.key as CompanyFeature)}
          onValueChange={(on) => toggle(m.key as CompanyFeature, on)}
        />
        <SectionFooter>
          <Note tone={m.planBlocked ? "danger" : "secondary"}>{hint}</Note>
        </SectionFooter>
      </Section>
    );
  }

  return (
    <>
      <Stack.Screen options={{ title: "Features" }} />
      <FormScreen>
        {notice ? (
          <Section>
            <SectionFooter>
              <Note>{notice}</Note>
            </SectionFooter>
          </Section>
        ) : null}
        <ErrorNote message={error} />

        <Section title="Save changes">
          <ActionRow
            icon="check"
            label={busy ? "Saving…" : "Save features & settings"}
            disabled={busy}
            onPress={() => void onSave()}
          />
          <SectionFooter>
            <Note>Turning a module off hides it from navigation without deleting any of its data.</Note>
          </SectionFooter>
        </Section>

        <Section title="Mileage, time & project costs">
          <Picker selectedValue={distanceUnit} onValueChange={(v) => setDistanceUnit(v as DistanceUnit)}>
            <Picker.Item label="Distance unit: Miles (mi)" value="mi" />
            <Picker.Item label="Distance unit: Kilometers (km)" value="km" />
          </Picker>
          <Switch
            label="Require a project on trips and time entries"
            value={entriesNeedProject}
            onValueChange={setEntriesNeedProject}
          />
          <Row spacing={8} alignment="center">
            <Field
              key={`rate-${formKey}`}
              label="Hourly labor cost"
              placeholder="Optional (e.g. 85.00)"
              defaultValue={laborRate}
              keyboardType="decimal-pad"
              onChangeText={setLaborRate}
            />
            <Field
              key={`cur-${formKey}`}
              placeholder="USD"
              defaultValue={laborCurrency}
              autoCapitalize="characters"
              maxLength={3}
              onChangeText={(t) => setLaborCurrency(t.toUpperCase())}
            />
          </Row>
        </Section>

        {coreModules.map(renderModuleRow)}
        {workModules.map(renderModuleRow)}

        <Section>
          <ActionRow
            icon="check"
            label={busy ? "Saving…" : "Save features & settings"}
            disabled={busy}
            onPress={() => void onSave()}
          />
        </Section>
      </FormScreen>
    </>
  );
}
