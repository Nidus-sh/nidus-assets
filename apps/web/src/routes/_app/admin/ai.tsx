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
import { useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { PageHeader } from "~/components/page-kit";
import { SwitchField } from "~/components/switch-field";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { SettingsSection } from "~/components/settings-section";

export const Route = createFileRoute("/_app/admin/ai")({
  head: () => ({ meta: [{ title: "AI · Nidus" }] }),
  component: AiPage,
});

function AiPage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const settings = useQuery(api.ai.settings, allowed ? {} : "skip");

  if (access === undefined || (allowed && settings === undefined)) {
    return <PageSkeleton variant="settings" label="Loading AI settings…" />;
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
    <div className="flex flex-col gap-6">
      <PageHeader
        title="AI"
        description="Use your Anthropic, OpenAI, or Google Gemini account to read invoices. Review each line before creating assets or stock."
      />
      <SettingsForm key={`${settings.updatedAt ?? "new"}`} settings={settings} />
    </div>
  );
}

type Settings = {
  invoiceReading: boolean;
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
  const [provider, setProvider] = useState<AiProvider>(settings.provider);
  const [model, setModel] = useState(settings.model ?? "");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const savedKeyFits = settings.keyProvider === provider && settings.keyLast4;
  const canTest =
    settings.enabled && invoiceReading && provider === settings.provider && !apiKey.trim() && model.trim() === (settings.model ?? "");
  const providerOptions = AI_PROVIDERS.map((value) => ({ value, label: AI_PROVIDER_LABELS[value] }));

  return (
    <>
      <SettingsSection
        title="Invoice reading"
        description={<><p className="text-sm text-muted-foreground"> Nidus does not include an AI service. Invoices are sent to the provider you choose, under your account and its terms, and usage is billed to that account. </p> <p className="text-sm"> {settings.enabled ? ( <> Reading with <span className="font-mono">{settings.readBy}</span>. </> ) : ( <span className="text-muted-foreground">{settings.disabledReason}</span> )} </p></>}
      >
        <form
          className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5"
          onSubmit={(event) => {
            event.preventDefault();
            setBusy(true);
            void save({
              invoiceReading,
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
          <SwitchField
            id="ai-invoice-reading"
            label="Let people read invoices with AI"
            checked={invoiceReading}
            onCheckedChange={setInvoiceReading}
          />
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
                  onChange={(event) => setModel(event.target.value)}
                />
                <datalist id="ai-model-suggestions">
                  {AI_MODEL_SUGGESTIONS[provider].map((id) => (
                    <option key={id} value={id} />
                  ))}
                </datalist>
                <FieldDescription>Blank uses {DEFAULT_AI_MODELS[provider]}. The model must read PDFs and images.</FieldDescription>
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
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              {busy ? <Spinner /> : null}
              Save
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={testing || busy || !canTest}
              title={canTest ? undefined : "Enable invoice reading and save your settings first"}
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
              <Button
                type="button"
                variant="ghost"
                className="text-destructive"
                onClick={() => {
                  void removeKey({})
                    .then(() => toast.success("Key removed. Invoice reading is off."))
                    .catch((error: unknown) => toast.error(readConvexError(error, "Could not remove the key.")));
                }}
              >
                Remove saved key
              </Button>
            ) : null}
          </div>
        </form>
      </SettingsSection>
    </>
  );
}
