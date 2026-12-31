import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Picker, Row, Switch } from "@expo/ui";
import { useState } from "react";
import { Alert } from "react-native";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, EmptyState, ErrorNote, Field, FormScreen, Loading, Message, NavRow, Section } from "~/components/ui";
import { errorMessage, useLive, useMutation, useRun } from "~/lib/data";

export default function LifecycleTemplatesSheet() {
  const data = useLive(api.lifecycle.listTemplates, {});
  const saveTemplate = useMutation(api.lifecycle.saveTemplate);
  const archiveTemplate = useMutation(api.lifecycle.archiveTemplate);
  const { run } = useRun();

  const [editingId, setEditingId] = useState<Id<"lifecycleTemplates"> | "new" | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"onboarding" | "offboarding">("onboarding");
  const [autoStart, setAutoStart] = useState(false);
  const [steps, setSteps] = useState<string[]>([""]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (data.status === "loading" && !data.data) return <Loading />;
  if (data.status === "error") {
    return (
      <>
        <SheetHeader title="Checklist templates" cancelLabel="Close" />
        <Message icon="warning" title="Couldn't load templates" message={data.error} />
      </>
    );
  }

  const { templates, canManage } = data.data!;

  function startNew() {
    setEditingId("new");
    setName("");
    setKind("onboarding");
    setAutoStart(false);
    setSteps([""]);
    setError(null);
  }

  function startEdit(tpl: (typeof templates)[number]) {
    setEditingId(tpl.id);
    setName(tpl.name);
    setKind(tpl.kind);
    setAutoStart(tpl.autoStart);
    setSteps(tpl.steps.length ? tpl.steps.map((s) => s.title) : [""]);
    setError(null);
  }

  async function save() {
    const cleanSteps = steps.map((s) => s.trim()).filter(Boolean).map((title) => ({ title }));
    if (!name.trim() || cleanSteps.length === 0) {
      setError("Enter a template name and at least one step.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await saveTemplate({
        templateId: editingId === "new" || !editingId ? undefined : editingId,
        name: name.trim(),
        kind,
        autoStart,
        steps: cleanSteps,
      });
      setEditingId(null);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SheetHeader
        title={editingId ? (editingId === "new" ? "New template" : "Edit template") : "Checklist templates"}
        cancelLabel={editingId ? "Back" : "Close"}
        confirm={editingId ? "Save" : undefined}
        busy={busy}
        onConfirm={editingId ? () => void save() : undefined}
      />
      <FormScreen>
        {editingId ? (
          <>
            <Section title="Template">
              <Field label="Name" placeholder="e.g. Engineering onboarding" defaultValue={name} onChangeText={setName} />
              <Picker selectedValue={kind} onValueChange={(v) => setKind(v as "onboarding" | "offboarding")}>
                <Picker.Item label="Onboarding" value="onboarding" />
                <Picker.Item label="Offboarding" value="offboarding" />
              </Picker>
              <Switch label="Start automatically from directory sync" value={autoStart} onValueChange={setAutoStart} />
            </Section>
            <Section title="Steps">
              {steps.map((step, idx) => (
                <Row key={idx} spacing={8} alignment="center">
                  <Field
                    placeholder={`Step ${idx + 1}`}
                    defaultValue={step}
                    onChangeText={(text) => setSteps(steps.map((cur, i) => (i === idx ? text : cur)))}
                  />
                  {steps.length > 1 ? (
                    <ActionRow
                      icon="remove"
                      label=""
                      destructive
                      onPress={() => setSteps(steps.filter((_, i) => i !== idx))}
                    />
                  ) : null}
                </Row>
              ))}
              <ActionRow icon="add" label="Add step" onPress={() => setSteps([...steps, ""])} />
            </Section>
            <Section>
              <ActionRow label="Cancel editing" onPress={() => setEditingId(null)} />
            </Section>
            <ErrorNote message={error} />
          </>
        ) : (
          <>
            {canManage ? (
              <Section>
                <ActionRow icon="add" label="New checklist template" onPress={startNew} />
              </Section>
            ) : null}
            <Section title={`Templates (${templates.length})`}>
              {templates.length === 0 ? (
                <EmptyState icon="list" title="No templates yet" message="Create reusable task lists for new hires and departures." />
              ) : null}
              {templates.map((tpl) => (
                <NavRow
                  key={tpl.id}
                  icon={tpl.kind === "onboarding" ? "personCheck" : "signOut"}
                  title={tpl.name}
                  subtitle={[
                    tpl.kind === "onboarding" ? "Onboarding" : "Offboarding",
                    `${tpl.steps.length} steps`,
                    tpl.autoStart ? "Auto-start" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  onPress={
                    canManage
                      ? () =>
                          Alert.alert(tpl.name, `${tpl.steps.length} steps`, [
                            { text: "Edit", onPress: () => startEdit(tpl) },
                            {
                              text: "Archive",
                              style: "destructive",
                              onPress: () => void run(() => archiveTemplate({ templateId: tpl.id })),
                            },
                            { text: "Cancel", style: "cancel" },
                          ])
                      : undefined
                  }
                />
              ))}
            </Section>
          </>
        )}
      </FormScreen>
    </>
  );
}
