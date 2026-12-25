import { readConvexError } from "@itam/shared";
import { api } from "@itam/convex/api";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { BlockSkeleton } from "~/components/loading";
import { SettingsActions, SettingsRow, SettingsSection } from "~/components/settings-section";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";

type SettingKey = "syncEnabled" | "includeGuests" | "hideUnlicensed" | "syncCostCenter" | "allowEditing";

const TOGGLES: Array<{ key: SettingKey; label: string; help: string }> = [
  { key: "syncEnabled", label: "Sync people from Entra", help: "Hourly import of everyone in your Microsoft directory. Off stops syncing; people already imported stay." },
  { key: "includeGuests", label: "Include guest accounts", help: "Off hides guests (#EXT# accounts) from People. They are kept, so turning this back on restores them." },
  { key: "hideUnlicensed", label: "Hide unlicensed people", help: "People with no Microsoft license (shared mailboxes, service accounts) are hidden from People. They still appear in search and with Show hidden." },
  { key: "syncCostCenter", label: "Sync cost center", help: "Reads employeeOrgData cost center and division. Off clears and hides them; on again runs a full resync." },
  { key: "allowEditing", label: "Allow editing in Nidus", help: "Managers and Admins can correct fields. Edits are kept through later syncs and can be reset to the directory value." },
];

function when(ms: number | null | undefined) {
  return ms ? new Date(ms).toLocaleString() : "—";
}

export function DirectorySyncCard() {
  const status = useQuery(api.directory.status, {});
  const syncNow = useMutation(api.directory.syncNow);
  const update = useMutation(api.directory.updateSettings);

  if (status === undefined) {
    return <BlockSkeleton label="Loading directory sync…" />;
  }
  const { settings, current, lastSuccess, counts, blocker } = status;
  const running = current?.status === "running";
  const failed = current?.status === "failed";

  const onSync = async () => {
    try {
      const result = await syncNow({});
      toast.success(result.status === "running" ? "A sync is already running." : "Directory sync started.");
    } catch (error) {
      toast.error(readConvexError(error, "Request failed."));
    }
  };
  const onToggle = async (key: SettingKey, value: boolean) => {
    try {
      await update({ [key]: value });
    } catch (error) {
      toast.error(readConvexError(error, "Request failed."));
    }
  };

  return (
    <SettingsSection
      data-testid="directory-sync-card"
      title={
        <span className="flex flex-wrap items-center gap-2">
          Directory people sync
          {!settings.syncEnabled ? (
            <ToneBadge tone="muted">Off</ToneBadge>
          ) : running ? (
            <ToneBadge tone="info">Syncing…</ToneBadge>
          ) : failed ? (
            <ToneBadge tone="bad">Needs attention</ToneBadge>
          ) : lastSuccess ? (
            <ToneBadge tone="good">Up to date</ToneBadge>
          ) : (
            <ToneBadge tone="muted">Not synced yet</ToneBadge>
          )}
        </span>
      }
      description="Imports everyone in your Entra directory into People every hour, using the sign-in app registration with the Microsoft Graph application permission User.Read.All. Sign-in does not depend on it."
      card
    >
        {blocker ? (
          <Alert>
            <AlertTitle>Sync can't run yet</AlertTitle>
            <AlertDescription>{blocker}</AlertDescription>
          </Alert>
        ) : null}
        {failed && current?.error ? (
          <Alert variant="destructive" data-testid="directory-sync-error">
            <AlertTitle>{current.errorKind === "permission" ? "Microsoft Graph permission missing" : "Last sync failed"}</AlertTitle>
            <AlertDescription>
              <p>{current.error}</p>
              {current.resumable ? <p>Retry resumes from page {current.pagesDone + 1}; nothing already imported is lost.</p> : null}
            </AlertDescription>
          </Alert>
        ) : null}
        {running && current?.errorKind === "throttled" && current.retryAt ? (
          <p className="text-sm text-muted-foreground">Microsoft asked us to slow down. Retrying at {when(current.retryAt)}.</p>
        ) : null}

        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          {[
            ["People", counts.total],
            ["Active", counts.active],
            ["Disabled", counts.disabled],
            ["Departed", counts.departed],
            ["Guests", counts.guests],
            ["Guests hidden", counts.excludedGuests],
            ["Unlicensed hidden", counts.unlicensedHidden],
            ["Departed with assets", counts.departedWithAssets],
            ["Last success", when(lastSuccess?.finishedAt)],
          ].map(([label, value]) => (
            <div key={label as string} className="rounded-lg bg-muted/60 px-3 py-2">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="font-medium">{value}</dd>
            </div>
          ))}
        </dl>
        {current ? (
          <p className="text-xs text-muted-foreground">
            Latest run: {current.mode} · {current.trigger} · {current.status} · {current.pagesDone} pages ·{" "}
            {current.upserted} people · started {when(current.startedAt)}
          </p>
        ) : null}

        <SettingsActions>
          <Button onClick={onSync} disabled={running || !settings.syncEnabled || Boolean(blocker)}>
            {running ? "Syncing…" : failed ? "Retry sync" : "Sync now"}
          </Button>
        </SettingsActions>

        <div className="-mx-5 -mb-5 flex flex-col divide-y border-t">
          {TOGGLES.map((toggle) => (
            <SettingsRow
              key={toggle.key}
              htmlFor={`directory-${toggle.key}`}
              title={toggle.label}
              description={toggle.help}
              control={
                <Switch
                  id={`directory-${toggle.key}`}
                  checked={settings[toggle.key]}
                  onCheckedChange={(value) => void onToggle(toggle.key, value)}
                />
              }
            />
          ))}
        </div>
    </SettingsSection>
  );
}
