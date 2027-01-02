import { api } from "@itam/convex/api";
import { AI_MODEL_SUGGESTIONS, AI_PROVIDERS, AI_PROVIDER_LABELS, DEFAULT_AI_MODELS, type AiProvider } from "@itam/shared";
import { Picker, Row, Switch } from "@expo/ui";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { Alert } from "react-native";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, Message, Note, RouteError, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useAction, useLive, useMutation } from "~/lib/data";
import { whole } from "~/lib/format";

export { RouteError as ErrorBoundary };

/** Company AI provider and per-feature opt-in switches (`admin.access`). */
export default function AdminAiScreen() {
  const settings = useLive(api.ai.settings, {});
  const save = useMutation(api.ai.save);
  const removeKey = useMutation(api.ai.removeKey);
  const test = useAction(api.aiTest.testConnection);

  const [askNidus, setAskNidus] = useState(false);
  const [askNidusActions, setAskNidusActions] = useState(false);
  const [invoiceReading, setInvoiceReading] = useState(false);
  const [contractReading, setContractReading] = useState(false);
  const [saasSavings, setSaasSavings] = useState(false);
  const [assetPhotoReading, setAssetPhotoReading] = useState(false);
  const [hardwareReplacements, setHardwareReplacements] = useState(false);
  const [csvImportAssist, setCsvImportAssist] = useState(false);
  const [ticketSummaries, setTicketSummaries] = useState(false);
  const [monthlyExecutiveSummary, setMonthlyExecutiveSummary] = useState(false);
  const [invoicePoMatching, setInvoicePoMatching] = useState(false);
  const [projectPlanning, setProjectPlanning] = useState(false);
  const [fleetHygiene, setFleetHygiene] = useState(false);
  const [stockForecasting, setStockForecasting] = useState(false);
  const [aiGovernance, setAiGovernance] = useState(false);
  const [provider, setProvider] = useState<AiProvider>("anthropic");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [inputRate, setInputRate] = useState("");
  const [outputRate, setOutputRate] = useState("");
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const updatedAt = settings.data?.updatedAt;
  useEffect(() => {
    if (settings.status !== "ready") return;
    const row = settings.data;
    setAskNidus(row.askNidus);
    setAskNidusActions(row.askNidusActions);
    setInvoiceReading(row.invoiceReading);
    setContractReading(row.contractReading);
    setSaasSavings(row.saasSavings);
    setAssetPhotoReading(row.assetPhotoReading);
    setHardwareReplacements(row.hardwareReplacements);
    setCsvImportAssist(row.csvImportAssist);
    setTicketSummaries(row.ticketSummaries);
    setMonthlyExecutiveSummary(row.monthlyExecutiveSummary);
    setInvoicePoMatching(row.invoicePoMatching);
    setProjectPlanning(row.projectPlanning);
    setFleetHygiene(row.fleetHygiene);
    setStockForecasting(row.stockForecasting);
    setAiGovernance(row.aiGovernance);
    setProvider(row.provider);
    setModel(row.model ?? "");
    setInputRate(row.askRates ? String(row.askRates.input) : "");
    setOutputRate(row.askRates ? String(row.askRates.output) : "");
    setApiKey("");
    setFormKey((k) => k + 1);
  }, [settings.status, updatedAt]);

  if (settings.status === "loading" && !settings.data) {
    return (
      <>
        <Stack.Screen options={{ title: "AI" }} />
        <Loading />
      </>
    );
  }
  if (settings.status === "error") {
    return (
      <>
        <Stack.Screen options={{ title: "AI" }} />
        <Message icon="warning" title="Couldn't load AI settings" message={settings.error} />
      </>
    );
  }

  const row = settings.data!;
  const savedKeyFits = row.keyProvider === provider && row.keyLast4;
  const canTest =
    row.enabled &&
    (invoiceReading || contractReading || saasSavings || assetPhotoReading || hardwareReplacements || csvImportAssist || ticketSummaries || monthlyExecutiveSummary || invoicePoMatching || projectPlanning || fleetHygiene || stockForecasting || aiGovernance || askNidus || askNidusActions) &&
    provider === row.provider &&
    !apiKey.trim() &&
    model.trim() === (row.model ?? "");

  async function onSave() {
    setBusy(true);
    setError(null);
    setNotice(null);
    let parsedRates: { input: number; output: number } | null = null;
    if (inputRate.trim() || outputRate.trim()) {
      const inp = Number(inputRate.trim());
      const out = Number(outputRate.trim());
      if (!Number.isFinite(inp) || inp < 0 || !Number.isFinite(out) || out < 0) {
        setError("Enter non-negative dollar rates per 1M input and output tokens, or clear both.");
        setBusy(false);
        return;
      }
      parsedRates = { input: inp, output: out };
    }
    try {
      await save({
        invoiceReading,
        contractReading,
        saasSavings,
        assetPhotoReading,
        hardwareReplacements,
        csvImportAssist,
        ticketSummaries,
        monthlyExecutiveSummary,
        invoicePoMatching,
        projectPlanning,
        fleetHygiene,
        stockForecasting,
        aiGovernance,
        askNidus,
        askNidusActions: askNidus ? askNidusActions : false,
        askRates: parsedRates,
        provider,
        model: model.trim() || null,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      setApiKey("");
      setFormKey((k) => k + 1);
      setNotice("AI settings saved.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onTest() {
    setTesting(true);
    setError(null);
    setNotice(null);
    try {
      const result = await test({});
      if (result.ok) setNotice(result.message);
      else setError(result.message);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setTesting(false);
    }
  }

  function confirmRemoveKey() {
    Alert.alert(
      "Remove saved AI key?",
      "This removes the saved API key and turns off GUS, invoice reading, invoice-to-PO matching, contract reading, SaaS overlap review, equipment photo reading, hardware replacement recommendations, CSV import mapping, support ticket summaries, monthly executive summaries, AI project planning, fleet hygiene analysis, stock demand forecasting, and AI governance review for this company.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove key",
          style: "destructive",
          onPress: () =>
            void (async () => {
              setBusy(true);
              setError(null);
              setNotice(null);
              try {
                await removeKey({});
                setNotice("Key removed. All AI features are off.");
              } catch (caught) {
                setError(errorMessage(caught));
              } finally {
                setBusy(false);
              }
            })(),
        },
      ],
    );
  }

  return (
    <>
      <Stack.Screen options={{ title: "AI" }} />
      <FormScreen>
        {notice ? (
          <Section>
            <SectionFooter>
              <Note>{notice}</Note>
            </SectionFooter>
          </Section>
        ) : null}
        <ErrorNote message={error} />

        <Section title="Features">
          <Switch
            label="Chat with GUS"
            value={askNidus}
            onValueChange={(value) => {
              setAskNidus(value);
              if (!value) setAskNidusActions(false);
            }}
          />
          <Switch
            label="GUS actions (edits require approval)"
            value={askNidus && askNidusActions}
            onValueChange={(value) => {
              setAskNidusActions(value);
              if (value && !askNidus) setAskNidus(true);
            }}
          />
          <Switch label="Read invoices with AI" value={invoiceReading} onValueChange={setInvoiceReading} />
          <Switch label="Match invoice lines to POs (AI)" value={invoicePoMatching} onValueChange={setInvoicePoMatching} />
          <Switch label="Read contracts with AI" value={contractReading} onValueChange={setContractReading} />
          <Switch label="Analyze SaaS overlap & savings (AI)" value={saasSavings} onValueChange={setSaasSavings} />
          <Switch label="Read equipment & label photos (AI)" value={assetPhotoReading} onValueChange={setAssetPhotoReading} />
          <Switch label="Prioritize hardware replacements (AI)" value={hardwareReplacements} onValueChange={setHardwareReplacements} />
          <Switch label="Map & clean CSV imports (AI)" value={csvImportAssist} onValueChange={setCsvImportAssist} />
          <Switch label="Summarize support tickets & hardware issues (AI)" value={ticketSummaries} onValueChange={setTicketSummaries} />
          <Switch label="Draft monthly executive summaries (AI)" value={monthlyExecutiveSummary} onValueChange={setMonthlyExecutiveSummary} />
          <Switch label="Draft IT project plans (AI)" value={projectPlanning} onValueChange={setProjectPlanning} />
          <Switch label="Prioritize fleet hygiene & ghost assets (AI)" value={fleetHygiene} onValueChange={setFleetHygiene} />
          <Switch label="Summarize stock demand forecasts (AI)" value={stockForecasting} onValueChange={setStockForecasting} />
          <Switch label="Analyze Shadow AI & OAuth scope risks (AI)" value={aiGovernance} onValueChange={setAiGovernance} />
          <SectionFooter>
            <Note>
              Your provider bills your account for enabled features. Invoice reading sends the selected file and category names. Invoice-to-PO matching sends extracted invoice lines and permitted purchase order summaries (no employee names, emails, or serial numbers). Contract reading sends the uploaded contract PDF. Equipment photo reading sends the photo and asset category names. Hardware replacement recommendations send anonymized age, warranty, repair, and ticket summaries (no employee names, emails, or serial numbers). CSV import mapping sends uploaded CSV headers, up to 10 sample rows, and allowed import column names (never the full file or existing inventory records). Support ticket summaries send anonymized asset hardware details and sanitized ticket subjects/excerpts within your location scope (never requester emails, attachments, employee names, or serial numbers). Monthly executive summaries send aggregate monthly spending, inventory counts, fiscal-year cost-center budgets, and upcoming risk counts (no employee names, emails, serial numbers, or file names). AI project planning sends your project brief, accessible location names, existing task titles, and permitted stock quantities and recorded category/asset reference prices within your role and location scope (no employee names, emails, or serial numbers). Fleet hygiene sends anonymized ghost-asset counts, reconciliation metrics, and vendor variants (no employee names, emails, or serial numbers). Stock demand forecasting sends SKU burn velocity, lead times, days of cover, and onboarding demand counts (no employee names, emails, or serial numbers). Shadow AI review sends discovered AI tool names, categories, OAuth risk levels, and compliance statuses (no employee names or emails). SaaS overlap review sends anonymized license and Entra app summaries (no employee names or emails). GUS sends your chat messages, any attached photo, and only the specific records looked up for your conversation (within your role and location scope); proposed edits always require approval before applying.
            </Note>
          </SectionFooter>
        </Section>

        <Section title="Provider">
          {row.enabled && row.readBy ? <InfoRow label="Active" value={row.readBy} /> : null}
          <Picker
            selectedValue={provider}
            onValueChange={(value) => {
              const next = value as AiProvider;
              if (next === provider) return;
              setProvider(next);
              setApiKey("");
              setModel(next === row.provider ? (row.model ?? "") : "");
              setFormKey((k) => k + 1);
            }}
          >
            {AI_PROVIDERS.map((value) => (
              <Picker.Item key={value} label={AI_PROVIDER_LABELS[value]} value={value} />
            ))}
          </Picker>
          <Picker
            selectedValue={
              AI_MODEL_SUGGESTIONS[provider].some((m) => m === model.trim())
                ? model.trim()
                : ""
            }
            onValueChange={(value) => {
              const v = String(value);
              if (!v) return;
              setModel(v);
              setFormKey((k) => k + 1);
            }}
          >
            <Picker.Item label={`Suggested model (${DEFAULT_AI_MODELS[provider]})`} value="" />
            {AI_MODEL_SUGGESTIONS[provider].map((m) => (
              <Picker.Item key={m} label={m} value={m} />
            ))}
          </Picker>
          <Field
            key={`model-${formKey}`}
            label="Model"
            placeholder={DEFAULT_AI_MODELS[provider]}
            defaultValue={model}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setModel}
          />
          <Field
            key={`key-${formKey}`}
            label={`${AI_PROVIDER_LABELS[provider]} API key`}
            placeholder={savedKeyFits ? `Saved key ends in ${row.keyLast4}` : `Enter ${AI_PROVIDER_LABELS[provider]} API key`}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setApiKey}
          />
          <SectionFooter>
            <Note>
              {`Blank model uses ${DEFAULT_AI_MODELS[provider]}.${savedKeyFits ? " Leave the API key blank to keep the saved key." : ""}${
                row.keyProvider && row.keyProvider !== provider
                  ? ` Saving removes the saved ${AI_PROVIDER_LABELS[row.keyProvider]} key.`
                  : ""
              }`}
            </Note>
          </SectionFooter>
        </Section>

        <Section title="GUS usage & token rates">
          <InfoRow label="GUS requests" value={whole(row.askUsage?.requests ?? 0)} />
          <InfoRow label="Input tokens" value={whole(row.askUsage?.input ?? 0)} />
          <InfoRow label="Output tokens" value={whole(row.askUsage?.output ?? 0)} />
          {row.askUsage && row.askRates ? (
            <InfoRow
              label="Estimated spend"
              value={`$${(
                (row.askUsage.input / 1_000_000) * row.askRates.input +
                (row.askUsage.output / 1_000_000) * row.askRates.output
              ).toFixed(2)}`}
            />
          ) : null}
          <Row spacing={8} alignment="center">
            <Field
              key={`inr-${formKey}`}
              label="Input $/1M"
              placeholder="Optional"
              defaultValue={inputRate}
              keyboardType="decimal-pad"
              onChangeText={setInputRate}
            />
            <Field
              key={`outr-${formKey}`}
              label="Output $/1M"
              placeholder="Optional"
              defaultValue={outputRate}
              keyboardType="decimal-pad"
              onChangeText={setOutputRate}
            />
          </Row>
        </Section>

        <Section>
          <ActionRow label={busy ? "Saving…" : "Save"} disabled={busy || testing} onPress={() => void onSave()} />
          <ActionRow
            label={testing ? "Testing…" : "Test saved setup"}
            disabled={busy || testing || !canTest}
            onPress={() => void onTest()}
          />
          {row.keyLast4 ? (
            <ActionRow label="Remove saved key" destructive disabled={busy || testing} onPress={confirmRemoveKey} />
          ) : null}
        </Section>
      </FormScreen>
    </>
  );
}
