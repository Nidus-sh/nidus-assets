import AsyncStorage from "@react-native-async-storage/async-storage";
import { api } from "@itam/convex/api";
import {
  applyScanToDraft,
  createOfflineCountDraft,
  isCountFullySynced,
  markCountLinesSynced,
  normalizeScanCode,
  type OfflineCountDraft,
  parseOfflineCountDraft,
  planCountSyncBatches,
  removeCountLine,
  setLineQuantity,
} from "@itam/shared";
import { Row } from "@expo/ui";
import { Stack, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, Field, FormScreen, NavRow, Note, PrimaryButton, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useMutation } from "~/lib/data";
import { whole } from "~/lib/format";
import { pickCode, startMultiScan } from "~/lib/scan-bus";
import { countDraftKey } from "~/lib/safety";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

/** Count stock by scanning. The count lives on this device until it syncs, so it survives no signal. */
export default function CountScreen() {
  const router = useRouter();
  const theme = useTheme();
  // The count belongs to one person on one backend, so switching company never syncs it into the wrong one.
  const { draftAccount } = useSession();
  const sync = useMutation(api.counts.sync);
  const [draft, setDraft] = useState<OfflineCountDraft | null>(null);
  const [typed, setTyped] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const latest = useRef<OfflineCountDraft | null>(null);

  useEffect(() => {
    latest.current = null;
    setDraft(null);
    if (!draftAccount) return;
    void AsyncStorage.getItem(countDraftKey(draftAccount)).then((raw) => {
      const loaded = parseOfflineCountDraft(raw);
      latest.current = loaded;
      setDraft(loaded);
    });
  }, [draftAccount]);

  const update = (next: OfflineCountDraft) => {
    latest.current = next;
    setDraft(next);
    if (draftAccount) void AsyncStorage.setItem(countDraftKey(draftAccount), JSON.stringify(next));
  };

  if (!draft) return null;
  const synced = new Set(draft.syncedLineKeys);
  const pending = draft.lines.filter((line) => !synced.has(line.clientLineKey));

  const add = (raw: string) => {
    const code = normalizeScanCode(raw);
    if (!code || !latest.current) return null;
    update(applyScanToDraft(latest.current, code));
    return code.startsWith("LOC:") ? `Location ${code.slice(4)}` : `Counted ${code}`;
  };

  async function runSync() {
    if (!latest.current) return;
    setSyncing(true);
    let applied = 0;
    let unresolved = 0;
    let working = latest.current;
    const batches = planCountSyncBatches(working);
    try {
      for (const [index, batch] of batches.entries()) {
        setMessage(`Syncing ${index + 1} of ${batches.length}…`);
        const result = await sync({
          clientSessionKey: working.clientSessionKey,
          locationCode: working.locationCode || undefined,
          lines: batch.lines,
        });
        applied += result.applied ?? 0;
        unresolved += result.unresolved ?? 0;
        working = markCountLinesSynced(working, batch.lines.map((line) => line.clientLineKey));
        update(working);
      }
      if (isCountFullySynced(working)) update(createOfflineCountDraft());
      setMessage(`Synced. ${whole(applied)} lines applied${unresolved > 0 ? `, ${whole(unresolved)} codes not recognized (flagged for review).` : "."}`);
      setFormKey((key) => key + 1);
    } catch (error) {
      setMessage(`${errorMessage(error)} ${working.syncedLineKeys.length} of ${working.lines.length} lines are synced. Tap Sync to send the rest.`);
    } finally {
      setSyncing(false);
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: "Count stock", headerLargeTitle: false }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          icon={toolbarIcons.trash()}
          accessibilityLabel="Discard"
          disabled={draft.lines.length === 0}
          onPress={() =>
            Alert.alert("Discard this count?", "Lines not synced yet are removed from this device.", [
              { text: "Cancel", style: "cancel" },
              {
                text: "Discard",
                style: "destructive",
                onPress: () => {
                  update(createOfflineCountDraft());
                  setMessage(null);
                  setFormKey((key) => key + 1);
                },
              },
            ])
          }
        />
      </Stack.Toolbar>
      <FormScreen key={formKey}>
        <Section>
          <Row spacing={8} alignment="center">
            <Field
              placeholder="Location code (optional)"
              defaultValue={draft.locationCode}
              autoCapitalize="characters"
              autoCorrect={false}
              editable={draft.syncedLineKeys.length === 0}
              onChangeText={(text) => latest.current && update({ ...latest.current, locationCode: text.trim().toUpperCase() })}
            />
            <ActionRow
              icon="scan"
              label=""
              onPress={() =>
                void pickCode(router, "Scan location").then((code) => {
                  if (!code || !latest.current) return;
                  update({ ...latest.current, locationCode: code.startsWith("LOC:") ? code.slice(4) : code });
                  setFormKey((key) => key + 1);
                })
              }
            />
          </Row>
          <Field
            placeholder="Add a code"
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="done"
            onChangeText={setTyped}
            onSubmitEditing={() => {
              if (!typed.trim()) return;
              setMessage(add(typed));
              setTyped("");
              setFormKey((key) => key + 1);
            }}
          />
          <SectionFooter>
            <Note>Scan each item. Scanning the same code again adds one. Asset tags count as 1; SKUs count stock on hand at the location.</Note>
          </SectionFooter>
        </Section>

        <Section>
          <PrimaryButton label="Scan" onPress={() => startMultiScan(router, add, "Count")} />
          <ActionRow icon="sync" label={syncing ? "Syncing…" : `Sync ${pending.length} line${pending.length === 1 ? "" : "s"}`} disabled={syncing || pending.length === 0} onPress={() => void runSync()} />
          {message ? (
            <SectionFooter>
              <Note>{message}</Note>
            </SectionFooter>
          ) : null}
        </Section>

        <Section title={`Lines (${draft.lines.length})`}>
          {draft.lines.length === 0 ? <NavRow title="Nothing counted yet" /> : null}
          {[...draft.lines].reverse().map((line) => {
            const locked = synced.has(line.clientLineKey);
            return (
              <NavRow
                key={line.clientLineKey}
                icon={locked ? "checkCircle" : "number"}
                iconColor={locked ? theme.success : theme.tint}
                title={line.scannedCode}
                value={whole(line.countedQuantity)}
                onPress={
                  locked
                    ? undefined
                    : () =>
                        Alert.alert(line.scannedCode, `Counted ${whole(line.countedQuantity)}`, [
                          { text: "Add one", onPress: () => latest.current && update(setLineQuantity(latest.current, line.clientLineKey, line.countedQuantity + 1)) },
                          {
                            text: "Remove one",
                            onPress: () => latest.current && update(setLineQuantity(latest.current, line.clientLineKey, Math.max(0, line.countedQuantity - 1))),
                          },
                          { text: "Delete line", style: "destructive", onPress: () => latest.current && update(removeCountLine(latest.current, line.clientLineKey)) },
                          { text: "Cancel", style: "cancel" },
                        ])
                }
              />
            );
          })}
        </Section>
      </FormScreen>
    </>
  );
}
