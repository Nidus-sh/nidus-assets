import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import {
  COMPANY_FEATURE_DETAILS,
  DISTANCE_UNIT_LABELS,
  readConvexError,
  type CompanyFeature,
  type DistanceUnit,
} from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import { MoneyFields, moneyDraft, readMoney } from "~/components/money-fields";
import { OptionSelect } from "~/components/option-select";
import { Page } from "~/components/page-kit";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { SettingsActions, SettingsRow, SettingsSection } from "~/components/settings-section";
import { Switch } from "~/components/ui/switch";

export const Route = createFileRoute("/_app/admin/features")({
  head: () => ({ meta: [{ title: "Features · Nidus" }] }),
  component: FeaturesPage,
});

function FeaturesPage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const settings = useQuery(api.companyModules.settings, allowed ? {} : "skip");

  if (access === undefined || (allowed && settings === undefined)) {
    return (
      <Page narrow>
        <PageSkeleton variant="settings" label="Loading features…" />
      </Page>
    );
  }
  if (!allowed || !settings) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>Features require the Admin role.</AlertDescription>
      </Alert>
    );
  }
  return (
    <FeaturesForm
      key={JSON.stringify(settings)}
      initial={{
        enabled: settings.modules.filter((row) => row.enabled).map((row) => row.key),
        distanceUnit: settings.distanceUnit,
        entriesNeedProject: settings.entriesNeedProject,
        laborRateMinor: settings.laborRateMinor,
        laborCurrency: settings.laborCurrency,
      }}
      modules={settings.modules}
    />
  );
}

type Initial = {
  enabled: CompanyFeature[];
  distanceUnit: DistanceUnit;
  entriesNeedProject: boolean;
  laborRateMinor: number | null;
  laborCurrency: string | null;
};

function FeaturesForm({
  initial,
  modules,
}: {
  initial: Initial;
  modules: Array<{ key: CompanyFeature; label: string; description: string; requires: CompanyFeature[]; requiresAny: CompanyFeature[]; group: "core" | "work"; planBlocked: boolean }>;
}) {
  const save = useMutation(api.companyModules.save);
  const [enabled, setEnabled] = useState<Set<CompanyFeature>>(new Set(initial.enabled));
  const [unit, setUnit] = useState<DistanceUnit>(initial.distanceUnit);
  const [needProject, setNeedProject] = useState(initial.entriesNeedProject);
  const [labor, setLabor] = useState(() => moneyDraft(initial.laborRateMinor, initial.laborCurrency));
  const [busy, setBusy] = useState(false);

  const initialLabor = moneyDraft(initial.laborRateMinor, initial.laborCurrency);
  const dirty =
    enabled.size !== initial.enabled.length ||
    initial.enabled.some((k) => !enabled.has(k)) ||
    unit !== initial.distanceUnit ||
    needProject !== initial.entriesNeedProject ||
    labor.amount !== initialLabor.amount ||
    labor.currency !== initialLabor.currency;

  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  const blockedBy = (key: CompanyFeature) => {
    const details = COMPANY_FEATURE_DETAILS[key];
    const missing = details.requires.filter((parent) => !enabled.has(parent));
    if (missing.length > 0) return `Needs ${missing.map((parent) => COMPANY_FEATURE_DETAILS[parent].label).join(" and ")}`;
    if (details.requiresAny && !details.requiresAny.some((parent) => enabled.has(parent))) {
      return `Needs ${details.requiresAny.map((parent) => COMPANY_FEATURE_DETAILS[parent].label).join(" or ")}`;
    }
    return null;
  };
  const anyEntries = enabled.has("mileage") || enabled.has("timeLog");

  return (
    <Page narrow>
      <form
        className="flex flex-col gap-6"
        onSubmit={(event) => {
        event.preventDefault();
        const money = readMoney(labor, "Hourly labor cost");
        if (!money.ok) {
          toast.error(money.error);
          return;
        }
        setBusy(true);
        void save({
          enabled: [...enabled],
          distanceUnit: unit,
          entriesNeedProject: needProject,
          laborRateMinor: money.value?.minor ?? null,
          laborCurrency: money.value?.currency ?? null,
        })
          .then(() => toast.success("Features saved."))
          .catch((error: unknown) => toast.error(readConvexError(error, "Could not save features.")))
          .finally(() => setBusy(false));
      }}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Turn on only what this company uses. Modules that are off stay hidden on web and mobile while keeping existing data safe.
        </p>
        <Button type="submit" disabled={busy || !dirty} className="shrink-0 self-start sm:self-auto">
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>

      {(
        [
          ["core", "Modules", "What Nidus already does. These start on; turning one off hides it and takes away its permissions. Assets, locations, categories and people are always on."],
          ["work", "Projects and field work", "New modules. These start off. Who can use each one still follows roles."],
        ] as const
      ).map(([group, title, blurb]) => (
        <SettingsSection key={group} title={title} description={blurb} flush>
          {modules
            .filter((module) => module.group === group)
            .map((module) => {
              const blocked = blockedBy(module.key);
              return (
                <SettingsRow
                  key={module.key}
                  htmlFor={`feature-${module.key}`}
                  title={module.label}
                  description={module.description}
                  control={
                    <Switch
                      id={`feature-${module.key}`}
                      checked={enabled.has(module.key)}
                      onCheckedChange={(checked) =>
                        setEnabled((current) => {
                          const next = new Set(current);
                          if (checked) next.add(module.key);
                          else next.delete(module.key);
                          return next;
                        })
                      }
                    />
                  }
                >
                  {module.planBlocked ? (
                    <p className="text-sm text-amber-600 dark:text-amber-400">
                      Your plan does not include this; it stays off until you upgrade. See{" "}
                      <Link to="/admin/billing" className="underline underline-offset-2">
                        Billing
                      </Link>
                      .
                    </p>
                  ) : enabled.has(module.key) && blocked ? (
                    <p className="text-sm text-amber-600 dark:text-amber-400">{blocked}; it stays off until then.</p>
                  ) : null}
                </SettingsRow>
              );
            })}
        </SettingsSection>
      ))}

      <SettingsSection
        title="Mileage and time"
        description={
          <>
            Mileage rates are set on the{" "}
            <Link to="/mileage" search={{ tab: "rates" }} className="text-primary hover:underline">
              Mileage
            </Link>{" "}
            page once Mileage tracking is on.
          </>
        }
        card
      >
        <div className="flex max-w-md flex-col gap-4">
          <Field>
            <FieldLabel htmlFor="distance-unit">Distance unit</FieldLabel>
            <OptionSelect
              id="distance-unit"
              value={unit}
              onValueChange={(value) => setUnit(value as DistanceUnit)}
              options={(["mi", "km"] as const).map((value) => ({ value, label: DISTANCE_UNIT_LABELS[value].plural }))}
            />
            <FieldDescription>New trips and totals use this unit. Saved trips keep the unit they were logged in.</FieldDescription>
          </Field>
          <SettingsRow
            className="px-0 py-1"
            htmlFor="entries-need-project"
            title="Trips and time must name a project"
            control={
              <Switch
                id="entries-need-project"
                checked={needProject}
                disabled={!anyEntries || !enabled.has("projects")}
                onCheckedChange={setNeedProject}
              />
            }
          />
          <MoneyFields id="labor-rate" label="Hourly labor cost (optional)" value={labor} onChange={setLabor} placeholder="60.00" />
          <p className="-mt-2 text-sm text-muted-foreground">
            Used for labor cost on time entries and project costs. Blank means labor shows hours only.
          </p>
        </div>
      </SettingsSection>

      <SettingsActions>
        <Button type="submit" disabled={busy || !dirty}>
          {busy ? "Saving…" : "Save features"}
        </Button>
      </SettingsActions>
      </form>
    </Page>
  );
}
