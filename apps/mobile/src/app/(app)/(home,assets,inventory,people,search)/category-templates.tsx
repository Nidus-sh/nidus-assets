import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  CATEGORY_KIND_LABELS,
  FIELD_TYPE_LABELS,
  TEMPLATE_GROUP_LABELS,
  TEMPLATE_GROUPS,
  templateFileJson,
  type CategoryKind,
  type FieldType,
  type TemplateDraft,
  type TemplateField,
} from "@itam/shared";
import * as DocumentPicker from "expo-document-picker";
import { File as ExpoFile } from "expo-file-system";
import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { Alert, Share } from "react-native";
import { HeaderButton } from "~/components/header";
import { PromptModal } from "~/components/prompt-modal";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, EmptyState, ErrorNote, FormScreen, InfoRow, Loading, Message, NavRow, Note, RouteError, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation, useRun } from "~/lib/data";
import { routes } from "~/lib/routes";
import { ScreenOptions, useListColumn } from "~/lib/wide";

export { RouteError as ErrorBoundary };

type SelectedTemplate =
  | { source: "builtin"; builtinKey: string; draft: TemplateDraft }
  | { source: "company"; templateId: Id<"categoryTemplates">; draft: TemplateDraft };

export default function CategoryTemplatesScreen() {
  const router = useRouter();
  const inColumn = Boolean(useListColumn());
  const { busy, run } = useRun();
  const list = useLive(api.categoryTemplates.list, {});
  const applyTemplate = useMutation(api.categoryTemplates.apply);
  const archiveTemplate = useMutation(api.categoryTemplates.archive);
  const importFile = useMutation(api.categoryTemplates.importFile);

  const [selected, setSelected] = useState<SelectedTemplate | null>(null);
  const [customNameOpen, setCustomNameOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const plan = useLive(
    api.categoryTemplates.applyPlan,
    selected
      ? selected.source === "builtin"
        ? { builtinKey: selected.builtinKey }
        : { templateId: selected.templateId }
      : "skip",
  );

  const canEdit = Boolean(list.data?.canEdit);

  async function onImportJson() {
    setError(null);
    setNotice(null);
    const picked = await DocumentPicker.getDocumentAsync({
      type: ["application/json", "text/plain"],
      copyToCacheDirectory: true,
    });
    if (picked.canceled || !picked.assets[0]) return;
    try {
      const text = await new ExpoFile(picked.assets[0].uri).text();
      await importFile({ json: text });
      setNotice("Template imported.");
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  async function doApply(opts?: { name?: string; mergeIntoCategoryId?: Id<"categories"> }) {
    if (!selected) return;
    setError(null);
    setNotice(null);
    await run(async () => {
      const res = await applyTemplate({
        ...(selected.source === "builtin"
          ? { builtinKey: selected.builtinKey }
          : { templateId: selected.templateId }),
        ...(opts?.name ? { name: opts.name } : {}),
        ...(opts?.mergeIntoCategoryId ? { mergeIntoCategoryId: opts.mergeIntoCategoryId } : {}),
      });
      setSelected(null);
      router.push(routes.category(res.categoryId));
    });
  }

  function renderFieldsSummary(fields: readonly TemplateField[]) {
    if (fields.length === 0) return "No fields";
    return `${fields.length} field${fields.length === 1 ? "" : "s"}: ${fields
      .slice(0, 4)
      .map((f) => f.label)
      .join(", ")}${fields.length > 4 ? "…" : ""}`;
  }

  return (
    <>
      <ScreenOptions
        options={{ title: "Category templates" }}
        columnRight={
          canEdit
            ? () => (
                <HeaderButton
                  icon="add"
                  label="New template"
                  onPress={() => router.push(routes.categoryTemplateForm())}
                />
              )
            : undefined
        }
      />
      {!inColumn && canEdit ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon={toolbarIcons.add()}
            accessibilityLabel="New template"
            onPress={() => router.push(routes.categoryTemplateForm())}
          />
        </Stack.Toolbar>
      ) : null}

      {list.status === "loading" && !list.data ? (
        <Loading />
      ) : list.status === "error" ? (
        <Message icon="warning" title="Couldn't load templates" message={list.error} />
      ) : (
        <FormScreen>
          {notice ? (
            <Section>
              <SectionFooter>
                <Note>{notice}</Note>
              </SectionFooter>
            </Section>
          ) : null}
          <ErrorNote message={error} />

          {canEdit ? (
            <Section>
              <ActionRow
                icon="add"
                label="Create company template"
                onPress={() => router.push(routes.categoryTemplateForm())}
              />
              <ActionRow icon="upload" label="Import template JSON" onPress={() => void onImportJson()} />
            </Section>
          ) : null}

          {selected ? (
            <Section title={`Selected · ${selected.draft.name}`}>
              <InfoRow label="Holds" value={CATEGORY_KIND_LABELS[selected.draft.kind as CategoryKind]} />
              {selected.draft.depreciationMonths ? (
                <InfoRow label="Depreciation" value={`${selected.draft.depreciationMonths} months`} />
              ) : null}
              {selected.draft.description ? (
                <InfoRow label="Description" value={selected.draft.description} />
              ) : null}
              {selected.draft.fields.map((f) => (
                <InfoRow
                  key={f.key}
                  label={`${f.label}${f.required ? " *" : ""}`}
                  value={FIELD_TYPE_LABELS[f.fieldType as FieldType]}
                />
              ))}
              {plan.data?.existing ? (
                <>
                  <ActionRow
                    icon="check"
                    disabled={busy}
                    label={
                      plan.data.missingFields.length > 0
                        ? `Add ${plan.data.missingFields.length} missing field${plan.data.missingFields.length === 1 ? "" : "s"} to “${plan.data.existing.name}”`
                        : `Open existing “${plan.data.existing.name}” (all fields present)`
                    }
                    onPress={() =>
                      plan.data!.missingFields.length > 0
                        ? void doApply({ mergeIntoCategoryId: plan.data!.existing!.id })
                        : router.push(routes.category(plan.data!.existing!.id))
                    }
                  />
                  <ActionRow
                    icon="add"
                    disabled={busy}
                    label="Create under a different name…"
                    onPress={() => setCustomNameOpen(true)}
                  />
                </>
              ) : (
                <>
                  <ActionRow
                    icon="check"
                    disabled={busy}
                    label={`Create “${selected.draft.name}” category`}
                    onPress={() => void doApply()}
                  />
                  <ActionRow
                    icon="edit"
                    disabled={busy}
                    label="Create with custom name…"
                    onPress={() => setCustomNameOpen(true)}
                  />
                </>
              )}
              <ActionRow
                icon="share"
                label="Share template JSON"
                onPress={() =>
                  void Share.share({
                    title: `${selected.draft.name}.json`,
                    message: templateFileJson(selected.draft),
                  })
                }
              />
              {selected.source === "company" && canEdit ? (
                <>
                  <ActionRow
                    icon="edit"
                    label="Edit template"
                    onPress={() => router.push(routes.categoryTemplateForm(selected.templateId))}
                  />
                  <ActionRow
                    icon="trash"
                    destructive
                    label="Delete template"
                    onPress={() =>
                      Alert.alert(`Delete ${selected.draft.name}?`, "Categories created from it are unaffected.", [
                        { text: "Cancel", style: "cancel" },
                        {
                          text: "Delete",
                          style: "destructive",
                          onPress: () =>
                            void run(async () => {
                              await archiveTemplate({ templateId: selected.templateId });
                              setSelected(null);
                            }),
                        },
                      ])
                    }
                  />
                </>
              ) : null}
              <ActionRow label="Close preview" onPress={() => setSelected(null)} />
            </Section>
          ) : null}

          <Section title={`Company templates (${list.data.company.length})`}>
            {list.data.company.length === 0 ? (
              <EmptyState
                icon="category"
                title="No company templates"
                message="Save any category as a template, import a template file, or create one above."
              />
            ) : null}
            {list.data.company.map((tpl) => (
              <NavRow
                key={tpl.id}
                icon="category"
                title={tpl.name}
                subtitle={[tpl.description, renderFieldsSummary(tpl.fields)].filter(Boolean).join(" · ")}
                value={CATEGORY_KIND_LABELS[tpl.kind as CategoryKind]}
                onPress={() =>
                  setSelected({
                    source: "company",
                    templateId: tpl.id,
                    draft: {
                      name: tpl.name,
                      description: tpl.description,
                      kind: tpl.kind as CategoryKind,
                      depreciationMonths: tpl.depreciationMonths,
                      fields: tpl.fields as TemplateField[],
                    },
                  })
                }
              />
            ))}
          </Section>

          {TEMPLATE_GROUPS.map((group) => {
            const items = list.data.builtins.filter((b) => b.group === group);
            if (items.length === 0) return null;
            return (
              <Section key={group} title={TEMPLATE_GROUP_LABELS[group]}>
                {items.map((tpl) => (
                  <NavRow
                    key={tpl.key}
                    icon="category"
                    title={tpl.name}
                    subtitle={[tpl.description, renderFieldsSummary(tpl.fields)].filter(Boolean).join(" · ")}
                    value={CATEGORY_KIND_LABELS[tpl.kind]}
                    onPress={() =>
                      setSelected({
                        source: "builtin",
                        builtinKey: tpl.key,
                        draft: {
                          name: tpl.name,
                          description: tpl.description,
                          kind: tpl.kind,
                          depreciationMonths: tpl.depreciationMonths ?? null,
                          fields: [...tpl.fields],
                        },
                      })
                    }
                  />
                ))}
              </Section>
            );
          })}
        </FormScreen>
      )}

      <PromptModal
        visible={customNameOpen}
        title="Category name"
        message="Create a new category from this template under a custom name."
        defaultValue={selected?.draft.name ?? ""}
        placeholder="Category name"
        confirmLabel="Create"
        onCancel={() => setCustomNameOpen(false)}
        onConfirm={(val) => {
          setCustomNameOpen(false);
          if (val.trim()) void doApply({ name: val.trim() });
        }}
      />
    </>
  );
}
