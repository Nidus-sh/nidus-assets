import { api } from "@itam/convex/api";
import { readConvexError, type WarrantyProvider } from "@itam/shared";
import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { SettingsActions, SettingsSection } from "~/components/settings-section";
import { ToneBadge } from "~/components/status-badges";
import { SwitchField } from "~/components/switch-field";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";

type Settings = {
  provider: WarrantyProvider;
  label: string;
  enabled: boolean;
  fields: Record<string, string | null>;
  secretConfigured: boolean;
  secretLast4: string | null;
  updatedAt: number | null;
  problem: string | null;
};

const COPY: Record<
  WarrantyProvider,
  {
    title: string;
    intro: string;
    fields: Array<{ key: string; label: string; placeholder: string; hint?: string }>;
    secretLabel: string;
    secretHint: string;
  }
> = {
  dell: {
    title: "Dell warranty lookup",
    intro:
      "Dell TechDirect Warranty API v5. Create API credentials in Dell TechDirect (Services → Get support and replace parts → APIs) to fill warranty dates and coverage from service tags.",
    fields: [{ key: "clientId", label: "Client ID", placeholder: "" }],
    secretLabel: "Client secret",
    secretHint: "Write-only once saved.",
  },
  lenovo: {
    title: "Lenovo warranty lookup",
    intro:
      "Lenovo eSupport WebAPI v2.5. Request an eSupport ClientId from your Lenovo representative or partner manager to look up ThinkPad, ThinkCentre and server warranties by serial number.",
    fields: [],
    secretLabel: "ClientId",
    secretHint: "Sent in the ClientId header. Write-only once saved.",
  },
  hp: {
    title: "HP warranty lookup",
    intro:
      "HP Product Warranty API v2. Register an app in the HP Developer Portal for Warranty API access to look up standard warranties and HP Care Packs by serial number.",
    fields: [
      { key: "apiKey", label: "API key", placeholder: "" },
      {
        key: "countryCode",
        label: "Country code",
        placeholder: "US",
        hint: "Two-letter ISO country code used for HP warranty queries (default US).",
      },
    ],
    secretLabel: "API secret",
    secretHint: "Write-only once saved.",
  },
};

export function WarrantyProviderForm({ settings, embedded = false }: { settings: Settings; embedded?: boolean }) {
  const save = useMutation(api.warranty.saveSettings);
  const copy = COPY[settings.provider];
  const [enabled, setEnabled] = useState(settings.enabled);
  const [fields, setFields] = useState<Record<string, string>>(
    Object.fromEntries(copy.fields.map((field) => [field.key, settings.fields[field.key] ?? ""])),
  );
  const [secret, setSecret] = useState("");
  const [pending, setPending] = useState(false);
  const id = (key: string) => `warranty-${settings.provider}-${key}`;

  const body = (
    <div className="flex min-w-0 flex-col gap-4">
      {embedded ? <p className="text-sm text-muted-foreground">{copy.intro}</p> : null}
      {settings.problem ? (
        <Alert variant="destructive">
          <AlertTitle>Saved settings need attention</AlertTitle>
          <AlertDescription>{settings.problem}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <ToneBadge tone={settings.secretConfigured ? (settings.enabled ? "good" : "neutral") : "muted"}>
          {settings.secretConfigured ? (settings.enabled ? "Automatic lookup on" : "Saved, lookup off") : "Not set up"}
        </ToneBadge>
        {settings.secretConfigured && settings.secretLast4 ? (
          <span className="font-mono text-xs text-muted-foreground">Secret ending in {settings.secretLast4}</span>
        ) : null}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setPending(true);
          void save({
            provider: settings.provider,
            enabled,
            fields,
            ...(secret.trim() ? { secret } : {}),
          })
            .then(() => {
              setSecret("");
              toast.success(`${settings.label} warranty settings saved`);
            })
            .catch((caught: unknown) =>
              toast.error(readConvexError(caught, `${settings.label} warranty settings were rejected.`)),
            )
            .finally(() => setPending(false));
        }}
      >
        <FieldGroup>
          <SwitchField
            id={id("enabled")}
            label="Automatic warranty lookup enabled"
            checked={enabled}
            onCheckedChange={setEnabled}
          />
          {copy.fields.map((field) => (
            <Field key={field.key}>
              <FieldLabel htmlFor={id(field.key)}>{field.label}</FieldLabel>
              <Input
                id={id(field.key)}
                value={fields[field.key] ?? ""}
                placeholder={field.placeholder}
                className="font-mono"
                autoComplete="off"
                onChange={(event) => setFields((current) => ({ ...current, [field.key]: event.target.value }))}
              />
              {field.hint ? <FieldDescription>{field.hint}</FieldDescription> : null}
            </Field>
          ))}
          <Field>
            <FieldLabel htmlFor={id("secret")}>{copy.secretLabel}</FieldLabel>
            <Input
              id={id("secret")}
              type="password"
              autoComplete="new-password"
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              placeholder={
                settings.secretConfigured
                  ? `Saved (ends in ${settings.secretLast4 ?? "…"}). Leave blank to keep it.`
                  : `Paste the ${copy.secretLabel}`
              }
            />
            <FieldDescription>{copy.secretHint}</FieldDescription>
          </Field>
          <SettingsActions>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : `Save ${settings.label}`}
            </Button>
          </SettingsActions>
        </FieldGroup>
      </form>
    </div>
  );

  if (embedded) {
    return body;
  }

  return (
    <SettingsSection card title={copy.title} description={copy.intro}>
      {body}
    </SettingsSection>
  );
}
