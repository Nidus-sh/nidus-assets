import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  CONTRACT_KIND_LABELS,
  PURCHASE_STATUS,
  RMA_KIND_LABELS,
  RMA_STATUS_LABELS,
  VENDOR_KIND_LABELS,
  type ContractKind,
  type RmaKind,
  type RmaStatus,
  type VendorKind,
} from "@itam/shared";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { Alert, Linking } from "react-native";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { formatDate, formatDay, formatMoney } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function VendorDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const vendorId = id as Id<"vendors">;
  const router = useRouter();
  const theme = useTheme();
  const detail = useLive(api.vendors.get, { vendorId });
  const setArchived = useMutation(api.vendors.setArchived);

  if (detail.status === "loading" && !detail.data) return <Loading />;
  if (detail.status === "error") return <Message icon="warning" title="Couldn't load vendor" message={detail.error} />;

  const { vendor, spendByCurrency, assets, purchaseOrders, invoices, contracts, licenses, repairs, rmas, canManage, canOpenRma, modules } =
    detail.data;

  function toggleArchive() {
    Alert.alert(
      vendor.isArchived ? "Restore vendor?" : "Archive vendor?",
      vendor.isArchived ? `${vendor.name} will return to active vendor pickers.` : `Existing linked records keep ${vendor.name}.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: vendor.isArchived ? "Restore" : "Archive",
          style: vendor.isArchived ? "default" : "destructive",
          onPress: () => {
            void setArchived({ vendorId, isArchived: !vendor.isArchived }).catch((caught) =>
              Alert.alert("Couldn't update vendor", errorMessage(caught)),
            );
          },
        },
      ],
    );
  }

  return (
    <>
      <Stack.Screen options={{ title: vendor.name }} />
      {canManage || canOpenRma ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon={toolbarIcons.more()} accessibilityLabel="Vendor actions">
            {canOpenRma && !vendor.isArchived ? (
              <Stack.Toolbar.MenuAction
                icon="shippingbox"
                onPress={() => router.push(routes.rmaForm({ vendorId: vendor.id, vendorName: vendor.name }))}
              >
                Start RMA
              </Stack.Toolbar.MenuAction>
            ) : null}
            {canManage ? (
              <Stack.Toolbar.MenuAction icon="pencil" onPress={() => router.push(routes.vendorForm(vendor.id))}>
                Edit vendor
              </Stack.Toolbar.MenuAction>
            ) : null}
            {canManage ? (
              <Stack.Toolbar.MenuAction
                icon="archivebox"
                destructive={!vendor.isArchived}
                onPress={toggleArchive}
              >
                {vendor.isArchived ? "Restore vendor" : "Archive vendor"}
              </Stack.Toolbar.MenuAction>
            ) : null}
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}

      <FormScreen>
        <Section title="Details">
          <InfoRow label="Type" value={VENDOR_KIND_LABELS[vendor.kind as VendorKind] ?? vendor.kind} />
          {vendor.isArchived ? <InfoRow label="Status" value="Archived" /> : null}
          {vendor.accountNumber ? <InfoRow label="Account #" value={vendor.accountNumber} /> : null}
          {vendor.paymentTerms ? <InfoRow label="Terms" value={vendor.paymentTerms} /> : null}
          {vendor.aliases.length > 0 ? <InfoRow label="Aliases" value={vendor.aliases.join(", ")} /> : null}
          {vendor.contactName ? <InfoRow label="Account rep" value={vendor.contactName} /> : null}
          {vendor.contactEmail ? <InfoRow label="Rep email" value={vendor.contactEmail} /> : null}
          {vendor.contactPhone ? <InfoRow label="Rep phone" value={vendor.contactPhone} /> : null}
          {vendor.supportEmail ? <InfoRow label="Support email" value={vendor.supportEmail} /> : null}
          {vendor.supportPhone ? <InfoRow label="Support phone" value={vendor.supportPhone} /> : null}
          {vendor.website ? (
            <ActionRow icon="link" label="Open website" onPress={() => void Linking.openURL(vendor.website!)} />
          ) : null}
          {vendor.supportUrl ? (
            <ActionRow icon="support" label="Open support portal" onPress={() => void Linking.openURL(vendor.supportUrl!)} />
          ) : null}
          {vendor.rmaPortalUrl ? (
            <ActionRow icon="truck" label="Open RMA portal" onPress={() => void Linking.openURL(vendor.rmaPortalUrl!)} />
          ) : null}
          {vendor.rmaInstructions ? <InfoRow label="RMA policy" value={vendor.rmaInstructions} /> : null}
          {vendor.notes ? <InfoRow label="Notes" value={vendor.notes} /> : null}
        </Section>

        {spendByCurrency.length > 0 ? (
          <Section title="Spend summary">
            {spendByCurrency.map((bucket) => (
              <InfoRow
                key={bucket.currency}
                label={bucket.currency}
                value={[
                  bucket.invoiceMinor > 0 ? `Inv ${formatMoney(bucket.invoiceMinor, bucket.currency)}` : null,
                  bucket.purchaseOrderMinor > 0 ? `PO ${formatMoney(bucket.purchaseOrderMinor, bucket.currency)}` : null,
                  bucket.annualContractMinor > 0 ? `Contracts ${formatMoney(bucket.annualContractMinor, bucket.currency)}/yr` : null,
                  bucket.annualLicenseMinor > 0 ? `Licenses ${formatMoney(bucket.annualLicenseMinor, bucket.currency)}/yr` : null,
                  bucket.repairAndRmaMinor > 0 ? `Repairs ${formatMoney(bucket.repairAndRmaMinor, bucket.currency)}` : null,
                  bucket.rmaCreditMinor > 0 ? `Credits ${formatMoney(bucket.rmaCreditMinor, bucket.currency)}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              />
            ))}
          </Section>
        ) : null}

        {modules.maintenance ? (
          <Section title={`Hardware RMAs (${rmas.length})`}>
            {rmas.map((rma) => (
              <NavRow
                key={rma.id}
                icon={rma.overdue ? "warning" : "truck"}
                iconColor={rma.overdue ? theme.danger : undefined}
                title={`${rma.assetTag} · ${rma.reason}`}
                subtitle={[
                  rma.rmaNumber,
                  RMA_KIND_LABELS[rma.kind as RmaKind],
                  rma.expectedReturnDay ? `Due ${formatDay(rma.expectedReturnDay)}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                value={rma.overdue ? "Overdue" : RMA_STATUS_LABELS[rma.status as RmaStatus]}
                onPress={() => router.push(routes.rma(rma.id))}
              />
            ))}
            {canOpenRma && !vendor.isArchived ? (
              <ActionRow
                icon="add"
                label="Start RMA"
                onPress={() => router.push(routes.rmaForm({ vendorId: vendor.id, vendorName: vendor.name }))}
              />
            ) : null}
          </Section>
        ) : null}

        {assets.length > 0 ? (
          <Section title={`Assets (${assets.length})`}>
            {assets.slice(0, 25).map((asset) => (
              <NavRow
                key={asset.id}
                icon="assets"
                title={asset.name}
                subtitle={[asset.assetTag, asset.warrantyExpiresAt ? `Warranty ${formatDate(asset.warrantyExpiresAt)}` : null].filter(Boolean).join(" · ")}
                onPress={() => router.push(routes.asset(asset.id))}
              />
            ))}
          </Section>
        ) : null}

        {modules.invoices && purchaseOrders.length > 0 ? (
          <Section title={`Purchase orders (${purchaseOrders.length})`}>
            {purchaseOrders.slice(0, 15).map((po) => (
              <NavRow
                key={po.id}
                icon="document"
                title={po.number}
                subtitle={`${PURCHASE_STATUS[po.status]} · ${formatDay(po.expectedDay)}`}
                value={formatMoney(po.totalMinor, po.currency)}
                onPress={() => router.push(routes.purchaseOrders(po.id))}
              />
            ))}
          </Section>
        ) : null}

        {modules.invoices && invoices.length > 0 ? (
          <Section title={`Invoices (${invoices.length})`}>
            {invoices.slice(0, 15).map((inv) => (
              <NavRow
                key={inv.id}
                icon="receipt"
                title={inv.invoiceNumber ?? inv.fileName}
                subtitle={inv.invoiceDate ? formatDate(inv.invoiceDate) : formatDate(inv.createdAt)}
                value={inv.amountMinor != null && inv.currency ? formatMoney(inv.amountMinor, inv.currency) : undefined}
                onPress={() => router.push(routes.invoice(inv.id))}
              />
            ))}
          </Section>
        ) : null}

        {modules.contracts && contracts.length > 0 ? (
          <Section title={`Contracts (${contracts.length})`}>
            {contracts.map((contract) => (
              <NavRow
                key={contract.id}
                icon="document"
                title={contract.name}
                subtitle={[CONTRACT_KIND_LABELS[contract.kind as ContractKind], contract.endDay ? `Ends ${formatDay(contract.endDay)}` : null]
                  .filter(Boolean)
                  .join(" · ")}
                value={
                  contract.currency && contract.annualCostMinor > 0
                    ? `${formatMoney(contract.annualCostMinor, contract.currency)}/yr`
                    : undefined
                }
                onPress={() => router.push(routes.contract(contract.id))}
              />
            ))}
          </Section>
        ) : null}

        {modules.licenses && licenses.length > 0 ? (
          <Section title={`Software licenses (${licenses.length})`}>
            {licenses.map((license) => (
              <NavRow
                key={license.id}
                icon="key"
                title={license.name}
                subtitle={
                  license.seats !== null ? `${license.seatsUsed} / ${license.seats} seats` : `${license.seatsUsed} seats`
                }
                value={
                  license.currency && license.annualCostMinor > 0
                    ? `${formatMoney(license.annualCostMinor, license.currency)}/yr`
                    : undefined
                }
                onPress={() => router.push(routes.license(license.id))}
              />
            ))}
          </Section>
        ) : null}

        {modules.maintenance && repairs.length > 0 ? (
          <Section title={`Repairs (${repairs.length})`}>
            {repairs.slice(0, 15).map((rec) => (
              <NavRow
                key={rec.id}
                icon="repair"
                title={`${rec.assetTag} · ${rec.title}`}
                subtitle={formatDate(rec.openedAt)}
                value={rec.status === "open" ? "Open" : rec.status === "done" ? "Done" : "Cancelled"}
                onPress={() => router.push(routes.asset(rec.assetId))}
              />
            ))}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
