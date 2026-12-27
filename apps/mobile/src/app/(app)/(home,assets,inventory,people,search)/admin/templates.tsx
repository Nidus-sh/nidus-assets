import { api } from "@itam/convex/api";
import {
  DEFAULT_HANDOFF_TEMPLATES,
  HANDOFF_PLACEHOLDER_INFO,
  HANDOFF_TEMPLATE_KINDS,
  HANDOFF_TEMPLATE_META,
  validateHandoffTemplate,
  type EmailHandoffTemplateFields,
  type HandoffPlaceholderKey,
  type HandoffTemplateKind,
  type PrintableReceiptTemplateFields,
} from "@itam/shared";
import { Picker, RNHostView, Row, Text as UIText } from "@expo/ui";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, Text, View } from "react-native";
import {
  ActionRow,
  ErrorNote,
  Field,
  FormScreen,
  InfoRow,
  Loading,
  Message,
  Note,
  Pill,
  RouteError,
  Section,
  SectionFooter,
} from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { formatDateTime } from "~/lib/format";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary };

type DraftState = {
  subject: string;
  heading: string;
  body: string;
  title: string;
  intro: string;
  statement: string;
  footer: string;
};

function draftFor(kind: HandoffTemplateKind, fields: EmailHandoffTemplateFields | PrintableReceiptTemplateFields): DraftState {
  if (kind === "printable_receipt") {
    const p = fields as PrintableReceiptTemplateFields;
    return { subject: "", heading: "", body: "", title: p.title, intro: p.intro, statement: p.statement, footer: p.footer };
  }
  const e = fields as EmailHandoffTemplateFields;
  return { subject: e.subject, heading: e.heading, body: e.body, title: "", intro: "", statement: "", footer: e.footer };
}

export default function AdminTemplatesScreen() {
  const { can } = useSession();
  const theme = useTheme();
  const canAdmin = can("admin.access");
  const data = useLive(api.handoffTemplates.list, canAdmin ? {} : "skip");
  const save = useMutation(api.handoffTemplates.save);
  const reset = useMutation(api.handoffTemplates.reset);
  const resetAll = useMutation(api.handoffTemplates.resetAll);

  const [kind, setKind] = useState<HandoffTemplateKind>("checkout_email");
  const [draft, setDraft] = useState<DraftState>(() => draftFor("checkout_email", DEFAULT_HANDOFF_TEMPLATES.checkout_email));
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const current = data.data?.templates.find((entry) => entry.kind === kind) ?? null;
  const currentFieldsJson = current ? JSON.stringify(current.fields) : null;

  useEffect(() => {
    if (!current) return;
    setDraft(draftFor(current.kind, current.fields));
    setFormKey((k) => k + 1);
    setError(null);
  }, [kind, current?.updatedAt, currentFieldsJson]);

  const isPrintable = kind === "printable_receipt";
  const payload = isPrintable
    ? { kind, title: draft.title, intro: draft.intro, statement: draft.statement, footer: draft.footer }
    : { kind, subject: draft.subject, heading: draft.heading, body: draft.body, footer: draft.footer };

  const validation = validateHandoffTemplate(kind, payload);
  const preview = useLive(api.handoffTemplates.preview, canAdmin && current ? payload : "skip");

  if (!canAdmin) {
    return (
      <>
        <Stack.Screen options={{ title: "Templates" }} />
        <Message icon="lock" title="Admin access required" message="Only company administrators can edit handoff templates." />
      </>
    );
  }
  if (data.status === "loading") return <Loading />;
  if (data.status === "error") return <Message icon="warning" title="Couldn't load templates" message={data.error} />;
  if (!data.data || !current) return <Loading />;

  const meta = HANDOFF_TEMPLATE_META[kind];
  const customCount = data.data.templates.filter((entry) => entry.isCustom).length;

  async function act(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(ok);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  function appendPlaceholder(key: HandoffPlaceholderKey) {
    const token = HANDOFF_PLACEHOLDER_INFO[key].token;
    setDraft((prev) => {
      const target = isPrintable ? "statement" : "body";
      const sep = prev[target] && !prev[target].endsWith(" ") && !prev[target].endsWith("\n") ? " " : "";
      return { ...prev, [target]: `${prev[target]}${sep}${token}` };
    });
    setFormKey((k) => k + 1);
  }

  function confirmReset() {
    Alert.alert(`Reset ${meta.label.toLowerCase()}?`, "Restores the default Nidus wording for this template.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Reset",
        style: "destructive",
        onPress: () =>
          void act(async () => {
            await reset({ kind });
            setDraft(draftFor(kind, DEFAULT_HANDOFF_TEMPLATES[kind]));
            setFormKey((k) => k + 1);
          }, `${meta.label} reset to default.`),
      },
    ]);
  }

  function confirmResetAll() {
    Alert.alert(
      "Reset all templates?",
      `All ${customCount} customized template${customCount === 1 ? "" : "s"} will return to the Nidus defaults.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reset all",
          style: "destructive",
          onPress: () =>
            void act(async () => {
              await resetAll({});
              setDraft(draftFor(kind, DEFAULT_HANDOFF_TEMPLATES[kind]));
              setFormKey((k) => k + 1);
            }, "All templates reset to defaults."),
        },
      ],
    );
  }

  return (
    <>
      <Stack.Screen options={{ title: "Templates" }} />
      <FormScreen>
        {notice ? (
          <Section>
            <SectionFooter>
              <Note>{notice}</Note>
            </SectionFooter>
          </Section>
        ) : null}
        <ErrorNote message={error ?? (!validation.ok ? validation.error : null)} />

        <Section title="Template">
          <Picker
            selectedValue={kind}
            onValueChange={(value) => {
              setKind(value as HandoffTemplateKind);
              setNotice(null);
            }}
          >
            {HANDOFF_TEMPLATE_KINDS.map((entryKind) => {
              const entry = data.data!.templates.find((row) => row.kind === entryKind);
              const label = HANDOFF_TEMPLATE_META[entryKind].label;
              return (
                <Picker.Item
                  key={entryKind}
                  label={entry?.isCustom ? `${label} (Custom)` : label}
                  value={entryKind}
                />
              );
            })}
          </Picker>
          <Row spacing={8} alignment="center">
            <Pill label={current.isCustom ? "Custom" : "Default"} color={current.isCustom ? theme.tint : theme.secondaryText} />
            {current.isCustom && current.updatedAt ? (
              <UIText textStyle={{ fontSize: 13, color: theme.secondaryText }}>
                {`Updated ${formatDateTime(current.updatedAt)}`}
              </UIText>
            ) : null}
          </Row>
          <SectionFooter>
            <Note>{meta.description}</Note>
          </SectionFooter>
        </Section>

        <Section title="Placeholders">
          <RNHostView matchContents>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 4 }}>
              {meta.placeholders.map((key) => {
                const info = HANDOFF_PLACEHOLDER_INFO[key];
                return (
                  <Pressable
                    key={key}
                    accessibilityRole="button"
                    accessibilityLabel={`Insert ${info.label}`}
                    onPress={() => appendPlaceholder(key)}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderRadius: 8,
                      backgroundColor: theme.fill,
                    }}
                  >
                    <Text style={{ color: theme.text, fontSize: 13, fontFamily: "Menlo" }}>{info.token}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </RNHostView>
          <SectionFooter>
            <Note>{`Tap a placeholder to append it to ${isPrintable ? "the acceptance statement" : "the email body"}.`}</Note>
          </SectionFooter>
        </Section>

        <Section title="Wording">
          {isPrintable ? (
            <>
              <Field
                key={`title-${formKey}`}
                label="Document title"
                defaultValue={draft.title}
                onChangeText={(value) => setDraft((prev) => ({ ...prev, title: value }))}
              />
              <Field
                key={`intro-${formKey}`}
                label="Intro line (optional)"
                multiline
                defaultValue={draft.intro}
                onChangeText={(value) => setDraft((prev) => ({ ...prev, intro: value }))}
              />
              <Field
                key={`statement-${formKey}`}
                label="Acceptance statement"
                multiline
                defaultValue={draft.statement}
                onChangeText={(value) => setDraft((prev) => ({ ...prev, statement: value }))}
              />
              <Field
                key={`footer-${formKey}`}
                label="Footer note (optional)"
                multiline
                defaultValue={draft.footer}
                onChangeText={(value) => setDraft((prev) => ({ ...prev, footer: value }))}
              />
            </>
          ) : (
            <>
              <Field
                key={`subject-${formKey}`}
                label="Subject"
                defaultValue={draft.subject}
                onChangeText={(value) => setDraft((prev) => ({ ...prev, subject: value }))}
              />
              <Field
                key={`heading-${formKey}`}
                label="Heading"
                defaultValue={draft.heading}
                onChangeText={(value) => setDraft((prev) => ({ ...prev, heading: value }))}
              />
              <Field
                key={`body-${formKey}`}
                label="Body"
                multiline
                defaultValue={draft.body}
                onChangeText={(value) => setDraft((prev) => ({ ...prev, body: value }))}
              />
              <Field
                key={`footer-${formKey}`}
                label="Note box (optional)"
                multiline
                defaultValue={draft.footer}
                onChangeText={(value) => setDraft((prev) => ({ ...prev, footer: value }))}
              />
            </>
          )}
          <ActionRow
            icon="check"
            label={busy ? "Saving…" : "Save template"}
            disabled={busy || !validation.ok}
            onPress={() =>
              void act(async () => {
                const res = await save(payload);
                return res;
              }, `${meta.label} saved.`)
            }
          />
          {current.isCustom ? (
            <ActionRow icon="undo" label="Reset to default" destructive disabled={busy} onPress={confirmReset} />
          ) : null}
        </Section>

        <Section title="Preview">
          {preview.data ? (
            <>
              <InfoRow label={isPrintable ? "Title" : "Subject"} value={preview.data.subject} />
              <RNHostView matchContents>
                <View style={{ paddingVertical: 6 }}>
                  <Text style={{ color: theme.text, fontSize: 14, lineHeight: 20 }}>{preview.data.text}</Text>
                </View>
              </RNHostView>
            </>
          ) : (
            <Note>Loading preview…</Note>
          )}
          <SectionFooter>
            <Note>Rendered with sample equipment and your company name.</Note>
          </SectionFooter>
        </Section>

        {customCount > 0 ? (
          <Section>
            <ActionRow
              icon="undo"
              label={`Reset all templates (${customCount})`}
              destructive
              disabled={busy}
              onPress={confirmResetAll}
            />
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
