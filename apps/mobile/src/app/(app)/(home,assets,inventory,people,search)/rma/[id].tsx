import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  CONTRACT_KIND_LABELS,
  RMA_KIND_LABELS,
  RMA_STATUS_LABELS,
  isRmaOpen,
  nextRmaStage,
  rmaStageActionLabel,
  type ContractKind,
  type RmaKind,
  type RmaStatus,
} from "@itam/shared";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Alert, Linking } from "react-native";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, FormScreen, InfoRow, Loading, Message, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { formatDate, formatDay, formatMoney } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function RmaDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const rmaId = id as Id<"rmaClaims">;
  const router = useRouter();
  const theme = useTheme();
  const detail = useLive(api.rmas.get, { rmaId });
  const updateRma = useMutation(api.rmas.update);
  const [advancing, setAdvancing] = useState(false);

  if (detail.status === "loading" && !detail.data) return <Loading />;
  if (detail.status === "error") return <Message icon="warning" title="Couldn't load RMA" message={detail.error} />;

  const { rma, asset, vendor, contract, canManage } = detail.data;
  const open = isRmaOpen(rma.status as RmaStatus);
  const nextStage = open ? nextRmaStage(rma.status as RmaStatus) : null;
  const title = rma.rmaNumber ? `RMA ${rma.rmaNumber}` : rma.reason;

  function advance() {
    if (!nextStage || advancing) return;
    if (nextStage === "closed") {
      router.push(routes.rmaForm({ rmaId, mode: "close", outcome: "closed" }));
      return;
    }
    setAdvancing(true);
    void updateRma({ rmaId, status: nextStage })
      .catch((caught) => Alert.alert("Couldn't update RMA", errorMessage(caught)))
      .finally(() => setAdvancing(false));
  }

  return (
    <>
      <Stack.Screen options={{ title }} />
      {canManage && open ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon={toolbarIcons.more()} accessibilityLabel="RMA actions">
            {nextStage ? (
              <Stack.Toolbar.MenuAction icon="arrow.right.circle" onPress={advance}>
                {rmaStageActionLabel(nextStage)}
              </Stack.Toolbar.MenuAction>
            ) : null}
            <Stack.Toolbar.MenuAction icon="pencil" onPress={() => router.push(routes.rmaForm({ rmaId, mode: "edit" }))}>
              Edit details & tracking
            </Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction
              icon="checkmark.circle"
              onPress={() => router.push(routes.rmaForm({ rmaId, mode: "close", outcome: "closed" }))}
            >
              Close RMA
            </Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction
              icon="xmark.circle"
              destructive
              onPress={() => router.push(routes.rmaForm({ rmaId, mode: "close", outcome: "cancelled" }))}
            >
              Cancel RMA
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}

      <FormScreen>
        {rma.overdue ? (
          <Section>
            <SectionFooter>
              <Note tone="danger">{`Expected return (${formatDay(rma.expectedReturnDay!)}) has passed. Follow up with ${rma.vendorName}.`}</Note>
            </SectionFooter>
          </Section>
        ) : null}

        <Section title="Status">
          <InfoRow label="Stage" value={RMA_STATUS_LABELS[rma.status as RmaStatus]} />
          <InfoRow label="Type" value={RMA_KIND_LABELS[rma.kind as RmaKind]} />
          {rma.rmaNumber ? <InfoRow label="RMA #" value={rma.rmaNumber} /> : null}
          <InfoRow label="Warranty covered" value={rma.warrantyCovered ? "Yes" : "No"} />
          {rma.expectedReturnDay ? <InfoRow label="Expected return" value={formatDay(rma.expectedReturnDay)} /> : null}
          {canManage && open && nextStage ? (
            <ActionRow
              icon={nextStage === "closed" ? "checkCircle" : "move"}
              label={advancing ? "Updating…" : rmaStageActionLabel(nextStage)}
              onPress={advance}
            />
          ) : null}
        </Section>

        <Section title="Claim">
          <NavRow
            icon="assets"
            title={`${asset.assetTag} · ${asset.name}`}
            subtitle={asset.warrantyExpiresAt ? `Warranty ends ${formatDate(asset.warrantyExpiresAt)}` : undefined}
            onPress={() => router.push(routes.asset(asset.id))}
          />
          {vendor ? (
            <NavRow
              icon="company"
              title={vendor.name}
              subtitle={vendor.accountNumber ? `Account ${vendor.accountNumber}` : undefined}
              onPress={() => router.push(routes.vendor(vendor.id))}
            />
          ) : (
            <InfoRow label="Vendor" value={rma.vendorName} />
          )}
          {contract ? (
            <NavRow
              icon="document"
              title={contract.name}
              subtitle={CONTRACT_KIND_LABELS[contract.kind as ContractKind]}
              onPress={() => router.push(routes.contract(contract.id))}
            />
          ) : null}
          <InfoRow label="Reason" value={rma.reason} />
          {rma.issueNotes ? <InfoRow label="Notes" value={rma.issueNotes} /> : null}
        </Section>

        <Section title="Shipments & serials">
          <InfoRow label="Original serial" value={rma.originalSerial ?? asset.currentSerial ?? "—"} />
          {rma.replacementSerial ? (
            <InfoRow
              label="Replacement serial"
              value={`${rma.replacementSerial}${rma.replacementSerialApplied ? " (applied)" : ""}`}
            />
          ) : null}
          {rma.outboundCarrier || rma.outboundTracking ? (
            <InfoRow label="Outbound" value={[rma.outboundCarrier, rma.outboundTracking].filter(Boolean).join(" · ")} />
          ) : null}
          {rma.shippedDay ? <InfoRow label="Shipped" value={formatDay(rma.shippedDay)} /> : null}
          {rma.returnCarrier || rma.returnTracking ? (
            <InfoRow label="Return" value={[rma.returnCarrier, rma.returnTracking].filter(Boolean).join(" · ")} />
          ) : null}
          {rma.receivedBackDay ? <InfoRow label="Received back" value={formatDay(rma.receivedBackDay)} /> : null}
          {rma.costMinor != null && rma.currency ? <InfoRow label="Cost" value={formatMoney(rma.costMinor, rma.currency)} /> : null}
          {rma.creditMinor != null && rma.currency ? <InfoRow label="Credit / refund" value={formatMoney(rma.creditMinor, rma.currency)} /> : null}
        </Section>

        {vendor && (vendor.rmaPortalUrl || vendor.rmaInstructions) ? (
          <Section title={`${vendor.name} RMA policy`}>
            {vendor.rmaPortalUrl ? (
              <ActionRow
                icon="truck"
                label="Open RMA portal"
                onPress={() => void Linking.openURL(vendor.rmaPortalUrl!)}
              />
            ) : null}
            {vendor.rmaInstructions ? <InfoRow label="Instructions" value={vendor.rmaInstructions} /> : null}
          </Section>
        ) : null}

        <Section title="Timeline">
          <InfoRow label="Opened" value={`${formatDate(rma.openedAt)}${rma.openedByName ? ` · ${rma.openedByName}` : ""}`} />
          {rma.approvedAt ? <InfoRow label="Approved" value={formatDate(rma.approvedAt)} /> : null}
          {rma.shippedAt ? <InfoRow label="Shipped" value={formatDate(rma.shippedAt)} /> : null}
          {rma.vendorReceivedAt ? <InfoRow label="At vendor" value={formatDate(rma.vendorReceivedAt)} /> : null}
          {rma.returnShippedAt ? <InfoRow label="Return shipped" value={formatDate(rma.returnShippedAt)} /> : null}
          {rma.closedAt ? (
            <InfoRow label="Closed" value={`${formatDate(rma.closedAt)}${rma.closedByName ? ` · ${rma.closedByName}` : ""}`} />
          ) : null}
          {rma.resolution ? <InfoRow label="Resolution" value={rma.resolution} /> : null}
          {!open ? null : (
            <ActionRow
              icon="edit"
              label="Edit tracking & details"
              onPress={() => router.push(routes.rmaForm({ rmaId, mode: "edit" }))}
            />
          )}
          {open && canManage ? (
            <ActionRow
              icon="checkCircle"
              label="Close or cancel RMA"
              onPress={() => router.push(routes.rmaForm({ rmaId, mode: "close", outcome: "closed" }))}
            />
          ) : null}
        </Section>
        {theme ? null : null}
      </FormScreen>
    </>
  );
}
