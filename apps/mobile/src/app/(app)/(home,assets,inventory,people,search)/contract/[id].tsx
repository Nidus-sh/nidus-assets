import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { CONTRACT_KIND_LABELS, LICENSE_BILLING_LABELS } from "@itam/shared";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { Linking } from "react-native";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDay, formatMoney } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function ContractDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const contractId = id as Id<"contracts">;
  const router = useRouter();
  const theme = useTheme();
  const { run } = useRun();
  const data = useLive(api.contracts.get, { contractId });
  const aiStatus = useLive(api.contractImport.status, data.data?.canManage ? { contractId } : "skip");
  const setArchived = useMutation(api.contracts.setArchived);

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
              onPress={() => router.push(routes.asset(asset.assetId))}
            />
          ))}
        </Section>
      </FormScreen>
    </>
  );
}
