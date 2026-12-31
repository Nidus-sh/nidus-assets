import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Picker } from "@expo/ui";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { DateRow } from "~/components/date-row";
import { type Recipient, RecipientSearch } from "~/components/pickers";
import { SheetHeader } from "~/components/sheet";
import { ErrorNote, FormScreen, InfoRow, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { dayString } from "~/lib/format";
import { routes } from "~/lib/routes";

export default function LifecycleStartSheet() {
  const params = useLocalSearchParams<{
    personId?: string;
    personName?: string;
    kind?: "onboarding" | "offboarding";
  }>();
  const router = useRouter();
  const templates = useLive(api.lifecycle.listTemplates, {});
  const start = useMutation(api.lifecycle.start);

  const [kind, setKind] = useState<"onboarding" | "offboarding">(
    params.kind === "offboarding" ? "offboarding" : "onboarding",
  );
  const [recipient, setRecipient] = useState<Recipient | null>(
    params.personId
      ? {
          key: `p:${params.personId}`,
          userId: null,
          personId: params.personId,
          displayName: params.personName ?? "Selected person",
          email: null,
          detail: null,
          directoryOnly: true,
        }
      : null,
  );
  const [templateId, setTemplateId] = useState("");
  const [dueDate, setDueDate] = useState<Date | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const matchingTemplates = (templates.data?.templates ?? []).filter((t) => t.kind === kind);
  const personId = params.personId ?? recipient?.personId ?? null;
  const ready = Boolean(personId) && !busy;

  async function submit() {
    if (!personId) {
      setError("Choose a directory person first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await start({
        personId: personId as Id<"directoryPeople">,
        kind,
        templateId: (templateId || undefined) as Id<"lifecycleTemplates"> | undefined,
        dueDay: dueDate ? dayString(dueDate) : undefined,
      });
      router.replace(routes.lifecycleDetail(created.checklistId));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SheetHeader
        title="Start checklist"
        confirm="Start"
        disabled={!ready}
        busy={busy}
        onConfirm={() => void submit()}
      />
      <FormScreen>
        <Section title="Person">
          {params.personId ? (
            <InfoRow label="Person" value={params.personName ?? params.personId} />
          ) : (
            <>
              <RecipientSearch selected={recipient} onSelect={setRecipient} />
              {recipient && !recipient.personId ? (
                <SectionFooter>
                  <Note tone="danger">Checklists attach to synced directory people. Choose a person present in your directory.</Note>
                </SectionFooter>
              ) : null}
            </>
          )}
        </Section>

        <Section title="Checklist">
          <Picker
            selectedValue={kind}
            onValueChange={(v) => {
              setKind(v as "onboarding" | "offboarding");
              setTemplateId("");
            }}
          >
            <Picker.Item label="Onboarding (new hire)" value="onboarding" />
            <Picker.Item label="Offboarding (departure)" value="offboarding" />
          </Picker>
          {matchingTemplates.length > 0 ? (
            <Picker selectedValue={templateId} onValueChange={(v) => setTemplateId(String(v))}>
              <Picker.Item label="Template: Default steps" value="" />
              {matchingTemplates.map((t) => (
                <Picker.Item key={t.id} label={`Template: ${t.name} (${t.steps.length} steps)`} value={t.id} />
              ))}
            </Picker>
          ) : null}
          <DateRow title="Due date" value={dueDate} onChange={setDueDate} />
        </Section>

        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
