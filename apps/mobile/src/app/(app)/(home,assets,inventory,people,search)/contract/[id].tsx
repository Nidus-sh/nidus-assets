import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { CONTRACT_KIND_LABELS, LICENSE_BILLING_LABELS } from "@itam/shared";
import { Row } from "@expo/ui";
import { useConvex } from "convex/react";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Alert, Linking } from "react-native";
import { RecordFieldsSection } from "~/components/record-fields";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, Field, FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDay, formatMoney } from "~/lib/format";
import { routes } from "~/lib/routes";
import { pickCode } from "~/lib/scan-bus";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function ContractDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const contractId = id as Id<"contracts">;
  const router = useRouter();
  const convex = useConvex();
  const theme = useTheme();
  const { busy, run } = useRun();
  const data = useLive(api.contracts.get, { contractId });
  const aiStatus = useLive(api.contractImport.status, data.data?.canManage ? { contractId } : "skip");
  const setArchived = useMutation(api.contracts.setArchived);
  const addAssets = useMutation(api.contracts.addAssets);
  const removeAsset = useMutation(api.contracts.removeAsset);
  const [assetTagInput, setAssetTagInput] = useState("");
  const [tagKey, setTagKey] = useState(0);

  if (data.status === "loading" && !data.data) return <Loading />;
  if (data.status === "error") return <Message icon="warning" title="Couldn't load contract" message={data.error} />;
  if (!data.data) return <Message icon="document" title="Contract not found" />;

  const { contract, assets, canManage } = data.data;

  return (
    <>
      <Stack.Screen options={{ title: contract.name, headerLargeTitle: false }} />
      {canManage ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon={toolbarIcons.more()} accessibilityLabel="More">
            <Stack.Toolbar.MenuAction
              icon={toolbarIcons.edit()}
              onPress={() => router.push(routes.contractForm(contractId))}
            >
              Edit contract
            </Stack.Toolbar.MenuAction>
            {aiStatus.data?.enabled ? (
              <Stack.Toolbar.MenuAction
                onPress={() => router.push(routes.contractRead({ contractId }))}
              >
                Read PDF with AI
              </Stack.Toolbar.MenuAction>
            ) : null}
            <Stack.Toolbar.MenuAction
              onPress={() =>
                void run(() => setArchived({ contractId, archived: !contract.isArchived }))
              }
            >
              {contract.isArchived ? "Restore" : "Archive"}
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}

      <FormScreen>
        <Section title="Details">
          <InfoRow label="Type" value={CONTRACT_KIND_LABELS[contract.kind]} />
          {contract.vendor ? <InfoRow label="Vendor" value={contract.vendor} /> : null}
          {contract.reference ? <InfoRow label="Contract number" value={contract.reference} /> : null}
          {contract.coverage ? <InfoRow label="Coverage" value={contract.coverage} /> : null}
          <InfoRow label="Starts" value={contract.startDay ? formatDay(contract.startDay) : "—"} />
          <InfoRow label="Ends" value={contract.endDay ? formatDay(contract.endDay) : "—"} />
          <InfoRow
            label="Notice period"
            value={
              contract.noticeDays == null
                ? "—"
                : `${contract.noticeDays} days (decide by ${formatDay(contract.decisionDay)})`
            }
          />
          <InfoRow label="Renews automatically" value={contract.autoRenews ? "Yes" : "No"} />
          <InfoRow
            label="Cost"
            value={
              contract.costMinor != null && contract.currency
                ? `${formatMoney(contract.costMinor, contract.currency)}${contract.billing ? ` · ${LICENSE_BILLING_LABELS[contract.billing]}` : ""}`
                : "—"
            }
          />
          {contract.ownerName ? <InfoRow label="Owner" value={contract.ownerName} /> : null}
          {contract.notes ? <InfoRow label="Notes" value={contract.notes} /> : null}
          {contract.documentUrl ? (
            <NavRow
              icon="pdf"
              title={contract.documentFileName ?? "Open contract PDF"}
              onPress={() => void Linking.openURL(contract.documentUrl!)}
            />
          ) : null}
        </Section>

        {canManage && aiStatus.data?.enabled ? (
          <Section>
            <ActionRow
              icon="sparkles"
              label="Read PDF with AI"
              onPress={() => router.push(routes.contractRead({ contractId }))}
            />
          </Section>
        ) : null}

        <Section title={`Covered assets (${assets.length})`}>
          {assets.length === 0 ? <NavRow title="No covered assets" /> : null}
          {assets.map((asset) => (
            <NavRow
              key={asset.linkId}
              icon="assets"
              iconColor={asset.isArchived ? theme.secondaryText : undefined}
              title={asset.name}
              value={asset.assetTag}
              onPress={() =>
                canManage
                  ? Alert.alert(`${asset.assetTag} · ${asset.name}`, undefined, [
                      { text: "Open asset", onPress: () => router.push(routes.asset(asset.assetId)) },
                      {
                        text: "Remove from contract",
                        style: "destructive",
                        onPress: () => void run(() => removeAsset({ linkId: asset.linkId })),
                      },
                      { text: "Cancel", style: "cancel" },
                    ])
                  : router.push(routes.asset(asset.assetId))
              }
            />
          ))}
          {canManage && !contract.isArchived ? (
            <>
              <Row key={tagKey} spacing={8} alignment="center">
                <Field
                  placeholder="Add asset tag or serial"
                  defaultValue={assetTagInput}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  onChangeText={setAssetTagInput}
                />
                <ActionRow
                  icon="scan"
                  label="Scan"
                  onPress={() =>
                    void pickCode(router, "Scan asset").then((code) => {
                      if (!code) return;
                      setAssetTagInput(code);
                      setTagKey((k) => k + 1);
                    })
                  }
                />
              </Row>
              <ActionRow
                icon="add"
                label="Add covered asset"
                disabled={busy || !assetTagInput.trim()}
                onPress={() =>
                  void run(async () => {
                    const identified = await convex.query(api.scan.identify, { code: assetTagInput.trim() });
                    const hit = identified.matches.find((m) => m.kind === "asset");
                    if (!hit || hit.kind !== "asset") {
                      throw new Error(`No asset matches “${assetTagInput.trim()}”.`);
                    }
                    await addAssets({ contractId, assetIds: [hit.assetId] });
                    setAssetTagInput("");
                    setTagKey((k) => k + 1);
                  })
                }
              />
            </>
          ) : null}
        </Section>
        <RecordFieldsSection kind="contracts" id={contractId} />
      </FormScreen>
    </>
  );
}
