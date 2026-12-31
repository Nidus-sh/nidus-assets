import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Row } from "@expo/ui";
import { useConvex } from "convex/react";
import { Stack } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { HeaderButton } from "~/components/header";
import { PromptModal } from "~/components/prompt-modal";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, EmptyState, Field, FormScreen, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDate } from "~/lib/format";
import { routes } from "~/lib/routes";
import { pickCode } from "~/lib/scan-bus";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { ScreenOptions, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

const STATE_LABELS: Record<string, string> = {
  available: "Available",
  reserved: "Reserved",
  checked_out: "Checked out",
  overdue: "Overdue",
};

export default function LoanersScreen() {
  const { has } = useSession();
  const theme = useTheme();
  const router = useListRouter();
  const convex = useConvex();
  const inColumn = Boolean(useListColumn());
  const { busy, run } = useRun();

  const enabled = has("loaners");
  const pool = useLive(api.loaners.pool, enabled ? {} : "skip");
  const mine = useLive(api.loaners.mine, enabled ? {} : "skip");
  const addToPool = useMutation(api.loaners.addToPool);
  const removeFromPool = useMutation(api.loaners.removeFromPool);
  const cancelLoan = useMutation(api.loaners.cancel);
  const checkOut = useMutation(api.loaners.checkOut);
  const checkIn = useMutation(api.loaners.checkIn);

  const [addingOpen, setAddingOpen] = useState(false);
  const [addTag, setAddTag] = useState("");
  const [addNotes, setAddNotes] = useState("");
  const [checkInAsset, setCheckInAsset] = useState<{ id: Id<"assets">; label: string } | null>(null);

  if (!enabled) {
    return (
      <>
        <ScreenOptions options={{ title: "Loaners" }} />
        <Message
          icon="hand"
          title="Loaners is off"
          message="An admin can turn Loaners on in Administration → Features."
        />
      </>
    );
  }

  const canManagePool = Boolean(pool.data?.canManagePool);
  const canRunDesk = Boolean(pool.data?.canRunDesk);

  async function addAssetByTag() {
    const code = addTag.trim();
    if (!code) return;
    await run(async () => {
      const found = await convex.query(api.scan.identify, { code });
      const hit = found.matches.find((m) => m.kind === "asset");
      if (!hit || hit.kind !== "asset") throw new Error(`No asset matches ${code}.`);
      await addToPool({ assetId: hit.assetId, notes: addNotes.trim() || undefined });
      setAddingOpen(false);
      setAddTag("");
      setAddNotes("");
    }, "Couldn't add loaner");
  }

  return (
    <>
      <ScreenOptions
        options={{ title: "Loaners" }}
        columnRight={
          canManagePool
            ? () => <HeaderButton icon="add" label="Add to pool" onPress={() => setAddingOpen((v) => !v)} />
            : undefined
        }
      />
      {!inColumn && canManagePool ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon={toolbarIcons.add()}
            accessibilityLabel="Add to pool"
            onPress={() => setAddingOpen((v) => !v)}
          />
        </Stack.Toolbar>
      ) : null}

      {pool.status === "loading" && !pool.data ? (
        <Loading />
      ) : pool.status === "error" ? (
        <Message icon="warning" title="Couldn't load loaners" message={pool.error} />
      ) : (
        <FormScreen>
          {canRunDesk ? (
            <Section>
              <NavRow
                icon="scan"
                title="Loaner desk"
                subtitle="Scan a tag to check out or check in equipment"
                onPress={() => router.push(routes.loanerDesk())}
              />
            </Section>
          ) : null}

          {addingOpen && canManagePool ? (
            <Section title="Add asset to loaner pool">
              <Row spacing={8} alignment="center">
                <Field
                  placeholder="Asset tag or serial"
                  defaultValue={addTag}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  onChangeText={setAddTag}
                />
                <ActionRow
                  icon="scan"
                  label="Scan"
                  onPress={() =>
                    void pickCode(router, "Scan loaner").then((code) => {
                      if (code) setAddTag(code);
                    })
                  }
                />
              </Row>
              <Field label="Pool notes" placeholder="Charger included, desk shelf…" defaultValue={addNotes} onChangeText={setAddNotes} />
              <ActionRow icon="add" label="Add to pool" disabled={busy || !addTag.trim()} onPress={() => void addAssetByTag()} />
              <ActionRow label="Cancel" onPress={() => setAddingOpen(false)} />
            </Section>
          ) : null}

          {(mine.data?.loans.length ?? 0) > 0 ? (
            <Section title="Your loans">
              {mine.data!.loans.map((loan) => (
                <NavRow
                  key={loan.id}
                  icon={loan.overdue ? "warning" : "hand"}
                  iconColor={loan.overdue ? theme.danger : undefined}
                  title={`${loan.assetTag} · ${loan.assetName}`}
                  subtitle={[
                    loan.status === "reserved"
                      ? `Reserved ${formatDate(loan.startAt)} – ${formatDate(loan.endAt)}`
                      : `Due ${formatDate(loan.endAt)}`,
                    loan.purpose,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  value={loan.overdue ? "Overdue" : loan.status === "reserved" ? "Reserved" : "Out"}
                  onPress={() =>
                    Alert.alert(`${loan.assetTag} · ${loan.assetName}`, loan.purpose ?? undefined, [
                      ...(loan.status === "reserved"
                        ? [
                            {
                              text: "Cancel reservation",
                              style: "destructive" as const,
                              onPress: () => void run(() => cancelLoan({ loanId: loan.id })),
                            },
                          ]
                        : []),
                      { text: "Open asset", onPress: () => router.push(routes.asset(loan.assetId)) },
                      { text: "Close", style: "cancel" as const },
                    ])
                  }
                />
              ))}
            </Section>
          ) : null}

          <Section title={`Loaner pool (${pool.data.loaners.length})`}>
            {pool.data.loaners.length === 0 ? (
              <EmptyState
                icon="hand"
                title="No loaners in pool"
                message={canManagePool ? "Tap + to add an available asset to the loaner pool." : "IT has not added devices to the loaner pool yet."}
              />
            ) : null}
            {pool.data.loaners.map((item) => {
              const cur = item.current;
              const next = item.upcoming[0];
              const subtitle = [
                cur
                  ? `${cur.borrowerName} · due ${formatDate(cur.endAt)}`
                  : next
                    ? `Next: ${next.borrowerName} (${formatDate(next.startAt)})`
                    : null,
                item.notes,
              ]
                .filter(Boolean)
                .join(" · ");
              const iconColor =
                item.state === "overdue"
                  ? theme.danger
                  : item.state === "checked_out"
                    ? theme.warning
                    : undefined;
              return (
                <NavRow
                  key={item.assetId}
                  icon={item.state === "overdue" ? "warning" : "assets"}
                  iconColor={iconColor}
                  title={`${item.assetTag} · ${item.name}`}
                  subtitle={subtitle || undefined}
                  value={STATE_LABELS[item.state]}
                  onPress={() =>
                    Alert.alert(`${item.assetTag} · ${item.name}`, subtitle || STATE_LABELS[item.state], [
                      {
                        text: "Reserve…",
                        onPress: () =>
                          router.push(
                            routes.loanerReserve({
                              assetId: item.assetId,
                              assetLabel: `${item.assetTag} · ${item.name}`,
                            }),
                          ),
                      },
                      ...(canRunDesk && !cur && next
                        ? [
                            {
                              text: `Check out to ${next.borrowerName}`,
                              onPress: () => void run(() => checkOut({ loanId: next.id })),
                            },
                          ]
                        : []),
                      ...(canRunDesk && !cur
                        ? [
                            {
                              text: "Walk-up check out…",
                              onPress: () => router.push(routes.loanerDesk(item.assetTag)),
                            },
                          ]
                        : []),
                      ...(canRunDesk && cur
                        ? [
                            {
                              text: "Check in…",
                              onPress: () =>
                                setCheckInAsset({ id: item.assetId, label: `${item.assetTag} · ${item.name}` }),
                            },
                          ]
                        : []),
                      ...(canRunDesk && next
                        ? [
                            {
                              text: `Cancel ${next.borrowerName}'s reservation`,
                              style: "destructive" as const,
                              onPress: () => void run(() => cancelLoan({ loanId: next.id })),
                            },
                          ]
                        : []),
                      ...(canManagePool && !cur
                        ? [
                            {
                              text: "Remove from pool",
                              style: "destructive" as const,
                              onPress: () => void run(() => removeFromPool({ assetId: item.assetId })),
                            },
                          ]
                        : []),
                      { text: "Open asset", onPress: () => router.push(routes.asset(item.assetId)) },
                      { text: "Cancel", style: "cancel" as const },
                    ])
                  }
                />
              );
            })}
          </Section>
        </FormScreen>
      )}

      <PromptModal
        visible={checkInAsset !== null}
        title="Check in loaner"
        message={checkInAsset?.label}
        placeholder="Optional return condition or notes"
        confirmLabel="Check in"
        onCancel={() => setCheckInAsset(null)}
        onConfirm={(notes) => {
          const target = checkInAsset;
          setCheckInAsset(null);
          if (!target) return;
          void run(() => checkIn({ assetId: target.id, notes: notes.trim() || undefined }));
        }}
      />
    </>
  );
}
