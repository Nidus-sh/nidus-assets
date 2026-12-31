import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { LICENSE_BILLING_LABELS, LICENSE_KIND_LABELS } from "@itam/shared";
import { Picker, Row } from "@expo/ui";
import { useConvex } from "convex/react";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { type Recipient, RecipientSearch } from "~/components/pickers";
import { RecordFieldsSection } from "~/components/record-fields";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, Field, FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDate, formatDay, formatMoney, whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { pickCode } from "~/lib/scan-bus";
import { useSession } from "~/lib/session";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function LicenseDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const licenseId = id as Id<"softwareLicenses">;
  const router = useRouter();
  const convex = useConvex();
  const { access, can } = useSession();
  const { busy, run } = useRun();
  const data = useLive(api.licenses.get, { licenseId });
  const setArchived = useMutation(api.licenses.setArchived);
  const assignSeat = useMutation(api.licenses.assignSeat);
  const releaseSeat = useMutation(api.licenses.releaseSeat);

  const [addingSeat, setAddingSeat] = useState(false);
  const [seatTarget, setSeatTarget] = useState<"person" | "device">("person");
  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const [deviceTag, setDeviceTag] = useState("");
  const [seatNote, setSeatNote] = useState("");

  if (data.status === "loading" && !data.data) return <Loading />;
  if (data.status === "error") return <Message icon="warning" title="Couldn't load license" message={data.error} />;
  if (!data.data) return <Message icon="key" title="License not found" />;

  const { license, seats, canManage } = data.data;
  const locationScoped = Boolean(access && "locationScope" in access && access.locationScope);
  const canEditDefinition = canManage && !locationScoped;

  async function assign() {
    await run(async () => {
      if (seatTarget === "person") {
        if (!recipient) throw new Error("Choose a person first.");
        await assignSeat({
          licenseId,
          userId: (recipient.userId ?? undefined) as Id<"users"> | undefined,
          personId: (recipient.userId ? undefined : (recipient.personId ?? undefined)) as Id<"directoryPeople"> | undefined,
          note: seatNote.trim() || undefined,
        });
      } else {
        const tag = deviceTag.trim();
        if (!tag) throw new Error("Enter or scan an asset tag.");
        const result = await convex.query(api.scan.identify, { code: tag });
        const hit = result.matches.find((m) => m.kind === "asset");
        if (!hit || hit.kind !== "asset") throw new Error(`No asset matches ${tag}.`);
        await assignSeat({
          licenseId,
          assetId: hit.assetId,
          note: seatNote.trim() || undefined,
        });
      }
      setAddingSeat(false);
      setRecipient(null);
      setDeviceTag("");
      setSeatNote("");
    }, "Couldn't assign seat");
  }

  return (
    <>
      <Stack.Screen options={{ title: license.name, headerLargeTitle: false }} />
      {canEditDefinition ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon={toolbarIcons.more()} accessibilityLabel="More">
            <Stack.Toolbar.MenuAction
              icon={toolbarIcons.edit()}
              onPress={() => router.push(routes.licenseForm(licenseId))}
            >
              Edit license
            </Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction
              onPress={() => void run(() => setArchived({ licenseId, archived: !license.isArchived }))}
            >
              {license.isArchived ? "Restore" : "Archive"}
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}

      <FormScreen>
        <Section title="Details">
          <InfoRow label="Type" value={LICENSE_KIND_LABELS[license.kind]} />
          {license.vendor ? <InfoRow label="Vendor" value={license.vendor} /> : null}
          <InfoRow
            label="Seats"
            value={
              license.seats == null
                ? `${whole(license.seatsUsed)} assigned (unlimited)`
                : `${whole(license.seatsUsed)} of ${whole(license.seats)}${license.overAllocated ? " (over-allocated)" : ""}`
            }
          />
          <InfoRow
            label="Cost"
            value={
              license.costMinor != null && license.currency
                ? `${formatMoney(license.costMinor, license.currency)}${license.billing ? ` · ${LICENSE_BILLING_LABELS[license.billing]}` : ""}`
                : "—"
            }
          />
          {license.annualCostMinor > 0 && license.currency ? (
            <InfoRow label="Annualized cost" value={formatMoney(license.annualCostMinor, license.currency)} />
          ) : null}
          <InfoRow label="Renewal date" value={license.renewalDay ? formatDay(license.renewalDay) : "—"} />
          <InfoRow label="Auto-renews" value={license.autoRenews ? "Yes" : "No"} />
          {license.ownerName ? <InfoRow label="Owner" value={license.ownerName} /> : null}
          {license.notes ? <InfoRow label="Notes" value={license.notes} /> : null}
        </Section>

        {canManage && !license.isArchived ? (
          <Section title={addingSeat ? "Assign seat" : undefined}>
            {addingSeat ? (
              <>
                <Picker selectedValue={seatTarget} onValueChange={(v) => setSeatTarget(v as "person" | "device")}>
                  <Picker.Item label="Assign to person" value="person" />
                  <Picker.Item label="Assign to device" value="device" />
                </Picker>
                {seatTarget === "person" ? (
                  <RecipientSearch selected={recipient} onSelect={setRecipient} />
                ) : (
                  <>
                    <Row spacing={8} alignment="center">
                      <Field
                        placeholder="Asset tag or serial"
                        defaultValue={deviceTag}
                        autoCapitalize="characters"
                        autoCorrect={false}
                        onChangeText={setDeviceTag}
                      />
                      <ActionRow
                        icon="scan"
                        label="Scan"
                        onPress={() =>
                          void pickCode(router, "Scan device").then((code) => {
                            if (code) setDeviceTag(code);
                          })
                        }
                      />
                    </Row>
                  </>
                )}
                <Field label="Note" placeholder="Optional seat note" defaultValue={seatNote} onChangeText={setSeatNote} />
                <ActionRow icon="check" label="Assign seat" disabled={busy} onPress={() => void assign()} />
                <ActionRow label="Cancel" onPress={() => setAddingSeat(false)} />
              </>
            ) : (
              <ActionRow icon="add" label="Assign a seat" onPress={() => setAddingSeat(true)} />
            )}
          </Section>
        ) : null}

        <Section title={`Assigned seats (${seats.length})`}>
          {seats.length === 0 ? <InfoRow label="No seats assigned" value="" /> : null}
          {seats.map((seat) => {
            const openHolder = seat.assetId
              ? () => router.push(routes.asset(seat.assetId!))
              : seat.userId && can("people.read")
                ? () => router.push(routes.person(seat.userId!))
                : seat.personId && can("people.read")
                  ? () => router.push(routes.directoryPerson(seat.personId!))
                  : null;
            return (
              <NavRow
                key={seat.id}
                icon={seat.assetId ? "assets" : "person"}
                title={seat.holderName}
                subtitle={[seat.assetTag, seat.note, `Assigned ${formatDate(seat.assignedAt)}`].filter(Boolean).join(" · ")}
                value={seat.assetId ? "Device" : "Person"}
                onPress={
                  openHolder || canManage
                    ? () =>
                        Alert.alert(seat.holderName, seat.note ?? undefined, [
                          ...(openHolder
                            ? [{ text: seat.assetId ? "Open asset" : "Open person", onPress: openHolder }]
                            : []),
                          ...(canManage
                            ? [
                                {
                                  text: "Release seat",
                                  style: "destructive" as const,
                                  onPress: () => void run(() => releaseSeat({ seatId: seat.id })),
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
        </Section>
        <RecordFieldsSection kind="softwareLicenses" id={licenseId} />
      </FormScreen>
    </>
  );
}
