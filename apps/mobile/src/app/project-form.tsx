import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { PROJECT_STATUS_LABELS, PROJECT_STATUSES, type ProjectStatus } from "@itam/shared";
import { Picker, Row } from "@expo/ui";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { DateRow } from "~/components/date-row";
import { LocationPicker, type Recipient, RecipientSearch } from "~/components/pickers";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, Loading, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { dayString, minorToInput, parseDay, parseMoneyToMinor } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";

export default function ProjectFormSheet() {
  const { projectId } = useLocalSearchParams<{ projectId?: string }>();
  const existing = useLive(
    api.projects.get,
    projectId ? { projectId: projectId as Id<"projects"> } : "skip",
  );
  if (projectId && !existing.data) return <Loading />;
  return (
    <Form
      projectId={projectId as Id<"projects"> | undefined}
      current={existing.data ?? null}
    />
  );
}

type Current = NonNullable<ReturnType<typeof useLive<typeof api.projects.get>>["data"]>;
type MemberRow = { key: string; name: string; userId?: Id<"users">; personId?: Id<"directoryPeople"> };

function Form({
  projectId,
  current,
}: {
  projectId: Id<"projects"> | undefined;
  current: Current | null;
}) {
  const router = useRouter();
  const { has } = useSession();
  const create = useMutation(api.projects.create);
  const update = useMutation(api.projects.update);
  const allLocations = useLive(api.locations.list, {});

  const p = current?.project ?? null;
  const [name, setName] = useState(p?.name ?? "");
  const [code, setCode] = useState(p?.code ?? "");
  const [status, setStatus] = useState<ProjectStatus>((p?.status as ProjectStatus | undefined) ?? "active");
  const [description, setDescription] = useState(p?.description ?? "");
  const [startDate, setStartDate] = useState<Date | null>(parseDay(p?.startDay));
  const [dueDate, setDueDate] = useState<Date | null>(parseDay(p?.dueDay));
  const [costCenter, setCostCenter] = useState(p?.costCenter ?? "");
  const [budget, setBudget] = useState(minorToInput(p?.budgetMinor));
  const [currency, setCurrency] = useState(p?.budgetCurrency ?? "USD");
  const [locationIds, setLocationIds] = useState<Id<"locations">[]>(
    () => current?.locations.map((l) => l.id) ?? [],
  );
  const [members, setMembers] = useState<MemberRow[]>(() =>
    (current?.members ?? []).map((m) => ({
      key: (m.userId ?? m.personId) as string,
      name: m.name,
      ...(m.userId ? { userId: m.userId } : m.personId ? { personId: m.personId } : {}),
    })),
  );
  const [addingMember, setAddingMember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function addMember(r: Recipient | null) {
    if (!r) return;
    const key = r.userId ?? r.personId;
    if (!key) return;
    setMembers((prev) => {
      if (prev.some((m) => m.key === key)) return prev;
      return [
        ...prev,
        {
          key,
          name: r.displayName,
          ...(r.userId
            ? { userId: r.userId as Id<"users"> }
            : { personId: r.personId as Id<"directoryPeople"> }),
        },
      ];
    });
    setAddingMember(false);
  }

  async function onSave() {
    setError(null);
    let budgetMinor: number | undefined;
    let budgetCurrency: string | undefined;
    if (budget.trim()) {
      const parsed = parseMoneyToMinor(budget);
      const cur = currency.trim().toUpperCase();
      if (parsed === null || parsed < 0 || cur.length !== 3) {
        setError("Enter a valid budget amount and 3-letter currency code.");
        return;
      }
      budgetMinor = parsed;
      budgetCurrency = cur;
    }

    setBusy(true);
    try {
      const payload = {
        name: name.trim(),
        code: code.trim() || undefined,
        description: description.trim() || undefined,
        status,
        ownerUserId: p?.ownerUserId ?? undefined,
        members: members.map((m) => (m.userId ? { userId: m.userId } : { personId: m.personId! })),
        startDay: startDate ? dayString(startDate) : undefined,
        dueDay: dueDate ? dayString(dueDate) : undefined,
        costCenter: costCenter.trim() || undefined,
        locationIds,
        budgetMinor,
        budgetCurrency,
        extraFields: p?.extraFields,
      };
      if (projectId) {
        await update({ projectId, ...payload });
        router.back();
      } else {
        const created = await create(payload);
        router.replace(routes.project(created.projectId));
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  const locationMap = new Map((allLocations.data?.locations ?? []).map((l) => [l.id, l.path ?? l.name]));

  return (
    <>
      <SheetHeader
        title={projectId ? "Edit project" : "New project"}
        confirm="Save"
        busy={busy}
        disabled={!name.trim()}
        onConfirm={() => void onSave()}
      />
      <FormScreen>
        <Section title="Project">
          <Field label="Name" placeholder="HQ Wi-Fi refresh" defaultValue={name} onChangeText={setName} />
          <Field
            label="Code"
            placeholder="Optional (e.g. WIFI-26)"
            defaultValue={code}
            autoCapitalize="characters"
            autoCorrect={false}
            onChangeText={setCode}
          />
          <Picker selectedValue={status} onValueChange={(v) => setStatus(v as ProjectStatus)}>
            {PROJECT_STATUSES.map((s) => (
              <Picker.Item key={s} label={`Status: ${PROJECT_STATUS_LABELS[s]}`} value={s} />
            ))}
          </Picker>
          <Field
            placeholder="Description (optional)"
            defaultValue={description}
            multiline
            numberOfLines={3}
            onChangeText={setDescription}
          />
        </Section>

        <Section title="Dates & budget">
          <DateRow title="Start date" value={startDate} onChange={setStartDate} />
          <DateRow title="Due date" value={dueDate} onChange={setDueDate} />
          <Field label="Cost center" placeholder="Optional" defaultValue={costCenter} onChangeText={setCostCenter} />
          {has("projectCosts") ? (
            <Row spacing={8} alignment="center">
              <Field
                label="Budget"
                placeholder="Optional"
                defaultValue={budget}
                keyboardType="decimal-pad"
                onChangeText={setBudget}
              />
              <Field
                placeholder="USD"
                defaultValue={currency}
                autoCapitalize="characters"
                maxLength={3}
                onChangeText={(t) => setCurrency(t.toUpperCase())}
              />
            </Row>
          ) : null}
        </Section>

        <Section title={`Locations (${locationIds.length})`}>
          {locationIds.map((locId) => (
            <NavRow
              key={locId}
              icon="location"
              title={locationMap.get(locId) ?? locId}
              value="Remove"
              onPress={() => setLocationIds((prev) => prev.filter((id) => id !== locId))}
            />
          ))}
          <LocationPicker
            value={null}
            noneLabel="Add a location…"
            onChange={(locId) => {
              if (!locId) return;
              const typed = locId as Id<"locations">;
              setLocationIds((prev) => (prev.includes(typed) ? prev : [...prev, typed]));
            }}
          />
          <SectionFooter>
            <Note>Tap a location above to remove it.</Note>
          </SectionFooter>
        </Section>

        <Section title={`Members (${members.length})`}>
          {members.map((m) => (
            <NavRow
              key={m.key}
              icon="person"
              title={m.name}
              value="Remove"
              onPress={() => setMembers((prev) => prev.filter((row) => row.key !== m.key))}
            />
          ))}
          {addingMember ? (
            <>
              <RecipientSearch selected={null} onSelect={addMember} />
              <ActionRow label="Cancel" onPress={() => setAddingMember(false)} />
            </>
          ) : (
            <ActionRow icon="add" label="Add project member" onPress={() => setAddingMember(true)} />
          )}
        </Section>

        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
