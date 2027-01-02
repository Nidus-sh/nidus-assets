import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { AUDIT_CAMPAIGN_STATUS_LABELS } from "@itam/shared";
import { Switch } from "@expo/ui";
import { Stack } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { LocationPicker } from "~/components/pickers";
import {
  ActionRow,
  EmptyState,
  Field,
  FormScreen,
  Loading,
  Message,
  NavRow,
  Note,
  Section,
  SectionFooter,
} from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { ScreenOptions, useIsSelected, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function AuditsScreen() {
  const { can } = useSession();
  const theme = useTheme();
  const router = useListRouter();
  const isSelected = useIsSelected();
  const { run, busy } = useRun();
  const campaignsRes = useLive(api.auditCampaigns.list, can("assets.read") ? {} : "skip");
  const createCampaign = useMutation(api.auditCampaigns.create);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [dueDay, setDueDay] = useState(() => new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10));
  const [note, setNote] = useState("");
  const [locationId, setLocationId] = useState<string | null>(null);
  const [sendEmails, setSendEmails] = useState(true);

  if (!can("assets.read")) {
    return (
      <>
        <Stack.Screen options={{ title: "Self-Audits" }} />
        <Message icon="lock" title="Access denied" message="You need asset access to view self-audit campaigns." />
      </>
    );
  }

  function handleCreate() {
    if (name.trim().length < 2) {
      Alert.alert("Missing name", "Enter a campaign name (at least 2 characters).");
      return;
    }
    void run(async () => {
      const res = await createCampaign({
        name: name.trim(),
        dueDay: dueDay.trim() || new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(locationId ? { locationId: locationId as Id<"locations"> } : {}),
        sendEmails,
      });
      setName("");
      setNote("");
      setLocationId(null);
      setCreateOpen(false);
      router.push(routes.audit(res.campaignId));
    }, "Couldn't launch campaign");
  }

  const list = campaignsRes.data?.campaigns ?? [];

  return (
    <>
      <ScreenOptions options={{ title: "Self-Audits" }} />
      {campaignsRes.status === "loading" ? (
        <Loading />
      ) : campaignsRes.status === "error" ? (
        <Message icon="warning" title="Couldn't load campaigns" message={campaignsRes.error} />
      ) : (
        <FormScreen>
          {campaignsRes.data?.canManage ? (
            <Section>
              <ActionRow
                icon={createOpen ? "close" : "add"}
                label={createOpen ? "Close new campaign form" : "Launch self-audit campaign"}
                onPress={() => setCreateOpen((v) => !v)}
              />
            </Section>
          ) : null}

          {createOpen ? (
            <Section title="New self-audit campaign">
              <Field
                label="Campaign name"
                placeholder="e.g. Q2 Laptop Check-In"
                defaultValue={name}
                onChangeText={setName}
              />
              <Field
                label="Due date (YYYY-MM-DD)"
                placeholder="YYYY-MM-DD"
                defaultValue={dueDay}
                onChangeText={setDueDay}
              />
              <Field
                label="Instructions (optional)"
                placeholder="Message shown to employees"
                defaultValue={note}
                onChangeText={setNote}
              />
              <LocationPicker value={locationId} onChange={setLocationId} noneLabel="Scope: all assigned assets" />
              <Switch label="Email no-login links now" value={sendEmails} onValueChange={setSendEmails} />
              <ActionRow
                icon="verified"
                label={busy ? "Launching…" : "Launch campaign"}
                disabled={busy}
                onPress={handleCreate}
              />
              <SectionFooter>
                <Note>Employees can confirm from the emailed link or from My equipment in Nidus.</Note>
              </SectionFooter>
            </Section>
          ) : null}

          <Section title={`Campaigns (${list.length})`}>
            {list.length === 0 ? (
              <EmptyState
                icon="verified"
                title="No self-audit campaigns"
                message="Ask employees to confirm they still have their assigned equipment."
              />
            ) : (
              list.map((c) => (
                <NavRow
                  key={c.id}
                  icon="verified"
                  iconColor={c.progress.issues > 0 ? theme.warning : c.status === "open" ? theme.tint : theme.secondaryText}
                  title={c.name}
                  subtitle={[
                    AUDIT_CAMPAIGN_STATUS_LABELS[c.status],
                    `${c.progress.responded}/${c.progress.total} (${c.progress.completionPct}%)`,
                    c.progress.issues > 0 ? `${c.progress.issues} issue${c.progress.issues === 1 ? "" : "s"}` : null,
                    c.dueDay ? `due ${c.dueDay}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  onPress={() => router.push(routes.audit(c.id))}
                  selected={isSelected(routes.audit(c.id))}
                />
              ))
            )}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
