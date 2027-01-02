import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import {
  AI_MODEL_SUGGESTIONS,
  AI_PROVIDERS,
  AI_PROVIDER_LABELS,
  DEFAULT_AI_MODELS,
  readConvexError,
  type AiProvider,
} from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useAction, useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { Page } from "~/components/page-kit";
import { SettingsActions, SettingsRow, SettingsSection } from "~/components/settings-section";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";

export const Route = createFileRoute("/_app/admin/ai")({
  head: () => ({ meta: [{ title: "AI · Nidus" }] }),
  component: AiPage,
});

function AiPage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const settings = useQuery(api.ai.settings, allowed ? {} : "skip");

  if (access === undefined || (allowed && settings === undefined)) {
    return (
      <Page narrow>
        <PageSkeleton variant="settings" label="Loading AI settings…" />
      </Page>
    );
  }
  if (!allowed || !settings) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>AI settings require the Admin role.</AlertDescription>
      </Alert>
    );
  }

  return (
    <Page narrow>
      <SettingsForm key={`${settings.updatedAt ?? "new"}`} settings={settings} />
    </Page>
  );
}

type Settings = {
  invoiceReading: boolean;
  contractReading: boolean;
  saasSavings: boolean;
  assetPhotoReading: boolean;
  hardwareReplacements: boolean;
  csvImportAssist: boolean;
  ticketSummaries: boolean;
  monthlyExecutiveSummary: boolean;
  invoicePoMatching: boolean;
  projectPlanning: boolean;
  fleetHygiene: boolean;
  stockForecasting: boolean;
  aiGovernance: boolean;
  askNidus: boolean;
  askNidusActions: boolean;
  askRates: { input: number; output: number } | null;
  askUsage: { requests: number; metered: number; input: number; output: number } | null;
  provider: AiProvider;
  model: string | null;
  keyProvider: AiProvider | null;
  keyLast4: string | null;
  enabled: boolean;
  readBy: string | null;
  disabledReason: string | null;
};

function SettingsForm({ settings }: { settings: Settings }) {
  const save = useMutation(api.ai.save);
  const removeKey = useMutation(api.ai.removeKey);
  const test = useAction(api.aiTest.testConnection);
  const [invoiceReading, setInvoiceReading] = useState(settings.invoiceReading);
  const [contractReading, setContractReading] = useState(settings.contractReading);
  const [saasSavings, setSaasSavings] = useState(settings.saasSavings);
  const [assetPhotoReading, setAssetPhotoReading] = useState(settings.assetPhotoReading);
  const [hardwareReplacements, setHardwareReplacements] = useState(settings.hardwareReplacements);
  const [csvImportAssist, setCsvImportAssist] = useState(settings.csvImportAssist);
  const [ticketSummaries, setTicketSummaries] = useState(settings.ticketSummaries);
  const [monthlyExecutiveSummary, setMonthlyExecutiveSummary] = useState(settings.monthlyExecutiveSummary);
  const [invoicePoMatching, setInvoicePoMatching] = useState(settings.invoicePoMatching);
  const [projectPlanning, setProjectPlanning] = useState(settings.projectPlanning);
  const [fleetHygiene, setFleetHygiene] = useState(settings.fleetHygiene);
  const [stockForecasting, setStockForecasting] = useState(settings.stockForecasting);
  const [aiGovernance, setAiGovernance] = useState(settings.aiGovernance);
  const [askNidus, setAskNidus] = useState(settings.askNidus);
  const [askNidusActions, setAskNidusActions] = useState(settings.askNidusActions);
  const [inputPrice, setInputPrice] = useState(settings.askRates?.input.toString() ?? "");
  const [outputPrice, setOutputPrice] = useState(settings.askRates?.output.toString() ?? "");
  const { askUsage: usage, askRates: rates } = settings;
  const [provider, setProvider] = useState<AiProvider>(settings.provider);
  const [model, setModel] = useState(settings.model ?? "");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const savedKeyFits = settings.keyProvider === provider && settings.keyLast4;
  const canTest =
    settings.enabled &&
    (invoiceReading || contractReading || saasSavings || assetPhotoReading || hardwareReplacements || csvImportAssist || ticketSummaries || monthlyExecutiveSummary || invoicePoMatching || projectPlanning || fleetHygiene || stockForecasting || aiGovernance || askNidus || askNidusActions) &&
    provider === settings.provider &&
    !apiKey.trim() &&
    model.trim() === (settings.model ?? "");
  const providerOptions = AI_PROVIDERS.map((value) => ({ value, label: AI_PROVIDER_LABELS[value] }));
  const dirty =
    invoiceReading !== settings.invoiceReading ||
    contractReading !== settings.contractReading ||
    saasSavings !== settings.saasSavings ||
    assetPhotoReading !== settings.assetPhotoReading ||
    hardwareReplacements !== settings.hardwareReplacements ||
    csvImportAssist !== settings.csvImportAssist ||
    ticketSummaries !== settings.ticketSummaries ||
    monthlyExecutiveSummary !== settings.monthlyExecutiveSummary ||
    invoicePoMatching !== settings.invoicePoMatching ||
    projectPlanning !== settings.projectPlanning ||
    fleetHygiene !== settings.fleetHygiene ||
    stockForecasting !== settings.stockForecasting ||
    aiGovernance !== settings.aiGovernance ||
    askNidus !== settings.askNidus ||
    (askNidus ? askNidusActions : false) !== settings.askNidusActions ||
    provider !== settings.provider ||
    model.trim() !== (settings.model ?? "") ||
    apiKey.trim().length > 0 ||
    inputPrice !== (settings.askRates?.input.toString() ?? "") ||
    outputPrice !== (settings.askRates?.output.toString() ?? "");

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  return (
    <SettingsSection
      card
      title="AI features"
      description={
        <div className="space-y-3 text-sm text-muted-foreground">
          <p>Your provider bills your account for enabled features. Invoice reading sends the selected file and category names. Invoice-to-PO matching sends extracted invoice lines and open purchase order line summaries within your permissions (no employee names, emails, or serial numbers). Contract reading sends the uploaded contract PDF. Equipment photo reading sends the captured or uploaded photo and asset category names. Hardware replacement recommendations send anonymized asset age, warranty, repair, and ticket summaries (no employee names, emails, or serial numbers). CSV import mapping sends uploaded CSV headers, up to 10 sample rows, and allowed import column names (never the full file or existing inventory records). Support ticket summaries send anonymized asset hardware details and sanitized ticket subjects/excerpts within your location scope (never requester emails, raw ticket payloads, attachments, employee names, or serial numbers). Monthly executive summaries send aggregate monthly spending, inventory movement counts, fiscal-year cost-center budget totals, and upcoming risk counts (no employee names, emails, serial numbers, or file names). AI project planning sends your project brief, accessible location names, existing task titles, and permitted stock quantities and recorded category/asset reference prices within your role and location scope (no employee names, emails, or serial numbers). Fleet hygiene analysis sends anonymized ghost-asset counts, reconciliation metrics, and vendor name variants (no employee names, emails, or serial numbers). Stock demand forecasting sends SKU burn velocity, lead times, days of cover, and onboarding kit demand counts (no employee names, emails, or serial numbers). Shadow AI governance review sends discovered AI tool names, categories, OAuth risk levels, and compliance statuses (no employee names or emails). SaaS overlap and savings review sends anonymized license and Entra app summaries (no employee names or emails). GUS sends your chat messages, any photo you attach, and only the specific records fetched for your conversation (within your role and location scope); when GUS actions are enabled, proposed edits always require user approval before applying.</p>
          {settings.enabled && <p>Using <span className="font-mono">{settings.readBy}</span></p>}
          {usage && <div>
            <p>GUS · {usage.requests} requests with this model · {usage.metered} with token counts</p>
            <p>{usage.input.toLocaleString()} input tokens · {usage.output.toLocaleString()} output tokens</p>
            {rates && <p>Estimated cost at saved rates for measured tokens · USD {((usage.input * rates.input + usage.output * rates.output) / 1_000_000).toFixed(4)}</p>}
          </div>}
        </div>
      }
    >
      <form
        className="flex min-w-0 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          void save({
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
            askRates: inputPrice && outputPrice ? { input: Number(inputPrice), output: Number(outputPrice) } : null,
            provider,
            model: model.trim() || null,
            ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          })
            .then(() => {
              setApiKey("");
              toast.success("AI settings saved.");
            })
            .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the AI settings.")))
            .finally(() => setBusy(false));
        }}
      >
        <div className="-mx-5 -mt-5 flex flex-col divide-y border-b">
          <SettingsRow
            htmlFor="ai-ask"
            title="Let people chat with GUS"
            control={
              <Switch
                id="ai-ask"
                checked={askNidus}
                onCheckedChange={(checked) => {
                  setAskNidus(checked);
                  if (!checked) setAskNidusActions(false);
                }}
              />
            }
          />
          <SettingsRow
            htmlFor="ai-ask-actions"
            title="Let GUS propose edits and actions (requires approval)"
            control={
              <Switch
                id="ai-ask-actions"
                checked={askNidus && askNidusActions}
                onCheckedChange={(checked) => {
                  setAskNidusActions(checked);
                  if (checked && !askNidus) setAskNidus(true);
                }}
              />
            }
          />
          <SettingsRow
            htmlFor="ai-invoice-reading"
            title="Let people read invoices with AI"
            control={<Switch id="ai-invoice-reading" checked={invoiceReading} onCheckedChange={setInvoiceReading} />}
          />
          <SettingsRow
            htmlFor="ai-invoice-po-matching"
            title="Let people match invoice lines to purchase orders with AI"
            control={
              <Switch
                id="ai-invoice-po-matching"
                checked={invoicePoMatching}
                onCheckedChange={setInvoicePoMatching}
              />
            }
          />
          <SettingsRow
            htmlFor="ai-contract-reading"
            title="Let people read contracts with AI"
            control={<Switch id="ai-contract-reading" checked={contractReading} onCheckedChange={setContractReading} />}
          />
          <SettingsRow
            htmlFor="ai-saas-savings"
            title="Let managers analyze SaaS overlap and savings with AI"
            control={<Switch id="ai-saas-savings" checked={saasSavings} onCheckedChange={setSaasSavings} />}
          />
          <SettingsRow
            htmlFor="ai-asset-photo-reading"
            title="Let people read equipment and label photos with AI"
            control={
              <Switch
                id="ai-asset-photo-reading"
                checked={assetPhotoReading}
                onCheckedChange={setAssetPhotoReading}
              />
            }
          />
          <SettingsRow
            htmlFor="ai-hardware-replacements"
            title="Let managers prioritize hardware replacements with AI"
            control={
              <Switch
                id="ai-hardware-replacements"
                checked={hardwareReplacements}
                onCheckedChange={setHardwareReplacements}
              />
            }
          />
          <SettingsRow
            htmlFor="ai-csv-import-assist"
            title="Let people map and clean up CSV imports with AI"
            control={
              <Switch
                id="ai-csv-import-assist"
                checked={csvImportAssist}
                onCheckedChange={setCsvImportAssist}
              />
            }
          />
          <SettingsRow
            htmlFor="ai-ticket-summaries"
            title="Let people summarize support tickets and recurring hardware issues with AI"
            control={
              <Switch
                id="ai-ticket-summaries"
                checked={ticketSummaries}
                onCheckedChange={setTicketSummaries}
              />
            }
          />
          <SettingsRow
            htmlFor="ai-monthly-executive-summary"
            title="Let report owners draft executive summaries for monthly reports with AI"
            control={
              <Switch
                id="ai-monthly-executive-summary"
                checked={monthlyExecutiveSummary}
                onCheckedChange={setMonthlyExecutiveSummary}
              />
            }
          />
          <SettingsRow
            htmlFor="ai-project-planning"
            title="Let project owners draft IT project plans with AI"
            control={
              <Switch
                id="ai-project-planning"
                checked={projectPlanning}
                onCheckedChange={setProjectPlanning}
              />
            }
          />
          <SettingsRow
            htmlFor="ai-fleet-hygiene"
            title="Let managers prioritize fleet hygiene and ghost-asset findings with AI"
            control={
              <Switch
                id="ai-fleet-hygiene"
                checked={fleetHygiene}
                onCheckedChange={setFleetHygiene}
              />
            }
          />
          <SettingsRow
            htmlFor="ai-stock-forecasting"
            title="Let managers summarize stock demand forecasts and replenishment priorities with AI"
            control={
              <Switch
                id="ai-stock-forecasting"
                checked={stockForecasting}
                onCheckedChange={setStockForecasting}
              />
            }
          />
          <SettingsRow
            htmlFor="ai-governance-review"
            title="Let managers analyze Shadow AI & OAuth scope risks with AI"
            control={
              <Switch
                id="ai-governance-review"
                checked={aiGovernance}
                onCheckedChange={setAiGovernance}
              />
            }
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="ai-provider">Provider</FieldLabel>
              <OptionSelect
                id="ai-provider"
                value={provider}
                onValueChange={(value) => {
                  const next = value as AiProvider;
                  if (next === provider) return;
                  setApiKey("");
                  setInputPrice("");
                  setOutputPrice("");
                  setModel(next === settings.provider ? settings.model ?? "" : "");
                  setProvider(next);
                }}
                options={providerOptions}
              />
            </Field>
            <Field>
                <FieldLabel htmlFor="ai-model">Model</FieldLabel>
                <Input
                  id="ai-model"
                  value={model}
                  list="ai-model-suggestions"
                  placeholder={DEFAULT_AI_MODELS[provider]}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => { setModel(event.target.value); setInputPrice(""); setOutputPrice(""); }}
                />
                <datalist id="ai-model-suggestions">
                  {AI_MODEL_SUGGESTIONS[provider].map((id) => (
                    <option key={id} value={id} />
                  ))}
                </datalist>
                <FieldDescription>Blank uses {DEFAULT_AI_MODELS[provider]}. Choose a model with structured output. Invoice, contract, and equipment photo reading also need vision or PDF support.</FieldDescription>
            </Field>
          </div>
          <Field>
              <FieldLabel htmlFor="ai-key">{AI_PROVIDER_LABELS[provider]} API key</FieldLabel>
              <Input
                id="ai-key"
                type="password"
                value={apiKey}
                autoComplete="off"
                spellCheck={false}
                placeholder={savedKeyFits ? `Saved key ends in ${settings.keyLast4}` : `Enter your ${AI_PROVIDER_LABELS[provider]} API key`}
                onChange={(event) => setApiKey(event.target.value)}
              />
              <FieldDescription>
                Nidus shows only the last four characters.
                {savedKeyFits ? " Leave blank to keep the saved key." : null}
                {settings.keyProvider && settings.keyProvider !== provider
                  ? ` Saving will remove the saved ${AI_PROVIDER_LABELS[settings.keyProvider]} key.`
                  : null}
                {provider === "gemini" ? (
                  <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer" className="block w-fit underline">
                    Get a key in Google AI Studio
                  </a>
                ) : null}
              </FieldDescription>
          </Field>
          {askNidus && (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">Estimate GUS costs</summary>
              <p className="mt-2 text-muted-foreground">Optional USD prices per million tokens. Usage resets when you save a different provider or model.</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="ai-rate-in">Input price</FieldLabel>
                  <Input id="ai-rate-in" type="number" min="0" step="any" required={!!outputPrice} value={inputPrice} onChange={(event) => setInputPrice(event.target.value)} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="ai-rate-out">Output price</FieldLabel>
                  <Input id="ai-rate-out" type="number" min="0" step="any" required={!!inputPrice} value={outputPrice} onChange={(event) => setOutputPrice(event.target.value)} />
                </Field>
              </div>
            </details>
          )}
          <SettingsActions>
            <Button type="submit" disabled={busy}>
              {busy ? <Spinner /> : null}
              Save
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={testing || busy || !canTest}
              title={canTest ? undefined : "Enable a feature and save your settings first"}
              onClick={() => {
                setTesting(true);
                void test({})
                  .then((result) => (result.ok ? toast.success(result.message) : toast.error(result.message)))
                  .catch((error: unknown) => toast.error(readConvexError(error, "Could not test the connection.")))
                  .finally(() => setTesting(false));
              }}
            >
              {testing ? <Spinner /> : null}
              Test saved setup
            </Button>
            {settings.keyLast4 ? (
              <ConfirmDialog
                destructive
                title="Remove saved AI key?"
                description="This removes the saved API key and turns off GUS, invoice reading, invoice-to-PO matching, contract reading, SaaS overlap review, equipment photo reading, hardware replacement recommendations, CSV import mapping, support ticket summaries, monthly executive summaries, AI project planning, fleet hygiene analysis, stock demand forecasting, and AI governance review for this company. You can add a new key at any time."
                confirmLabel="Remove key"
                trigger={
                  <Button type="button" variant="ghost" className="text-destructive">
                    Remove saved key
                  </Button>
                }
                onConfirm={async () => {
                  try {
                    await removeKey({});
                    toast.success("Key removed. All AI features are off.");
                  } catch (error) {
                    toast.error(readConvexError(error, "Could not remove the key."));
                    return false;
                  }
                }}
              />
            ) : null}
          </SettingsActions>
        </form>
      </SettingsSection>
  );
}
