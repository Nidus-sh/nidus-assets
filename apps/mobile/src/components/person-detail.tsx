import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Column, Picker, Text } from "@expo/ui";
import { Stack, useRouter } from "expo-router";
import { useEffect } from "react";
import { Linking } from "react-native";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDate, formatDay, whole } from "~/lib/format";
import { useRecents } from "~/lib/recents";
import { routes } from "~/lib/routes";
import { mailtoUrl } from "~/lib/safety";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { RemoteReturns } from "./remote-returns";
import { PersonReceipts } from "./receipts";
import { RecordFieldsSection } from "./record-fields";
import { InfoRow, Loading, Message, NavRow, FormScreen, Note, Section, SectionFooter } from "./ui";

type Subject = { kind: "account"; userId: string } | { kind: "directory"; personId: string };

/** Who someone is, what they hold, what stock they were issued, and their receipts. */
export function PersonDetail({ subject, personId }: { subject: Subject; personId: string | null }) {
  const router = useRouter();
  const { can, has } = useSession();
  const theme = useTheme();
  const recents = useRecents();
  const { run } = useRun();
  const account = useLive(api.people.get, subject.kind === "account" ? { userId: subject.userId as Id<"users"> } : "skip");
  const directoryHoldings = useLive(
    api.people.directoryHoldings,
    subject.kind === "directory" ? { personId: subject.personId as Id<"directoryPeople"> } : "skip",
  );
  const directory = useLive(api.directory.getPerson, personId ? { personId: personId as Id<"directoryPeople"> } : "skip");
  const effectiveUserId =
    subject.kind === "account" ? subject.userId : (directory.data?.person.userId ?? null);
  const linkedAccount = useLive(
    api.people.get,
    subject.kind === "directory" && effectiveUserId ? { userId: effectiveUserId as Id<"users"> } : "skip",
  );
  const personLicenses = useLive(
    api.licenses.forHolder,
    has("licenses") && can("assets.read")
      ? effectiveUserId
        ? { userId: effectiveUserId as Id<"users"> }
        : personId
          ? { personId: personId as Id<"directoryPeople"> }
          : "skip"
      : "skip",
  );
  const setLifecycle = useMutation(api.people.setLifecycle);
  const resetField = useMutation(api.directory.resetField);

  const holdings = subject.kind === "account" ? account : directoryHoldings;
  const person = account.data?.person ?? linkedAccount.data?.person ?? null;
  const dir = directory.data ?? null;
  const name = person?.displayName ?? dir?.person.displayName ?? "Person";

  useEffect(() => {
    if (subject.kind === "account" && person) {
      recents.remember({ kind: "account", id: subject.userId, title: person.displayName, subtitle: person.email ?? person.jobTitle });
    } else if (subject.kind === "directory" && dir) {
      recents.remember({ kind: "directoryPerson", id: subject.personId, title: dir.person.displayName, subtitle: dir.person.jobTitle });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [person?.displayName, dir?.person.displayName]);

  if (holdings.status === "loading") return <Loading />;
  if (holdings.status === "error") return <Message icon="warning" title="Couldn't load" message={holdings.error} />;
  const data = holdings.data;
  const current = data.currentAssets;
  const scheduled = data.scheduledCheckouts ?? [];
  const past = data.history.filter((row) => row.status !== "active");
  const hasAccount = subject.kind === "account" ? true : (directoryHoldings.data?.hasAccount ?? false);
  const email = person?.email ?? person?.userPrincipalName ?? dir?.person.mail ?? dir?.person.userPrincipalName ?? null;
  // Directory data comes from Entra; open Mail only for a plain address.
  const mailto = mailtoUrl(email);

  const editField = (key: string, label: string, value: string | null) => {
    if (!dir?.canEdit || !personId) return;
    router.push({ pathname: "/directory-field", params: { personId, field: key, label, value: value ?? "" } });
  };
  const fieldRow = (label: string, key: string, value: string | null | undefined) => {
    const override = dir?.overrides[key];
    return (
      <NavRow
        key={key}
        title={label}
        value={value || "—"}
        subtitle={override ? `Edited${override.editedBy ? ` by ${override.editedBy}` : ""} · directory: ${override.directoryValue ?? "empty"}` : undefined}
        onPress={dir?.canEdit ? () => editField(key, label, value ?? null) : undefined}
      />
    );
  };
  const resettable = dir ? Object.keys(dir.overrides) : [];

  return (
    <>
      <Stack.Screen options={{ title: name, headerLargeTitle: false }} />
      <FormScreen>
        <Section>
          <Column spacing={4}>
            <Text textStyle={{ fontSize: 22, fontWeight: "bold", color: theme.text }}>{name}</Text>
            {person?.jobTitle ?? dir?.person.jobTitle ? (
              <Text textStyle={{ color: theme.secondaryText }}>{(person?.jobTitle ?? dir?.person.jobTitle)!}</Text>
            ) : null}
            {person?.department ?? dir?.person.department ? (
              <Text textStyle={{ color: theme.secondaryText }}>{(person?.department ?? dir?.person.department)!}</Text>
            ) : null}
          </Column>
        </Section>

        {((dir?.person.status === "departed" || dir?.person.status === "disabled" || person?.lifecycle === "offboarded") && current.length > 0) ? (
          <Section>
            <NavRow
              icon="warning"
              iconColor={theme.danger}
              title={`Still holding ${whole(current.length)} piece${current.length === 1 ? "" : "s"} of equipment`}
              subtitle="Collect equipment or start an offboarding return."
            />
          </Section>
        ) : null}

        <Section>
          {email ? <InfoRow label="Email" value={email} onPress={mailto ? () => void Linking.openURL(mailto).catch(() => undefined) : undefined} /> : null}
          {person?.lifecycle && effectiveUserId ? (
            can("assets.assign") ? (
              <Picker
                selectedValue={person.lifecycle}
                onValueChange={(next) =>
                  void run(() => setLifecycle({ userId: effectiveUserId as Id<"users">, lifecycle: next as "active" | "offboarding" | "offboarded" }))
                }
              >
                <Picker.Item label="Status: Active" value="active" />
                <Picker.Item label="Status: Offboarding" value="offboarding" />
                <Picker.Item label="Status: Offboarded" value="offboarded" />
              </Picker>
            ) : (
              <InfoRow label="Status" value={person.lifecycle.charAt(0).toUpperCase() + person.lifecycle.slice(1)} />
            )
          ) : null}
          <InfoRow label="Nidus sign-in" value={hasAccount ? "Yes" : "No (directory only)"} />
          {has("receipts") && (can("assets.assign") || can("inventory.write")) ? (
            <NavRow
              icon="receipt"
              title="Checkout equipment & stock"
              onPress={() =>
                router.push(
                  routes.checkoutCart({
                    ...(effectiveUserId ? { userId: effectiveUserId } : {}),
                    ...(personId ? { personId } : {}),
                  }),
                )
              }
            />
          ) : null}
          {personId && has("lifecycle") && can("people.write") ? (
            <NavRow
              icon="checklist"
              title="Start onboarding or offboarding checklist"
              onPress={() => router.push(routes.lifecycleStart({ personId }))}
            />
          ) : null}
        </Section>

        {dir ? (
          <Section title="Directory">
            {fieldRow("Name", "displayName", dir.person.displayName)}
            {fieldRow("Job title", "jobTitle", dir.person.jobTitle)}
            {fieldRow("Department", "department", dir.person.department)}
            {fieldRow("Office", "officeLocation", dir.person.officeLocation)}
            {dir.syncCostCenter ? fieldRow("Cost center", "costCenter", dir.person.costCenter) : null}
            <NavRow
              title="Manager"
              value={dir.person.manager?.displayName ?? "—"}
              onPress={
                dir.person.manager
                  ? () => router.push(routes.directoryPerson(dir.person.manager!.id))
                  : dir.canEdit && personId
                    ? () => router.push({ pathname: "/manager-picker", params: { personId } })
                    : undefined
              }
            />
            {dir.canEdit && personId ? (
              <NavRow icon="edit" title="Change manager" onPress={() => router.push({ pathname: "/manager-picker", params: { personId } })} />
            ) : null}
            {dir.person.employeeId ? <InfoRow label="Employee ID" value={dir.person.employeeId} /> : null}
            {[dir.person.city, dir.person.country].filter(Boolean).length ? (
              <InfoRow label="Location" value={[dir.person.city, dir.person.country].filter(Boolean).join(", ")} />
            ) : null}
            <InfoRow
              label="Directory status"
              value={dir.person.status.charAt(0).toUpperCase() + dir.person.status.slice(1) + (dir.person.unlicensed ? " · unlicensed" : "")}
            />
            {dir.canEdit && personId
              ? resettable.map((key) => (
                  <NavRow
                    key={`reset-${key}`}
                    icon="undo"
                    iconColor={theme.warning}
                    title={`Reset ${key} to the directory value`}
                    onPress={() => void run(() => resetField({ personId: personId as Id<"directoryPeople">, field: key }))}
                  />
                ))
              : null}
            {dir.canEdit ? (
              <SectionFooter>
                <Note>Tap a field to change it in Nidus. Edited fields can be reset to the directory value.</Note>
              </SectionFooter>
            ) : null}
          </Section>
        ) : null}

        {dir && dir.directReports.length > 0 ? (
          <Section title="Direct reports">
            {dir.directReports.map((report) => (
              <NavRow key={report.id} icon="person" title={report.displayName} onPress={() => router.push(routes.directoryPerson(report.id))} />
            ))}
          </Section>
        ) : null}

        {subject.kind === "account" ? (
          <>
            <RecordFieldsSection kind="users" id={subject.userId} title="Account custom fields" />
            {personId ? (
              <RecordFieldsSection kind="directoryPeople" id={personId} title="Directory custom fields" />
            ) : null}
          </>
        ) : (
          <RecordFieldsSection kind="directoryPeople" id={subject.personId} />
        )}

        {personId && has("lifecycle") && can("people.read") ? <RemoteReturns personId={personId as Id<"directoryPeople">} /> : null}

        {scheduled.length > 0 ? (
          <Section title={`Upcoming handoffs (${scheduled.length})`}>
            {scheduled.map((row) => (
              <NavRow
                key={row.id}
                icon="calendar"
                title={row.assetName}
                subtitle={[row.assetTag, row.notes].filter(Boolean).join(" · ")}
                value={formatDay(row.startDay)}
                onPress={() => router.push(routes.asset(row.assetId))}
              />
            ))}
          </Section>
        ) : null}

        <Section title={`Holding (${current.length})`}>
          {current.length === 0 ? <InfoRow label="No equipment" value="" /> : null}
          {current.map((row) => (
            <NavRow
              key={row.assignmentId}
              icon="assets"
              title={row.assetName}
              subtitle={[row.assetTag, `since ${formatDate(row.assignedAt)}`, !row.handoffComplete && hasAccount ? "unsigned" : null].filter(Boolean).join(" · ")}
              onPress={() => router.push(routes.asset(row.assetId))}
            />
          ))}
        </Section>

        {(personLicenses.data?.licenses.length ?? 0) > 0 ? (
          <Section title={`Software seats (${personLicenses.data!.licenses.length})`}>
            {personLicenses.data!.licenses.map((lic) => (
              <NavRow
                key={lic.seatId}
                icon="key"
                title={lic.name}
                subtitle={lic.vendor ?? undefined}
                onPress={() => router.push(routes.license(lic.licenseId))}
              />
            ))}
          </Section>
        ) : null}

        {data.stockIssued.length > 0 ? (
          <Section title="Stock issued">
            {data.stockIssued.map((row) => (
              <NavRow
                key={row.movementId}
                icon="inventory"
                title={row.name}
                subtitle={formatDate(row.createdAt)}
                value={`${whole(row.quantity)} ${row.unit}`}
                onPress={() => router.push(routes.stock(row.stockItemId))}
              />
            ))}
          </Section>
        ) : null}

        <PersonReceipts
          target={subject.kind === "account" ? { userId: subject.userId, personId: personId ?? undefined } : { personId: subject.personId }}
          name={name}
        />

        {past.length > 0 ? (
          <Section title="Returned">
            {past.map((row) => (
              <NavRow
                key={row.assignmentId}
                title={row.assetName}
                subtitle={row.assetTag}
                value={row.returnedAt ? formatDate(row.returnedAt) : undefined}
                onPress={() => router.push(routes.asset(row.assetId))}
              />
            ))}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
