import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { CATEGORY_KIND_LABELS, type CategoryKind, FIELD_TYPE_LABELS, type FieldType } from "@itam/shared";
import { Text } from "@expo/ui";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { PromptModal } from "~/components/prompt-modal";
import { RecordFieldsSection } from "~/components/record-fields";
import { toolbarIcons } from "~/components/toolbar";
import { FormScreen, InfoRow, Loading, Message, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function CategoryDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const categoryId = id as Id<"categories">;
  const router = useRouter();
  const theme = useTheme();
  const { can } = useSession();
  const { run } = useRun();
  const category = useLive(api.categories.get, { categoryId });
  const archive = useMutation(api.categories.archive);
  const archiveField = useMutation(api.categories.archiveField);
  const saveFromCategory = useMutation(api.categoryTemplates.saveFromCategory);
  const [saveTplOpen, setSaveTplOpen] = useState(false);
  if (category.status === "loading") return <Loading />;
  if (category.status === "error") return <Message icon="warning" title="Couldn't load" message={category.error} />;
  const c = category.data;
  const fields = c.fields.filter((field) => !field.isArchived);
  const canEdit = can("assets.write") || can("inventory.write");
  return (
    <>
      <Stack.Screen options={{ title: c.name, headerLargeTitle: false }} />
      {canEdit ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon={toolbarIcons.more()} accessibilityLabel="More">
            <Stack.Toolbar.MenuAction icon={toolbarIcons.edit()} onPress={() => router.push({ pathname: "/category-form", params: { id: categoryId } })}>
              Edit
            </Stack.Toolbar.MenuAction>
            {can("assets.write") ? (
              <Stack.Toolbar.MenuAction icon={toolbarIcons.add()} onPress={() => router.push({ pathname: "/field-form", params: { categoryId } })}>
                Add field
              </Stack.Toolbar.MenuAction>
            ) : null}
            {can("assets.write") ? (
              <Stack.Toolbar.MenuAction onPress={() => setSaveTplOpen(true)}>
                Save as template
              </Stack.Toolbar.MenuAction>
            ) : null}
            {!c.isArchived ? (
              <Stack.Toolbar.MenuAction
                icon={toolbarIcons.archive()}
                destructive
                onPress={() =>
                  Alert.alert(`Archive ${c.name}?`, undefined, [
                    { text: "Cancel", style: "cancel" },
                    {
                      text: "Archive",
                      style: "destructive",
                      onPress: () =>
                        void run(async () => {
                          await archive({ categoryId });
                          router.back();
                        }),
                    },
                  ])
                }
              >
                Archive
              </Stack.Toolbar.MenuAction>
            ) : null}
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}
      <FormScreen>
        <Section>
          <InfoRow label="Holds" value={CATEGORY_KIND_LABELS[c.kind as CategoryKind] ?? c.kind} />
          {c.description?.trim() ? <Text textStyle={{ color: theme.text }}>{c.description}</Text> : null}
          {c.isArchived ? <InfoRow label="Archived" value="" /> : null}
        </Section>
        <Section title="Fields">
          {fields.length === 0 ? <InfoRow label="No category fields" value="" /> : null}
          {fields.map((field) => (
            <NavRow
              key={field.id}
              title={`${field.label}${field.required ? " · required" : ""}`}
              subtitle={field.key + (field.allowedValues.length ? ` · ${field.allowedValues.join(", ")}` : "")}
              value={FIELD_TYPE_LABELS[field.fieldType as FieldType] ?? field.fieldType}
              onPress={
                can("assets.write")
                  ? () =>
                      Alert.alert(`Archive ${field.label}?`, "Assets keep their values; the field leaves the form.", [
                        { text: "Cancel", style: "cancel" },
                        { text: "Archive", style: "destructive", onPress: () => void run(() => archiveField({ fieldId: field.id })) },
                      ])
                  : undefined
              }
            />
          ))}
          <SectionFooter>
            <Note>Every asset in this category fills these in. Tap a field to archive it.</Note>
          </SectionFooter>
        </Section>
        <RecordFieldsSection kind="categories" id={categoryId} />
      </FormScreen>
      <PromptModal
        visible={saveTplOpen}
        title="Save as template"
        message="Save this category and its active fields as a reusable company template."
        defaultValue={c.name}
        placeholder="Template name"
        confirmLabel="Save"
        onCancel={() => setSaveTplOpen(false)}
        onConfirm={(val) => {
          setSaveTplOpen(false);
          void run(async () => {
            await saveFromCategory({ categoryId, name: val.trim() || c.name });
            router.push(routes.categoryTemplates);
          });
        }}
      />
    </>
  );
}
