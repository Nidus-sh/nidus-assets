import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  ASSET_OWNERSHIP_LABELS,
  COMPLIANCE_STATE_LABELS,
  CONTRACT_KIND_LABELS,
  DEPRECIATION_METHOD_LABELS,
  DISPOSAL_METHOD_LABELS,
  ENCRYPTION_STATE_LABELS,
  MAINTENANCE_KIND_LABELS,
  OS_EOL_STATUS_LABELS,
  RMA_KIND_LABELS,
  RMA_STATUS_LABELS,
  TICKET_CLASSIFICATION_LABELS,
  TICKET_CLASSIFICATIONS,
  WARRANTY_SOURCE_LABELS,
  WIPE_METHOD_LABELS,
  type ContractKind,
  type DisposalMethod,
  type MaintenanceKind,
  type RmaKind,
  type RmaStatus,
  type WipeMethod,
} from "@itam/shared";
import { Button, Column, RNHostView, Row, Text } from "@expo/ui";
import * as Clipboard from "expo-clipboard";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { ActionSheetIOS, Alert, Linking, Platform, Pressable, ScrollView, Share } from "react-native";
import { DateRow } from "~/components/date-row";
import { statusColorFor } from "~/components/receipt-status";
import { RecordFieldsSection } from "~/components/record-fields";
import { RecordProjects } from "~/components/record-projects";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, FormScreen, InfoRow, Loading, Message, NavRow, Note, Pill, PrimaryButton, Section, SectionFooter } from "~/components/ui";
import { useAction, useLive, useMutation, useRun } from "~/lib/data";
import { preparePhoto, uploadToSignedUrl } from "~/lib/files";
import { dayString, formatDate, formatDateTime, formatDay, formatMoney, formatUtcDate, parseDay, readableAction, utcMidnight, whole } from "~/lib/format";
import { useRecents } from "~/lib/recents";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { statusColor, useTheme } from "~/lib/theme";
import { formatTicketNumber, openInProviderLabel, ticketingProviderLabel } from "~/lib/ticketing";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function AssetDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const assetId = id as Id<"assets">;
  const router = useRouter();
  const session = useSession();
  const { can, has } = session;
  const theme = useTheme();
  const recents = useRecents();
  const { busy, run } = useRun();

  const asset = useLive(api.assets.get, { assetId });
  const data = asset.data;
  const unassigned = data ? data.assigneeName == null && !data.scheduledCheckout && !data.isArchived : false;
  const custody = useLive(api.custody.assignmentsForAsset, { assetId });
  const attachments = useLive(api.attachments.listForOwner, { ownerTable: "assets", assetId });
  const tickets = useLive(api.support.forAsset, can("support.read") ? { assetId } : "skip");
  const invoices = useLive(api.invoices.listForAsset, has("invoices") ? { assetId } : "skip");
  const suggestion = useLive(api.custody.intuneSuggestion, unassigned && can("assets.assign") ? { assetId } : "skip");
  const intune = useLive(api.discovery.intuneDeviceLink, { assetId });
  const datto = useLive(api.discovery.dattoDeviceLink, { assetId });
  const remote = useLive(api.discovery.dattoWebRemoteLink, { assetId });
  const warrantyCapability = useLive(api.warranty.assetCapability, { assetId });
  const leases = useLive(api.leaseReturns.forAsset, { assetId });
  const maintenance = useLive(api.maintenance.forAsset, has("maintenance") ? { assetId } : "skip");
  const rmas = useLive(api.rmas.forAsset, has("maintenance") ? { assetId } : "skip");
  const relations = useLive(api.assetRelations.forAsset, { assetId });
  const installedComponents = useLive(api.assetComponents.forAsset, { assetId });
  const pmSchedules = useLive(api.preventiveMaintenance.forAsset, has("maintenance") ? { assetId } : "skip");
  const tco = useLive(api.fiscal.assetTco, { assetId });
  const posture = useLive(api.endpointPosture.forAsset, { assetId });
  const unlinkRelation = useMutation(api.assetRelations.unlink);
  const removeInstalledComponent = useMutation(api.assetComponents.remove);
  const completePmSchedule = useMutation(api.preventiveMaintenance.completeNow);
  const categoryDetail = useLive(api.categories.get, data?.categoryId ? { categoryId: data.categoryId } : "skip");
  const coveredContracts = useLive(api.contracts.forAsset, has("contracts") ? { assetId } : "skip");
  const deviceLicenses = useLive(api.licenses.forHolder, has("licenses") ? { assetId } : "skip");
  const myAssignments = useLive(
    api.custody.myAssignments,
    can("acknowledgments.respond") ? {} : "skip",
  );

  const assign = useMutation(api.custody.assign);
  const completeScheduledNow = useMutation(api.scheduledCheckouts.completeNow);
  const rescheduleCheckout = useMutation(api.scheduledCheckouts.reschedule);
  const cancelScheduled = useMutation(api.scheduledCheckouts.cancel);
  const [rescheduling, setRescheduling] = useState(false);
  const checkWarranty = useAction(api.warranty.checkAsset);
  const archive = useMutation(api.assets.archive);
  const restore = useMutation(api.assets.restore);
  const purge = useMutation(api.assets.purge);
  const setPreview = useMutation(api.attachments.setPreview);
  const removePhoto = useMutation(api.attachments.remove);
  const uploadUrl = useMutation(api.attachments.generateUploadUrl);
  const record = useMutation(api.attachments.record);
  const classify = useMutation(api.support.classify);
  const unlinkTicket = useMutation(api.support.unlinkAsset);
  const undoReturn = useMutation(api.leaseReturns.undoReturn);
  const undoDisposal = useMutation(api.maintenance.undoDisposal);

  useEffect(() => {
    if (data) recents.remember({ kind: "asset", id: data.id, title: data.name, subtitle: data.assetTag });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.id, data?.name]);

  if (asset.status === "loading") return <Loading />;
  if (asset.status === "error") return <Message icon="warning" title="Couldn't load" message={asset.error} />;
  const a = asset.data;

  const photos = (attachments.data?.attachments ?? []).filter((item) => item.kind === "photo");
  const links = [
    intune.data?.state === "ready" ? { key: "intune", label: "Open in Intune", url: intune.data.url! } : null,
    datto.data?.state === "ready" ? { key: "datto", label: "Open in Datto RMM", url: datto.data.url! } : null,
    remote.data?.state === "ready" ? { key: "remote", label: "Datto web remote", url: remote.data.url! } : null,
  ].filter((link): link is { key: string; label: string; url: string } => !!link);
  const ownership = a.ownership ?? "owned";
  const holderHref =
    a.assigneeKind === "location" && a.assigneeLocationId
      ? routes.location(a.assigneeLocationId)
      : a.assigneeKind === "directory" && a.assigneePersonId
        ? routes.directoryPerson(a.assigneePersonId)
        : a.assigneeId
          ? routes.person(a.assigneeId)
          : null;
  const suggested = suggestion.data?.suggestion;

  async function addPhotos(source: "camera" | "library") {
    const permission =
      source === "camera" ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert("Allow access", source === "camera" ? "Turn on Camera for Nidus in Settings." : "Turn on Photos for Nidus in Settings.");
      return;
    }
    const picked =
      source === "camera"
        ? await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.9 })
        : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, quality: 0.9 });
    if (picked.canceled) return;
    await run(async () => {
      for (const image of picked.assets) {
        const uri = await preparePhoto(image.uri, image.width, image.height);
        const { uploadUrl: url } = await uploadUrl({});
        const storageId = await uploadToSignedUrl(url, uri, "image/jpeg");
        await record({
          ownerTable: "assets",
          assetId,
          storageId,
          kind: "photo",
          fileName: `photo-${Date.now()}.jpg`,
          contentType: "image/jpeg",
        });
      }
    }, "Photo not added");
  }

  function choosePhotoSource() {
    const options = ["Take photo", "Choose from library", "Cancel"];
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions({ options, cancelButtonIndex: 2 }, (index) => {
        if (index === 0) void addPhotos("camera");
        if (index === 1) void addPhotos("library");
      });
    } else {
      Alert.alert("Add photo", undefined, [
        { text: options[0], onPress: () => void addPhotos("camera") },
        { text: options[1], onPress: () => void addPhotos("library") },
        { text: "Cancel", style: "cancel" },
      ]);
    }
  }

  function confirmUndoReturn() {
    Alert.alert("Undo the return?", "The asset goes back to the status it had before it was returned to the lessor.", [
      { text: "Cancel", style: "cancel" },
      { text: "Undo return", style: "destructive", onPress: () => void run(() => undoReturn({ assetId }), "Couldn't undo the return") },
    ]);
  }

  function confirmUndoDisposal(disposalId: Id<"assetDisposals">, isSale: boolean) {
    Alert.alert(
      isSale ? "Undo this sale?" : "Undo this disposal?",
      "The asset goes back to its previous status. Any pending sale receipt will be revoked.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: isSale ? "Undo sale" : "Undo disposal",
          style: "destructive",
          onPress: () => void run(() => undoDisposal({ disposalId }), isSale ? "Couldn't undo the sale" : "Couldn't undo the disposal"),
        },
      ],
    );
  }

  function photoMenu(photo: { id: Id<"attachments">; isPreview?: boolean }) {
    if (!can("assets.write")) return;
    const buttons = [
      ...(!photo.isPreview
        ? [{ text: "Use as preview", onPress: () => void run(() => setPreview({ assetId, attachmentId: photo.id })) }]
        : []),
      {
        text: "Remove photo",
        style: "destructive" as const,
        onPress: () =>
          Alert.alert("Remove this photo?", "The photo is deleted from this asset and cannot be recovered.", [
            { text: "Cancel", style: "cancel" },
            { text: "Remove photo", style: "destructive", onPress: () => void run(() => removePhoto({ assetId, attachmentId: photo.id })) },
          ]),
      },
      { text: "Cancel", style: "cancel" as const },
    ];
    Alert.alert("Photo", undefined, buttons);
  }

  const confirmArchive = () =>
    Alert.alert(`Archive ${a.name}?`, "Archived assets leave lists and counts. You can restore it later.", [
      { text: "Cancel", style: "cancel" },
      { text: "Archive", style: "destructive", onPress: () => void run(() => archive({ assetId })) },
    ]);
  const confirmPurge = () =>
    Alert.alert(
      `Delete ${a.name} permanently?`,
      "This removes the asset, its history and photos. It cannot be undone. A discovered device shows up in Discovery again.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete permanently",
          style: "destructive",
          onPress: () =>
            void run(async () => {
              await purge({ assetId });
              router.back();
            }),
        },
      ],
    );

  const custodyLine = (row: NonNullable<typeof custody.data>["assignments"][number]) => {
    const parts = [
      row.returnedAt ? `${formatDate(row.assignedAt)} – ${formatDate(row.returnedAt)}` : `Since ${formatDate(row.assignedAt)}`,
    ];
    if (row.handoffComplete) parts.push(`signed${row.signerName ? ` by ${row.signerName}` : ""}`);
    else if (row.acknowledgmentStatus === "pending") parts.push("waiting for signature");
    else if (row.acknowledgmentStatus === "declined") parts.push("declined");
    return parts.join(" · ");
  };

  return (
    <>
      <Stack.Screen options={{ title: a.assetTag, headerLargeTitle: false }} />
      <Stack.Toolbar placement="right">
        {can("assets.write") && !a.isArchived ? (
          <Stack.Toolbar.Button onPress={() => router.push({ pathname: "/asset-form", params: { id: assetId } })}>
            Edit
          </Stack.Toolbar.Button>
        ) : null}
        <Stack.Toolbar.Menu icon={toolbarIcons.more()} accessibilityLabel="More">
          <Stack.Toolbar.MenuAction
            icon={toolbarIcons.qr()}
            onPress={() => router.push({ pathname: "/label", params: { code: a.assetTag, title: a.name, subtitle: a.serials.find((s) => s.isPrimary)?.serialRaw ? `S/N ${a.serials.find((s) => s.isPrimary)?.serialRaw}` : "" } })}
          >
            Label
          </Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction icon={toolbarIcons.share()} onPress={() => void Share.share({ message: a.assetTag, title: a.name })}>
            Share tag
          </Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction icon={toolbarIcons.copy()} onPress={() => void Clipboard.setStringAsync(a.assetTag)}>
            Copy tag
          </Stack.Toolbar.MenuAction>
          {can("assets.write") && !a.isArchived ? (
            <Stack.Toolbar.MenuAction
              icon={toolbarIcons.inventory()}
              onPress={() => router.push({ pathname: "/link-inventory/[id]", params: { id: assetId } })}
            >
              {a.stockItem ? "Change inventory link" : "Connect to inventory"}
            </Stack.Toolbar.MenuAction>
          ) : null}
          {has("projects") && can("projects.write") && !a.isArchived ? (
            <Stack.Toolbar.MenuAction
              icon={toolbarIcons.folder()}
              onPress={() => router.push({ pathname: "/link-project", params: { kind: "asset", targetId: assetId, title: a.name } })}
            >
              Add to project
            </Stack.Toolbar.MenuAction>
          ) : null}
          {can("assets.archive") && a.isArchived ? (
            <Stack.Toolbar.MenuAction icon={toolbarIcons.restore()} onPress={() => void run(() => restore({ assetId }))}>
              Restore
            </Stack.Toolbar.MenuAction>
          ) : null}
          {can("assets.archive") && a.isArchived && a.hardDeleteEnabled ? (
            <Stack.Toolbar.MenuAction icon={toolbarIcons.trash()} destructive onPress={confirmPurge}>
              Delete permanently
            </Stack.Toolbar.MenuAction>
          ) : null}
          {can("assets.archive") && !a.isArchived ? (
            <Stack.Toolbar.MenuAction icon={toolbarIcons.archive()} destructive onPress={confirmArchive}>
              Archive
            </Stack.Toolbar.MenuAction>
          ) : null}
        </Stack.Toolbar.Menu>
      </Stack.Toolbar>

      <FormScreen>
        <Section>
          {photos.length > 0 ? (
            // Width from the form row, height from the photos, so the strip scrolls inside the row.
            <RNHostView matchContents={{ vertical: true }}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                {photos.map((photo, index) => (
                  <Pressable
                    key={photo.id}
                    onPress={() => router.push({ pathname: "/photo-viewer", params: { assetId, index: String(index) } })}
                    onLongPress={() => photoMenu(photo)}
                    delayLongPress={300}
                  >
                    <Image
                      source={photo.url ? { uri: photo.url } : undefined}
                      style={{ width: photos.length === 1 ? 300 : 200, height: 170, borderRadius: 14, backgroundColor: theme.fill }}
                      contentFit="cover"
                      accessibilityLabel={photo.isPreview ? "Preview photo. Tap to view, touch and hold for options." : "Photo. Tap to view, touch and hold for options."}
                    />
                  </Pressable>
                ))}
              </ScrollView>
            </RNHostView>
          ) : null}
          <Column spacing={6}>
            <Text textStyle={{ fontSize: 22, fontWeight: "bold", color: theme.text }}>{a.name}</Text>
            <Row spacing={8} alignment="center">
              <Pill label={a.statusLabel} color={statusColor(theme, a.status)} />
              {a.scheduledCheckout ? <Pill label={`Held · ${formatDay(a.scheduledCheckout.startDay)}`} color={theme.warning} /> : null}
              {a.isArchived ? <Pill label="Archived" color={theme.warning} /> : null}
              {a.sourceAbsentSince ? <Pill label="Missing from source" color={theme.warning} /> : null}
            </Row>
          </Column>
          {a.assigneeName ? (
            <NavRow
              icon={a.assigneeKind === "location" ? "location" : "person"}
              title={a.assigneeName}
              onPress={holderHref && can("people.read") ? () => router.push(holderHref) : undefined}
            />
          ) : null}
          {a.locationName && a.assigneeKind !== "location" ? (
            <NavRow icon="location" title={a.locationName} onPress={a.locationId ? () => router.push(routes.location(a.locationId!)) : undefined} />
          ) : null}
        </Section>

        {(() => {
          const pendingAck = (myAssignments.data?.assignments ?? []).find(
            (row) => row.assetId === assetId && row.acknowledgmentId && row.acknowledgmentStatus === "pending",
          );
          if (!pendingAck || !pendingAck.acknowledgmentId) return null;
          return (
            <Section title="Your acknowledgment">
              <PrimaryButton
                label="Sign equipment acknowledgment"
                onPress={() =>
                  router.push({
                    pathname: "/acknowledge/[id]",
                    params: { id: pendingAck.acknowledgmentId!, name: a.name, tag: a.assetTag },
                  })
                }
              />
              <SectionFooter>
                <Note>This device is assigned to you and waiting for your acknowledgment.</Note>
              </SectionFooter>
            </Section>
          );
        })()}

        {suggested && can("assets.assign") ? (
          <Section>
            <NavRow icon="sparkles" title={`Intune says ${suggested.displayName ?? suggested.userPrincipalName} uses this device.`} />
            {suggested.matched ? (
              <Button
                label={`Assign to ${suggested.displayName ?? "them"}`}
                disabled={busy}
                onPress={() =>
                  void run(() =>
                    assign({
                      assetId,
                      assigneeId: suggested.userId ?? undefined,
                      assigneePersonId: suggested.userId ? undefined : (suggested.personId ?? undefined),
                      acceptIntuneSuggestion: true,
                    }),
                  )
                }
              />
            ) : (
              <SectionFooter>
                <Note>{`No one in Nidus matches ${suggested.userPrincipalName} yet.`}</Note>
              </SectionFooter>
            )}
          </Section>
        ) : null}

        {a.scheduledCheckout ? (
          <Section title="Scheduled checkout">
            <InfoRow label="Held for" value={a.scheduledCheckout.assigneeName} />
            <InfoRow label="Starts" value={formatDay(a.scheduledCheckout.startDay)} />
            {a.scheduledCheckout.requestReceipt ? <InfoRow label="Receipt" value="Emailed on start date" /> : null}
            {a.scheduledCheckout.notes ? <InfoRow label="Notes" value={a.scheduledCheckout.notes} /> : null}
            {can("assets.assign") ? (
              <>
                {rescheduling ? (
                  <>
                    <DateRow
                      title="New start date"
                      value={parseDay(a.scheduledCheckout.startDay)}
                      optional={false}
                      onChange={(nextDate) => {
                        if (!nextDate) return;
                        setRescheduling(false);
                        void run(
                          () =>
                            rescheduleCheckout({
                              scheduledCheckoutId: a.scheduledCheckout!.id,
                              startDay: dayString(nextDate),
                              notes: a.scheduledCheckout!.notes ?? undefined,
                              requestReceipt: a.scheduledCheckout!.requestReceipt || undefined,
                            }),
                          "Couldn't change start date",
                        );
                      }}
                    />
                    <ActionRow label="Keep current date" onPress={() => setRescheduling(false)} />
                  </>
                ) : (
                  <NavRow icon="calendar" title="Change start date" onPress={() => setRescheduling(true)} />
                )}
                <NavRow
                  icon="check"
                  title="Hand over now"
                  onPress={() =>
                    Alert.alert(
                      "Hand over now?",
                      `Assign ${a.assetTag} to ${a.scheduledCheckout!.assigneeName} right now instead of waiting until ${formatDay(a.scheduledCheckout!.startDay)}?`,
                      [
                        { text: "Cancel", style: "cancel" },
                        {
                          text: "Hand over now",
                          onPress: () =>
                            void run(
                              () => completeScheduledNow({ scheduledCheckoutId: a.scheduledCheckout!.id }),
                              "Couldn't assign the asset",
                            ),
                        },
                      ],
                    )
                  }
                />
                <NavRow
                  icon="cancel"
                  iconColor={theme.danger}
                  title="Cancel scheduled checkout"
                  onPress={() =>
                    Alert.alert(
                      "Cancel scheduled checkout?",
                      `Release the hold on ${a.assetTag} for ${a.scheduledCheckout!.assigneeName}?`,
                      [
                        { text: "Keep hold", style: "cancel" },
                        {
                          text: "Cancel hold",
                          style: "destructive",
                          onPress: () =>
                            void run(
                              () => cancelScheduled({ scheduledCheckoutId: a.scheduledCheckout!.id }),
                              "Couldn't cancel the scheduled checkout",
                            ),
                        },
                      ],
                    )
                  }
                />
              </>
            ) : null}
            <SectionFooter>
              <Note>Held until the start date, when it assigns automatically.</Note>
            </SectionFooter>
          </Section>
        ) : null}

        {!a.isArchived && (can("assets.assign") || can("assets.write")) ? (
          <Section>
            {can("assets.assign") ? (
              a.assigneeName != null || a.status === "assigned" ? (
                <NavRow icon="undo" title="Return" onPress={() => router.push({ pathname: "/return-asset/[id]", params: { id: assetId } })} />
              ) : !a.scheduledCheckout ? (
                <NavRow icon="person" title="Assign" onPress={() => router.push({ pathname: "/assign-asset/[id]", params: { id: assetId } })} />
              ) : null
            ) : null}
            {can("assets.write") ? (
              <>
                <NavRow icon="move" title="Move" onPress={() => router.push({ pathname: "/move-asset/[id]", params: { id: assetId } })} />
                <NavRow icon="camera" title={busy ? "Uploading…" : "Add photos"} onPress={busy ? undefined : choosePhotoSource} />
                {warrantyCapability.data?.state === "ready" ? (
                  <NavRow
                    icon="verified"
                    title={busy ? "Checking warranty…" : "Check warranty"}
                    onPress={
                      busy
                        ? undefined
                        : () => {
                            void run(async () => {
                              const result = await checkWarranty({ assetId });
                              Alert.alert(result.ok ? "Warranty check" : "Warranty check failed", result.message);
                            }, "Warranty check failed");
                          }
                    }
                  />
                ) : warrantyCapability.data?.lookupUrl && warrantyCapability.data.lookupLabel ? (
                  <NavRow
                    icon="link"
                    title={warrantyCapability.data.lookupLabel}
                    onPress={() => void Linking.openURL(warrantyCapability.data!.lookupUrl!)}
                  />
                ) : null}
              </>
            ) : null}
          </Section>
        ) : null}

        <Section title="Details">
          <InfoRow label="Tag" value={a.assetTag} />
          {a.stockItem ? (
            <NavRow title="Inventory item" value={`${a.stockItem.sku} · ${a.stockItem.name}`} onPress={() => router.push(routes.stock(a.stockItem!.id))} />
          ) : null}
          <InfoRow label="Category" value={a.categoryName} />
          <InfoRow label="Condition" value={a.conditionLabel} />
          {a.make ? <InfoRow label="Make" value={a.make} /> : null}
          {a.model ? <InfoRow label="Model" value={a.model} /> : null}
          {a.serials.map((serial) => (
            <InfoRow key={serial.serialRaw} label={serial.isPrimary ? "Serial" : "Other serial"} value={serial.serialRaw} />
          ))}
          {a.previousTags.length > 0 ? <InfoRow label="Previous tags" value={a.previousTags.map((tag) => tag.tag).join(", ")} /> : null}
          {a.discoverySources.length > 0 ? (
            <InfoRow label="Discovered by" value={a.discoverySources.map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join(", ")} />
          ) : null}
        </Section>

        {ownership !== "owned" || a.vendor || a.purchaseDate || a.purchaseCostMinor != null || a.warrantyExpiresAt || a.warrantyCoverage || a.warrantyCheckedAt || a.costCenter || a.chargedCostCenter ? (
          <Section title="Ownership and purchase">
            <InfoRow label="Ownership" value={ASSET_OWNERSHIP_LABELS[ownership]} />
            {a.vendor ? (
              a.vendorId ? (
                <NavRow icon="company" title="Vendor" value={a.vendor} onPress={() => router.push(routes.vendor(a.vendorId!))} />
              ) : (
                <InfoRow label="Vendor" value={a.vendor} />
              )
            ) : null}
            {a.purchaseDate ? <InfoRow label="Purchased" value={formatUtcDate(a.purchaseDate)} /> : null}
            {a.purchaseCostMinor != null ? (
              <InfoRow label={ownership === "owned" ? "Cost" : "Buyout value"} value={formatMoney(a.purchaseCostMinor, a.purchaseCurrency ?? "USD")} />
            ) : null}
            {ownership !== "owned" ? (
              <InfoRow label="Book value" value="Not depreciated" />
            ) : a.bookValueMinor != null && a.purchaseCurrency ? (
              <InfoRow
                label="Book value"
                value={`${formatMoney(a.bookValueMinor, a.purchaseCurrency)} (${DEPRECIATION_METHOD_LABELS[a.depreciationMethod ?? "straight_line"]})`}
              />
            ) : null}
            {a.costCenter || a.chargedCostCenter ? (
              <InfoRow label="Cost center" value={a.costCenter ?? `${a.chargedCostCenter} (holder's)`} />
            ) : null}
            {a.warrantyExpiresAt ? (
              <InfoRow
                label="Warranty ends"
                value={[
                  `${formatUtcDate(a.warrantyExpiresAt)}${a.warrantyExpiresAt < utcMidnight(new Date()) ? " (ended)" : ""}`,
                  a.warrantySource ? WARRANTY_SOURCE_LABELS[a.warrantySource] : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              />
            ) : null}
            {a.warrantyCoverage ? <InfoRow label="Warranty coverage" value={a.warrantyCoverage} /> : null}
            {a.warrantyCheckedAt ? (
              <InfoRow
                label="Warranty checked"
                value={[formatDate(a.warrantyCheckedAt), a.warrantyCheckError].filter(Boolean).join(" · ")}
              />
            ) : null}
          </Section>
        ) : null}

        {(() => {
          const catFieldMap = new Map(
            (categoryDetail.data?.fields ?? []).map((f) => [f.key, f]),
          );
          const catRows = (a.customFields ?? [])
            .map((cf) => {
              const def = catFieldMap.get(cf.key);
              let text = "";
              try {
                const parsed: unknown = JSON.parse(cf.valueJson);
                if (typeof parsed === "boolean") text = parsed ? "Yes" : "No";
                else if (typeof parsed === "string" || typeof parsed === "number") text = String(parsed);
              } catch {
                text = "";
              }
              return text ? { key: cf.key, label: def?.label ?? cf.key, value: text } : null;
            })
            .filter((row): row is { key: string; label: string; value: string } => row !== null);
          if (catRows.length === 0) return null;
          return (
            <Section title={`${a.categoryName} fields`}>
              {catRows.map((row) => (
                <InfoRow key={row.key} label={row.label} value={row.value} />
              ))}
            </Section>
          );
        })()}

        {a.extraFields.length > 0 ? (
          <Section title="Custom fields">
            {a.extraFields.map((field) => (
              <InfoRow key={field.label} label={field.label} value={field.value} />
            ))}
          </Section>
        ) : null}

        {tco.data && tco.data.currencies.length > 0 ? (
          <Section title="Total cost of ownership">
            {tco.data.currencies.map((bucket) => (
              <Column key={bucket.currency}>
                {tco.data!.currencies.length > 1 ? <InfoRow label="Currency" value={bucket.currency} /> : null}
                <InfoRow label="Purchase" value={formatMoney(bucket.purchaseCostMinor, bucket.currency)} />
                <InfoRow label="Repairs" value={formatMoney(bucket.repairMinor, bucket.currency)} />
                <InfoRow label="Allocated contracts" value={formatMoney(bucket.contractAllocatedMinor, bucket.currency)} />
                <InfoRow label="Assigned licenses" value={formatMoney(bucket.licenseMinor, bucket.currency)} />
                {bucket.buyoutProceedsMinor > 0 ? (
                  <InfoRow label="Sale / buyout proceeds" value={`-${formatMoney(bucket.buyoutProceedsMinor, bucket.currency)}`} />
                ) : null}
                <InfoRow label="Net TCO" value={formatMoney(bucket.netTcoMinor, bucket.currency)} />
              </Column>
            ))}
          </Section>
        ) : null}

        {posture.data && (posture.data.telemetry || posture.data.effectiveOs || posture.data.installedSoftware.length > 0) ? (
          <Section title="Endpoint security & software">
            <InfoRow
              label="Encryption"
              value={ENCRYPTION_STATE_LABELS[posture.data.telemetry?.encryptionState ?? "unknown"]}
            />
            <InfoRow
              label="Compliance"
              value={COMPLIANCE_STATE_LABELS[posture.data.telemetry?.complianceState ?? "unknown"]}
            />
            {posture.data.effectiveOs ? <InfoRow label="Operating system" value={posture.data.effectiveOs} /> : null}
            <InfoRow
              label="OS lifecycle"
              value={[
                OS_EOL_STATUS_LABELS[posture.data.osLifecycle.status],
                posture.data.osLifecycle.eolDay ? `EOL ${posture.data.osLifecycle.eolDay}` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            />
            {posture.data.telemetry?.ramGb !== undefined ? (
              <InfoRow label="RAM" value={`${posture.data.telemetry.ramGb} GB`} />
            ) : null}
            {posture.data.telemetry?.batteryHealthPct !== undefined ? (
              <InfoRow label="Battery health" value={`${posture.data.telemetry.batteryHealthPct}%`} />
            ) : null}
            {posture.data.installedSoftware.length > 0 ? (
              <InfoRow
                label="Installed software"
                value={`${posture.data.installedSoftware.length} title${posture.data.installedSoftware.length === 1 ? "" : "s"}`}
              />
            ) : null}
            {posture.data.installedSoftware.slice(0, 10).map((sw) => (
              <InfoRow
                key={sw._id}
                label={sw.name}
                value={sw.matchedLicenseName ? sw.matchedLicenseName : "Unlicensed"}
              />
            ))}
          </Section>
        ) : null}

        {((coveredContracts.data?.contracts.length ?? 0) > 0 || (deviceLicenses.data?.licenses.length ?? 0) > 0) ? (
          <Section title="Contracts & software">
            {(coveredContracts.data?.contracts ?? []).map((c) => (
              <NavRow
                key={c.id}
                icon="document"
                title={c.name}
                subtitle={[CONTRACT_KIND_LABELS[c.kind as ContractKind] ?? c.kind, c.vendor, c.endDay ? `Ends ${formatDay(c.endDay)}` : null]
                  .filter(Boolean)
                  .join(" · ")}
                onPress={() => router.push(routes.contract(c.id))}
              />
            ))}
            {(deviceLicenses.data?.licenses ?? []).map((s) => (
              <NavRow
                key={s.seatId}
                icon="key"
                title={s.name}
                subtitle={s.vendor ?? undefined}
                value="Seat"
                onPress={() => router.push(routes.license(s.licenseId))}
              />
            ))}
          </Section>
        ) : null}

        {custody.data && custody.data.assignments.length > 0 ? (
          <Section title="Custody">
            {custody.data.assignments.map((row) => (
              <NavRow
                key={row.id}
                title={row.assigneeName}
                subtitle={custodyLine(row)}
                value={row.status === "active" ? "Holding" : "Returned"}
              />
            ))}
          </Section>
        ) : null}

        {links.length > 0 ? (
          <Section title="Device management">
            {links.map((link) => (
              <NavRow key={link.key} icon="link" title={link.label} onPress={() => void Linking.openURL(link.url)} />
            ))}
          </Section>
        ) : null}

        {tickets.data &&
        (tickets.data.tickets.length > 0 ||
          (tickets.data.connectedProviders?.length ?? 0) > 0 ||
          tickets.data.connector.connected) ? (
          <Section title="Tickets">
            {tickets.data.reviews
              .filter((review) => review.status === "open")
              .map((review) => (
                <NavRow
                  key={review.id}
                  icon="warning"
                  iconColor={theme.warning}
                  title={`Replacement review: ${whole(review.liveQualifyingTicketCount)} tickets in 90 days`}
                />
              ))}
            {tickets.data.tickets.length === 0 ? <InfoRow label="No linked tickets" value="" /> : null}
            {tickets.data.tickets.map((ticket) => {
              const ticketNum = formatTicketNumber(ticket.external.ticketId ?? ticket.external.freshdeskTicketId, ticket.provider);
              const providerName = ticketingProviderLabel(ticket.provider, ticket.providerLabel);
              const href = ticket.href ?? ticket.external.url ?? null;
              const assetLink = ticket.itam.links.find((link) => link.assetId === assetId);
              return (
                <NavRow
                  key={ticket.id}
                  title={ticket.external.subject}
                  subtitle={[
                    providerName,
                    ticketNum,
                    TICKET_CLASSIFICATION_LABELS[ticket.itam.classification],
                    formatDateTime(ticket.external.openedAt),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  onPress={
                    href || can("support.write")
                      ? () =>
                          Alert.alert(ticket.external.subject, `${providerName} · ${ticketNum}`, [
                            ...(href
                              ? [{ text: openInProviderLabel(ticket.provider, ticket.providerLabel), onPress: () => void Linking.openURL(href) }]
                              : []),
                            ...(can("support.write")
                              ? TICKET_CLASSIFICATIONS.filter((value) => value !== "unclassified").map((value) => ({
                                  text: `Mark as ${TICKET_CLASSIFICATION_LABELS[value]}`,
                                  onPress: () => void run(() => classify({ ticketId: ticket.id, classification: value })),
                                }))
                              : []),
                            ...(can("support.write") && assetLink
                              ? [
                                  {
                                    text: "Unlink from asset",
                                    style: "destructive" as const,
                                    onPress: () => void run(() => unlinkTicket({ linkId: assetLink.id })),
                                  },
                                ]
                              : []),
                            { text: "Cancel", style: "cancel" as const },
                          ])
                      : undefined
                  }
                />
              );
            })}
            {can("support.read") ? (
              <NavRow
                icon="sparkles"
                title="Summarize ticket history (AI)"
                onPress={() => router.push(routes.ticketSummaries({ assetId }))}
              />
            ) : null}
            {can("support.write") && (tickets.data.connectedProviders ?? []).some((provider) => provider.supportsCreate) ? (
              <NavRow
                icon="add"
                title="Open a ticket"
                onPress={() =>
                  router.push(routes.createTicket({ assetId, assetTag: a.assetTag, assetName: a.name }))
                }
              />
            ) : null}
            {can("support.write") ? (
              <NavRow icon="link" title="Link a ticket" onPress={() => router.push(routes.linkTicket({ assetTag: a.assetTag }))} />
            ) : null}
            {(() => {
              const portalProviders = (tickets.data!.connectedProviders ?? []).filter((provider) => provider.newTicketUrl);
              if (portalProviders.length === 1) {
                const only = portalProviders[0];
                return (
                  <NavRow
                    icon="link"
                    title={`New ${only.label} ticket`}
                    onPress={() => void Linking.openURL(only.newTicketUrl!)}
                  />
                );
              }
              if (portalProviders.length > 1) {
                return (
                  <NavRow
                    icon="link"
                    title="New ticket in portal"
                    onPress={() =>
                      Alert.alert("Open new ticket in…", undefined, [
                        ...portalProviders.map((provider) => ({
                          text: provider.label,
                          onPress: () => void Linking.openURL(provider.newTicketUrl!),
                        })),
                        { text: "Cancel", style: "cancel" as const },
                      ])
                    }
                  />
                );
              }
              if (tickets.data!.connector.newTicketUrl) {
                return (
                  <NavRow
                    icon="link"
                    title="New Freshdesk ticket"
                    onPress={() => void Linking.openURL(tickets.data!.connector.newTicketUrl!)}
                  />
                );
              }
              return null;
            })()}
          </Section>
        ) : null}

        {has("invoices") && ((invoices.data?.invoices.length ?? 0) > 0 || can("assets.write")) ? (
          <Section title="Invoices">
            {(invoices.data?.invoices ?? []).map((invoice) => (
              <NavRow
                key={invoice.id}
                icon="document"
                title={invoice.vendor ?? invoice.fileName}
                subtitle={[invoice.invoiceNumber, invoice.invoiceDate ? formatUtcDate(invoice.invoiceDate) : null].filter(Boolean).join(" · ")}
                value={invoice.amountMinor != null ? formatMoney(invoice.amountMinor, invoice.currency ?? "USD") : undefined}
                onPress={() => router.push(routes.invoice(invoice.id))}
              />
            ))}
            {can("assets.write") ? (
              <NavRow icon="upload" title="Attach invoice" onPress={() => router.push({ pathname: "/invoice-upload", params: { assetId } })} />
            ) : null}
          </Section>
        ) : null}

        {ownership !== "owned" && leases.data && (leases.data.returned || leases.data.canReturn || leases.data.assetHeld) ? (
          <Section title="Lease return">
            {leases.data.returned ? (
              <>
                <InfoRow label="Returned" value={formatDay(leases.data.returned.returnedDay)} />
                {leases.data.returned.lessor ? <InfoRow label="To" value={leases.data.returned.lessor} /> : null}
                <InfoRow
                  label="Data wipe"
                  value={WIPE_METHOD_LABELS[leases.data.returned.wipeMethod as WipeMethod] ?? leases.data.returned.wipeMethod}
                />
                {leases.data.returned.wipeCertificateRef ? <InfoRow label="Wipe certificate" value={leases.data.returned.wipeCertificateRef} /> : null}
                {leases.data.returned.notes ? <Note tone="secondary">{leases.data.returned.notes}</Note> : null}
                {leases.data.canUndo ? (
                  <NavRow icon="undo" title="Undo return" onPress={confirmUndoReturn} />
                ) : null}
              </>
            ) : leases.data.assetHeld ? (
              <Note tone="secondary">Take it back from its holder before returning it to the lessor.</Note>
            ) : (
              <NavRow icon="undo" title="Return to lessor" onPress={() => router.push({ pathname: "/lease-return/[id]", params: { id: assetId } })} />
            )}
            {!leases.data.returned && !leases.data.assetHeld ? (
              <SectionFooter>
                <Note tone="secondary">
                  {leases.data.lease
                    ? `Covered by ${leases.data.lease.name}. Recording the return retires the asset; you can undo it.`
                    : "Recording the return retires the asset; you can undo it."}
                </Note>
              </SectionFooter>
            ) : null}
          </Section>
        ) : null}

        {relations.data &&
        (relations.data.downstreamImpact.length > 0 ||
          relations.data.outgoing.length > 0 ||
          relations.data.incoming.length > 0) ? (
          <Section title="Relationships & hierarchy">
            {relations.data.downstreamImpact.length > 0 ? (
              <Note tone="secondary">
                {`Downstream impact: ${relations.data.downstreamImpact.length} active asset${relations.data.downstreamImpact.length === 1 ? "" : "s"} depend on this device (${relations.data.downstreamImpact
                  .slice(0, 4)
                  .map((d) => d.assetTag)
                  .join(", ")}).`}
              </Note>
            ) : null}
            {[
              ...relations.data.outgoing.map((r) => ({ ...r, key: `out:${r.id}` })),
              ...relations.data.incoming.map((r) => ({ ...r, key: `in:${r.id}` })),
            ].map((row) => (
              <NavRow
                key={row.key}
                icon="link"
                title={`${row.peer.assetTag} · ${row.peer.name}`}
                subtitle={[row.label, row.note].filter(Boolean).join(" · ")}
                onPress={() =>
                  Alert.alert(`${row.peer.assetTag} · ${row.peer.name}`, row.label, [
                    { text: "Open related asset", onPress: () => router.push(routes.asset(row.peer.id)) },
                    ...(relations.data!.canManage
                      ? [
                          {
                            text: "Unlink",
                            style: "destructive" as const,
                            onPress: () => void run(() => unlinkRelation({ relationId: row.id })),
                          },
                        ]
                      : []),
                    { text: "Cancel", style: "cancel" },
                  ])
                }
              />
            ))}
          </Section>
        ) : null}

        {installedComponents.data && installedComponents.data.installed.length > 0 ? (
          <Section title={`Installed components (${installedComponents.data.installed.length})`}>
            {installedComponents.data.installed.map((item) => (
              <NavRow
                key={item.assignmentId}
                icon="puzzle"
                title={item.name}
                subtitle={[item.categoryLabel, `${item.quantity} unit${item.quantity === 1 ? "" : "s"}`, item.serialNumber ? `S/N ${item.serialNumber}` : null]
                  .filter(Boolean)
                  .join(" · ")}
                onPress={() =>
                  Alert.alert(item.name, item.categoryLabel, [
                    { text: "Open component", onPress: () => router.push(routes.component(item.componentId)) },
                    ...(installedComponents.data!.canManage
                      ? [
                          {
                            text: "Remove back to spares",
                            style: "destructive" as const,
                            onPress: () =>
                              void run(() => removeInstalledComponent({ assignmentId: item.assignmentId })),
                          },
                        ]
                      : []),
                    { text: "Cancel", style: "cancel" },
                  ])
                }
              />
            ))}
          </Section>
        ) : null}

        {has("maintenance") && pmSchedules.data && pmSchedules.data.schedules.length > 0 ? (
          <Section title={`Preventive schedules (${pmSchedules.data.schedules.length})`}>
            {pmSchedules.data.loanerBlocked ? (
              <Note tone="secondary">{`Loaner bookings paused until "${pmSchedules.data.loanerBlockTitle}" is serviced.`}</Note>
            ) : null}
            {pmSchedules.data.schedules.map((sched) => (
              <NavRow
                key={sched.id}
                icon={sched.overdue ? "warning" : "calendar"}
                iconColor={sched.overdue ? theme.danger : sched.dueSoon ? theme.warning : undefined}
                title={sched.title}
                subtitle={`Every ${sched.intervalValue} ${sched.intervalUnit}`}
                value={sched.overdue ? `Overdue · ${formatDay(sched.nextDueDay)}` : formatDay(sched.nextDueDay)}
                onPress={
                  pmSchedules.data!.canManage && sched.isActive
                    ? () =>
                        Alert.alert(sched.title, `Next due ${formatDay(sched.nextDueDay)}`, [
                          {
                            text: "Mark complete now",
                            onPress: () => void run(() => completePmSchedule({ scheduleId: sched.id, assetId })),
                          },
                          { text: "Cancel", style: "cancel" },
                        ])
                    : undefined
                }
              />
            ))}
          </Section>
        ) : null}

        {has("maintenance") && rmas.data && (rmas.data.rmas.length > 0 || (!a.isArchived && rmas.data.canManage)) ? (
          <Section title={`Hardware RMAs (${rmas.data.rmas.length})`}>
            {rmas.data.rmas.length === 0 ? <InfoRow label="No RMAs recorded" value="" /> : null}
            {rmas.data.rmas.map((rma) => (
              <NavRow
                key={rma.id}
                icon={rma.overdue ? "warning" : "truck"}
                iconColor={rma.overdue ? theme.danger : undefined}
                title={rma.reason}
                subtitle={[
                  rma.vendorName,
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
            {!a.isArchived && rmas.data.canManage ? (
              <ActionRow
                icon="add"
                label="Start RMA"
                onPress={() =>
                  router.push(
                    routes.rmaForm({
                      assetId,
                      assetTag: a.assetTag,
                      ...(a.vendorId ? { vendorId: a.vendorId } : {}),
                      ...(a.vendor ?? a.make ? { vendorName: a.vendor ?? a.make ?? undefined } : {}),
                    }),
                  )
                }
              />
            ) : null}
          </Section>
        ) : null}

        {has("maintenance") && maintenance.data && (maintenance.data.records.length > 0 || (!a.isArchived && maintenance.data.canRepair)) ? (
          <Section title={`Maintenance & repairs (${maintenance.data.records.length})`}>
            {maintenance.data.records.length === 0 ? (
              <InfoRow label="No repair history" value="" />
            ) : null}
            {maintenance.data.records.map((rec) => (
              <NavRow
                key={rec.id}
                icon="repair"
                title={rec.title}
                subtitle={[
                  MAINTENANCE_KIND_LABELS[rec.kind as MaintenanceKind] ?? rec.kind,
                  rec.vendor,
                  rec.costMinor != null && rec.currency ? formatMoney(rec.costMinor, rec.currency) : null,
                  formatDate(rec.closedAt ?? rec.openedAt),
                  rec.resolution,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                value={rec.status === "open" ? "Open" : rec.status === "done" ? "Done" : "Cancelled"}
                onPress={
                  rec.status === "open" && maintenance.data!.canRepair
                    ? () =>
                        Alert.alert(rec.title, rec.resolution ?? rec.vendor ?? undefined, [
                          {
                            text: "Complete repair…",
                            onPress: () =>
                              router.push(
                                routes.repairForm({
                                  recordId: rec.id,
                                  assetId,
                                  recordTitle: rec.title,
                                  outcome: "done",
                                }),
                              ),
                          },
                          {
                            text: "Cancel repair…",
                            style: "destructive",
                            onPress: () =>
                              router.push(
                                routes.repairForm({
                                  recordId: rec.id,
                                  assetId,
                                  recordTitle: rec.title,
                                  outcome: "cancelled",
                                }),
                              ),
                          },
                          { text: "Close", style: "cancel" },
                        ])
                    : undefined
                }
              />
            ))}
            {!a.isArchived && maintenance.data.canRepair ? (
              <ActionRow
                icon="add"
                label="Log repair or maintenance"
                onPress={() => router.push(routes.repairForm({ assetId, assetTag: a.assetTag }))}
              />
            ) : null}
          </Section>
        ) : null}

        {has("maintenance") && maintenance.data && (maintenance.data.disposal || (!a.isArchived && maintenance.data.canDispose)) ? (
          <Section title={maintenance.data.disposal?.method === "resold" ? "Asset sale" : "Sale and disposal"}>
            {maintenance.data.disposal ? (() => {
              const d = maintenance.data.disposal;
              const isSale = d.method === "resold";
              const buyerHref =
                d.buyerUserId
                  ? routes.person(d.buyerUserId)
                  : d.buyerPersonId
                    ? routes.directoryPerson(d.buyerPersonId)
                    : null;
              const canSendSaleReceipt =
                isSale &&
                maintenance.data.receiptsEnabled &&
                maintenance.data.canDispose &&
                (!d.saleReceipt || (d.saleReceipt.status !== "pending" && d.saleReceipt.status !== "signed"));
              return (
                <>
                  <InfoRow label="Method" value={DISPOSAL_METHOD_LABELS[d.method as DisposalMethod] ?? d.method} />
                  <InfoRow label={isSale ? "Sold on" : "Disposed on"} value={formatDay(d.disposedDay)} />
                  {isSale ? (
                    <>
                      {buyerHref && can("people.read") ? (
                        <NavRow
                          icon="person"
                          title={d.buyerName ?? "Company person"}
                          value="Company person"
                          onPress={() => router.push(buyerHref)}
                        />
                      ) : (
                        <InfoRow
                          label="Buyer"
                          value={[
                            d.buyerName ?? d.vendor ?? "Outside party",
                            d.buyerKind === "outside" ? "Outside party" : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        />
                      )}
                      {d.buyerEmail ? <InfoRow label="Buyer email" value={d.buyerEmail} /> : null}
                      {d.proceedsMinor != null ? (
                        <InfoRow label="Sale price" value={formatMoney(d.proceedsMinor, d.currency ?? "USD")} />
                      ) : null}
                    </>
                  ) : (
                    <>
                      {d.vendor ? <InfoRow label="Vendor" value={d.vendor} /> : null}
                      {d.proceedsMinor != null ? (
                        <InfoRow label="Proceeds" value={formatMoney(d.proceedsMinor, d.currency ?? "USD")} />
                      ) : null}
                    </>
                  )}
                  <InfoRow
                    label="Data wipe"
                    value={WIPE_METHOD_LABELS[d.wipeMethod as WipeMethod] ?? d.wipeMethod}
                  />
                  {d.wipeConfirmedAt ? (
                    <InfoRow
                      label="Wipe confirmed"
                      value={[formatDateTime(d.wipeConfirmedAt), d.wipeConfirmedByName ? `by ${d.wipeConfirmedByName}` : null]
                        .filter(Boolean)
                        .join(" · ")}
                    />
                  ) : null}
                  {d.wipeCertificateRef ? <InfoRow label="Wipe certificate" value={d.wipeCertificateRef} /> : null}
                  {d.ewasteCertificateRef ? <InfoRow label="E-waste certificate" value={d.ewasteCertificateRef} /> : null}
                  {d.certificateUrl ? (
                    <NavRow
                      icon="document"
                      title={d.certificateFileName ?? "Disposal certificate"}
                      onPress={() => void Linking.openURL(d.certificateUrl!)}
                    />
                  ) : null}
                  {d.notes ? <Note tone="secondary">{d.notes}</Note> : null}
                  {d.saleReceipt ? (
                    <NavRow
                      icon="signature"
                      title={`Sale receipt · ${d.saleReceipt.reference}`}
                      value={statusColorFor(d.saleReceipt.status).label}
                      onPress={() => router.push(routes.receipt(d.saleReceipt!.id))}
                    />
                  ) : null}
                  {canSendSaleReceipt ? (
                    <NavRow
                      icon="signature"
                      title={d.saleReceipt ? "Send new sale receipt" : "Create sale receipt"}
                      onPress={() =>
                        router.push(
                          routes.requestSaleReceipt({
                            disposalId: d.id,
                            assetName: a.name,
                            buyerName: d.buyerName ?? d.vendor ?? "",
                            buyerEmail: d.buyerEmail ?? "",
                            buyerHasAccount: d.buyerUserId ? "1" : "",
                          }),
                        )
                      }
                    />
                  ) : null}
                  {maintenance.data.canDispose ? (
                    d.saleReceipt?.status === "signed" ? (
                      <SectionFooter>
                        <Note tone="secondary">Revoke the signed sale receipt before undoing this sale.</Note>
                      </SectionFooter>
                    ) : (
                      <NavRow
                        icon="undo"
                        title={isSale ? "Undo sale" : "Undo disposal"}
                        onPress={() => confirmUndoDisposal(d.id, isSale)}
                      />
                    )
                  ) : null}
                </>
              );
            })() : maintenance.data.assetHeld ? (
              <Note tone="secondary">Return this asset from its holder before selling or disposing of it.</Note>
            ) : (
              <>
                <NavRow
                  icon="money"
                  title="Sell asset (buyout)"
                  onPress={() => router.push(routes.disposeAsset(assetId, "resold"))}
                />
                <NavRow
                  icon="archive"
                  title="Record disposal"
                  onPress={() => router.push(routes.disposeAsset(assetId))}
                />
              </>
            )}
          </Section>
        ) : null}

        <RecordFieldsSection kind="assetModels" id={assetId} />
        <RecordProjects kind="asset" targetId={assetId} />

        {a.notes?.trim() ? (
          <Section title="Notes">
            <Text textStyle={{ color: theme.text }}>{a.notes}</Text>
          </Section>
        ) : null}

        {a.history.length > 0 ? (
          <Section title="History">
            {a.history.map((event, index) => (
              <InfoRow key={index} label={readableAction(event.action)} value={formatDateTime(event.createdAt)} />
            ))}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
