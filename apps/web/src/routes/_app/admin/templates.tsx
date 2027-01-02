import { api } from "@itam/convex/api";
import {
  DEFAULT_HANDOFF_TEMPLATES,
  EXTENDED_LABEL_SIZE_IDS,
  EXTENDED_LABEL_SIZES,
  HANDOFF_PLACEHOLDER_INFO,
  HANDOFF_TEMPLATE_KINDS,
  HANDOFF_TEMPLATE_LIMITS,
  HANDOFF_TEMPLATE_META,
  LABEL_BARCODE_KIND_LABELS,
  LABEL_BARCODE_KINDS,
  LABEL_FOOTER_MAX,
  readConvexError,
  validateHandoffTemplate,
  type EmailHandoffTemplateFields,
  type ExtendedLabelSizeId,
  type HandoffPlaceholderKey,
  type HandoffTemplateKind,
  type LabelBarcodeKind,
  type PrintableReceiptTemplateFields,
} from "@itam/shared";
import { CheckField } from "~/components/check-field";
import { OptionSelect } from "~/components/option-select";
import { LabelPreview } from "~/components/print-label";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { FileText, Mail, Printer, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useMyAccess } from "~/components/access-gate";
import { PageSkeleton } from "~/components/loading";
import { formatWhen, Page } from "~/components/page-kit";
import { SettingsActions, SettingsSection } from "~/components/settings-section";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { useDebounced } from "~/lib/use-debounced";
import { Textarea } from "~/components/ui/textarea";
import { printHtmlDocument } from "~/lib/print-html";
import { cn } from "~/lib/utils";

export const Route = createFileRoute("/_app/admin/templates")({
  head: () => ({ meta: [{ title: "Templates · Nidus" }] }),
  component: TemplatesPage,
});

type LoadedTemplates = NonNullable<FunctionReturnType<typeof api.handoffTemplates.list>>;
type TemplateRow = LoadedTemplates["templates"][number];

function TemplatesPage() {
  const access = useMyAccess();
  const data = useQuery(
    api.handoffTemplates.list,
    access?.permissions.includes("admin.access") ? {} : "skip",
  );
  const resetAll = useMutation(api.handoffTemplates.resetAll);
  const [selectedKind, setSelectedKind] = useState<HandoffTemplateKind>("checkout_email");
  const [resettingAll, setResettingAll] = useState(false);
  const tabRefs = useRef<Partial<Record<HandoffTemplateKind, HTMLButtonElement | null>>>({});

  if (access === undefined || (access.permissions.includes("admin.access") && data === undefined)) {
    return (
      <Page>
        <PageSkeleton variant="settings" label="Loading templates…" />
      </Page>
    );
  }
  if (!access?.company || !access.permissions.includes("admin.access")) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>Editing templates requires the Admin role.</AlertDescription>
      </Alert>
    );
  }
  if (!data) return null;

  const current = data.templates.find((entry) => entry.kind === selectedKind) ?? data.templates[0];
  const customCount = data.templates.filter((entry) => entry.isCustom).length;

  return (
    <Page>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex flex-wrap gap-1.5"
          role="tablist"
          aria-label="Template type"
          onKeyDown={(event) => {
            const index = HANDOFF_TEMPLATE_KINDS.indexOf(selectedKind);
            if (index === -1) return;
            let nextIndex: number | null = null;
            if (event.key === "ArrowRight") nextIndex = (index + 1) % HANDOFF_TEMPLATE_KINDS.length;
            else if (event.key === "ArrowLeft")
              nextIndex = (index - 1 + HANDOFF_TEMPLATE_KINDS.length) % HANDOFF_TEMPLATE_KINDS.length;
            else if (event.key === "Home") nextIndex = 0;
            else if (event.key === "End") nextIndex = HANDOFF_TEMPLATE_KINDS.length - 1;
            if (nextIndex === null) return;
            event.preventDefault();
            const nextKind = HANDOFF_TEMPLATE_KINDS[nextIndex]!;
            setSelectedKind(nextKind);
            tabRefs.current[nextKind]?.focus();
          }}
        >
          {HANDOFF_TEMPLATE_KINDS.map((kind) => {
            const meta = HANDOFF_TEMPLATE_META[kind];
            const row = data.templates.find((entry) => entry.kind === kind);
            const active = kind === selectedKind;
            const Icon = meta.category === "printout" ? FileText : Mail;
            return (
              <Button
                key={kind}
                ref={(el) => {
                  tabRefs.current[kind] = el;
                }}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                variant={active ? "secondary" : "outline"}
                size="sm"
                className={cn("gap-1.5", active && "font-semibold")}
                onClick={() => setSelectedKind(kind)}
              >
                <Icon className="size-3.5" aria-hidden />
                <span>{meta.shortLabel}</span>
                {row?.isCustom ? (
                  <span className="ml-0.5 size-1.5 rounded-full bg-primary" aria-label="Customized" />
                ) : null}
              </Button>
            );
          })}
        </div>

        {customCount > 0 ? (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant="outline" size="sm" disabled={resettingAll}>
                <RotateCcw className="size-3.5" aria-hidden />
                Reset all to defaults ({customCount})
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Reset every template to Nidus defaults?</AlertDialogTitle>
                <AlertDialogDescription>
                  All {customCount} customized template{customCount === 1 ? "" : "s"} will return to the default wording.
                  Receipts already created keep the wording they were issued with.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    setResettingAll(true);
                    void resetAll({})
                      .then(() => toast.success("All templates reset to defaults"))
                      .catch((error: unknown) => toast.error(readConvexError(error, "Could not reset templates.")))
                      .finally(() => setResettingAll(false));
                  }}
                >
                  Reset all
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        ) : null}
      </div>

      {current ? (
        <TemplateEditor
          key={`${current.kind}:${current.updatedAt ?? "default"}:${JSON.stringify(current.fields)}`}
          row={current}
        />
      ) : null}
      <div className="grid gap-6">
        <LabelTemplateSettingsCard />
      </div>
    </Page>
  );
}

function LabelTemplateSettingsCard() {
  const settings = useQuery(api.labelSettings.get, {});
  const save = useMutation(api.labelSettings.save);
  const reset = useMutation(api.labelSettings.reset);

  const [defaultSizeId, setDefaultSizeId] = useState<ExtendedLabelSizeId>("30334");
  const [barcodeKind, setBarcodeKind] = useState<LabelBarcodeKind>("qr");
  const [showTag, setShowTag] = useState(false);
  const [showName, setShowName] = useState(true);
  const [showSerial, setShowSerial] = useState(false);
  const [showModel, setShowModel] = useState(false);
  const [showCompany, setShowCompany] = useState(false);
  const [footerText, setFooterText] = useState("");
  const [hydrated, setHydrated] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!settings || hydrated) return;
    setDefaultSizeId(settings.defaultSizeId);
    setBarcodeKind(settings.barcodeKind);
    setShowTag(settings.showTag);
    setShowName(settings.showName);
    setShowSerial(settings.showSerial);
    setShowModel(settings.showModel);
    setShowCompany(settings.showCompany);
    setFooterText(settings.footerText);
    setHydrated(true);
  }, [settings, hydrated]);

  if (!settings) return null;

  const previewTemplate = {
    defaultSizeId,
    barcodeKind,
    showTag,
    showName,
    showSerial,
    showModel,
    showCompany,
    footerText,
  };

  return (
    <SettingsSection
      card
      title="Asset & stock label template"
      description="Default printer stock (DYMO, Zebra ZPL, Brother QL, Avery Letter sheets), barcode format, and printed fields for every label."
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await save({
                defaultSizeId,
                barcodeKind,
                showTag,
                showName,
                showSerial,
                showModel,
                showCompany,
                footerText: footerText.trim() || undefined,
              });
              toast.success("Label template saved.");
            } catch (error) {
              toast.error(readConvexError(error, "Could not save label template."));
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="lbl-size">Default label stock</FieldLabel>
              <OptionSelect
                id="lbl-size"
                value={defaultSizeId}
                onValueChange={(v) => setDefaultSizeId(v as ExtendedLabelSizeId)}
                options={EXTENDED_LABEL_SIZE_IDS.map((id) => ({
                  value: id,
                  label: `${EXTENDED_LABEL_SIZES[id].name} — ${EXTENDED_LABEL_SIZES[id].nominal}`,
                }))}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="lbl-barcode">Barcode format</FieldLabel>
              <OptionSelect
                id="lbl-barcode"
                value={barcodeKind}
                onValueChange={(v) => setBarcodeKind(v as LabelBarcodeKind)}
                options={LABEL_BARCODE_KINDS.map((k) => ({ value: k, label: LABEL_BARCODE_KIND_LABELS[k] }))}
              />
            </Field>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <CheckField id="lbl-tag" label="Asset tag / code" checked={showTag} onCheckedChange={setShowTag} />
            <CheckField id="lbl-name" label="Item name" checked={showName} onCheckedChange={setShowName} />
            <CheckField id="lbl-model" label="Make / model" checked={showModel} onCheckedChange={setShowModel} />
            <CheckField id="lbl-serial" label="Serial number" checked={showSerial} onCheckedChange={setShowSerial} />
            <CheckField id="lbl-company" label="Company name" checked={showCompany} onCheckedChange={setShowCompany} />
          </div>
          <Field>
            <FieldLabel htmlFor="lbl-footer">Footer text (optional)</FieldLabel>
            <Input
              id="lbl-footer"
              maxLength={LABEL_FOOTER_MAX}
              placeholder="If found, return to IT · help@company.com"
              value={footerText}
              onChange={(e) => setFooterText(e.target.value)}
            />
          </Field>
          <SettingsActions>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save label template"}
            </Button>
            {settings.isCustom ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await reset({});
                    setHydrated(false);
                    toast.success("Label template reset to default.");
                  } catch (error) {
                    toast.error(readConvexError(error, "Could not reset label template."));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <RotateCcw className="size-3.5" />
                Reset to default
              </Button>
            ) : null}
          </SettingsActions>
        </form>
        <div className="flex flex-col items-center justify-center rounded-lg border bg-muted/20 p-4">
          <LabelPreview
            label={{
              payload: "LAP-0142",
              code: "LAP-0142",
              name: "MacBook Pro 14",
              model: "Apple MacBook Pro M4",
              serial: "C02ZN1ABMD6R",
            }}
            sizeId={defaultSizeId}
            copies={1}
            template={previewTemplate}
            companyName={settings.companyName}
          />
        </div>
      </div>
    </SettingsSection>
  );
}

type DraftState = {
  subject: string;
  heading: string;
  body: string;
  title: string;
  intro: string;
  statement: string;
  footer: string;
};

type EditableFieldKey = keyof DraftState;

function draftFromRow(row: TemplateRow): DraftState {
  if (row.kind === "printable_receipt") {
    const fields = row.fields as PrintableReceiptTemplateFields;
    return {
      subject: "",
      heading: "",
      body: "",
      title: fields.title,
      intro: fields.intro,
      statement: fields.statement,
      footer: fields.footer,
    };
  }
  const fields = row.fields as EmailHandoffTemplateFields;
  return {
    subject: fields.subject,
    heading: fields.heading,
    body: fields.body,
    title: "",
    intro: "",
    statement: "",
    footer: fields.footer,
  };
}

function defaultsDraftFor(kind: HandoffTemplateKind): DraftState {
  if (kind === "printable_receipt") {
    const defaults = DEFAULT_HANDOFF_TEMPLATES.printable_receipt;
    return {
      subject: "",
      heading: "",
      body: "",
      title: defaults.title,
      intro: defaults.intro,
      statement: defaults.statement,
      footer: defaults.footer,
    };
  }
  const defaults = DEFAULT_HANDOFF_TEMPLATES[kind];
  return {
    subject: defaults.subject,
    heading: defaults.heading,
    body: defaults.body,
    title: "",
    intro: "",
    statement: "",
    footer: defaults.footer,
  };
}

function TemplateEditor({ row }: { row: TemplateRow }) {
  const kind = row.kind;
  const meta = HANDOFF_TEMPLATE_META[kind];
  const isPrintable = kind === "printable_receipt";
  const save = useMutation(api.handoffTemplates.save);
  const reset = useMutation(api.handoffTemplates.reset);

  const initial = draftFromRow(row);
  const [draft, setDraft] = useState<DraftState>(initial);
  const [busy, setBusy] = useState(false);
  const [previewMode, setPreviewMode] = useState<"rendered" | "text">("rendered");
  const [signedPreview, setSignedPreview] = useState(false);
  const activeFieldRef = useRef<{
    key: EditableFieldKey;
    el: HTMLInputElement | HTMLTextAreaElement | null;
  }>({ key: isPrintable ? "statement" : "body", el: null });

  const payload = isPrintable
    ? {
        kind,
        title: draft.title,
        intro: draft.intro,
        statement: draft.statement,
        footer: draft.footer,
      }
    : {
        kind,
        subject: draft.subject,
        heading: draft.heading,
        body: draft.body,
        footer: draft.footer,
      };

  const validation = validateHandoffTemplate(kind, payload);
  const debouncedPayload = useDebounced(payload, 250);
  const preview = useQuery(api.handoffTemplates.preview, {
    ...debouncedPayload,
    ...(isPrintable ? { signedPreview } : {}),
  });

  const dirty = isPrintable
    ? draft.title !== initial.title ||
      draft.intro !== initial.intro ||
      draft.statement !== initial.statement ||
      draft.footer !== initial.footer
    : draft.subject !== initial.subject ||
      draft.heading !== initial.heading ||
      draft.body !== initial.body ||
      draft.footer !== initial.footer;

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const defaultDraft = defaultsDraftFor(kind);
  const matchesDefaults = isPrintable
    ? draft.title === defaultDraft.title &&
      draft.intro === defaultDraft.intro &&
      draft.statement === defaultDraft.statement &&
      draft.footer === defaultDraft.footer
    : draft.subject === defaultDraft.subject &&
      draft.heading === defaultDraft.heading &&
      draft.body === defaultDraft.body &&
      draft.footer === defaultDraft.footer;

  function setField<K extends EditableFieldKey>(key: K, value: string) {
    setDraft((prev) => ({ ...prev, [key]: value }));
  }

  function rememberFocus(key: EditableFieldKey, el: HTMLInputElement | HTMLTextAreaElement) {
    activeFieldRef.current = { key, el };
  }

  function insertPlaceholder(placeholder: HandoffPlaceholderKey) {
    const token = HANDOFF_PLACEHOLDER_INFO[placeholder].token;
    const targetKey = activeFieldRef.current.key;
    const el = activeFieldRef.current.el;
    setDraft((prev) => {
      const currentValue = prev[targetKey];
      const start = el?.selectionStart ?? currentValue.length;
      const end = el?.selectionEnd ?? currentValue.length;
      const next = currentValue.slice(0, start) + token + currentValue.slice(end);
      window.requestAnimationFrame(() => {
        if (el) {
          el.focus();
          const pos = start + token.length;
          el.setSelectionRange(pos, pos);
        }
      });
      return { ...prev, [targetKey]: next };
    });
  }

  async function onSave(event: React.FormEvent) {
    event.preventDefault();
    if (!validation.ok) return;
    setBusy(true);
    try {
      const result = await save(payload);
      toast.success(result.isCustom ? `${meta.label} saved` : `${meta.label} matches default and was reset`);
    } catch (error) {
      toast.error(readConvexError(error, "Could not save template."));
    } finally {
      setBusy(false);
    }
  }

  async function onReset() {
    if (!row.isCustom) {
      setDraft(defaultDraft);
      toast.success("Restored default wording");
      return;
    }
    setBusy(true);
    try {
      await reset({ kind });
      setDraft(defaultDraft);
      toast.success(`${meta.label} reset to default`);
    } catch (error) {
      toast.error(readConvexError(error, "Could not reset template."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <form className="flex flex-col gap-6" onSubmit={(event) => void onSave(event)}>
        <SettingsSection
          card
          title={meta.label}
          description={meta.description}
          actions={
            <ToneBadge tone={row.isCustom ? "info" : "muted"}>
              {row.isCustom ? "Custom" : "Default"}
            </ToneBadge>
          }
        >
          {row.isCustom && row.updatedAt ? (
            <p className="text-xs text-muted-foreground">
              Last updated {formatWhen(row.updatedAt)}
              {row.updatedByName ? ` by ${row.updatedByName}` : ""}.
            </p>
          ) : null}

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              Placeholders (click to insert into the active field)
            </span>
            <div className="flex flex-wrap gap-1.5">
              {meta.placeholders.map((key) => {
                const info = HANDOFF_PLACEHOLDER_INFO[key];
                return (
                  <Button
                    key={key}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 font-mono text-xs"
                    title={`${info.label}: ${info.description}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => insertPlaceholder(key)}
                  >
                    {info.token}
                  </Button>
                );
              })}
            </div>
          </div>

          <FieldGroup>
            {isPrintable ? (
              <>
                <Field>
                  <FieldLabel htmlFor="tpl-title">Document title</FieldLabel>
                  <Input
                    id="tpl-title"
                    maxLength={HANDOFF_TEMPLATE_LIMITS.title}
                    value={draft.title}
                    onFocus={(event) => rememberFocus("title", event.currentTarget)}
                    onChange={(event) => setField("title", event.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="tpl-intro">Intro line (optional)</FieldLabel>
                  <Textarea
                    id="tpl-intro"
                    rows={2}
                    maxLength={HANDOFF_TEMPLATE_LIMITS.intro}
                    value={draft.intro}
                    onFocus={(event) => rememberFocus("intro", event.currentTarget)}
                    onChange={(event) => setField("intro", event.target.value)}
                    placeholder="Leave blank to omit the intro paragraph."
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="tpl-statement">Acceptance statement</FieldLabel>
                  <Textarea
                    id="tpl-statement"
                    rows={6}
                    maxLength={HANDOFF_TEMPLATE_LIMITS.statement}
                    value={draft.statement}
                    onFocus={(event) => rememberFocus("statement", event.currentTarget)}
                    onChange={(event) => setField("statement", event.target.value)}
                  />
                  <FieldDescription>
                    Shown when staff sign and printed on the receipt and PDF. Existing receipts keep the wording they
                    were issued with.
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="tpl-footer">Footer note (optional)</FieldLabel>
                  <Textarea
                    id="tpl-footer"
                    rows={2}
                    maxLength={HANDOFF_TEMPLATE_LIMITS.footer}
                    value={draft.footer}
                    onFocus={(event) => rememberFocus("footer", event.currentTarget)}
                    onChange={(event) => setField("footer", event.target.value)}
                    placeholder="Leave blank to omit the footer note."
                  />
                </Field>
              </>
            ) : (
              <>
                <Field>
                  <FieldLabel htmlFor="tpl-subject">Email subject</FieldLabel>
                  <Input
                    id="tpl-subject"
                    maxLength={HANDOFF_TEMPLATE_LIMITS.subject}
                    value={draft.subject}
                    onFocus={(event) => rememberFocus("subject", event.currentTarget)}
                    onChange={(event) => setField("subject", event.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="tpl-heading">Heading</FieldLabel>
                  <Input
                    id="tpl-heading"
                    maxLength={HANDOFF_TEMPLATE_LIMITS.heading}
                    value={draft.heading}
                    onFocus={(event) => rememberFocus("heading", event.currentTarget)}
                    onChange={(event) => setField("heading", event.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="tpl-body">Body</FieldLabel>
                  <Textarea
                    id="tpl-body"
                    rows={5}
                    maxLength={HANDOFF_TEMPLATE_LIMITS.body}
                    value={draft.body}
                    onFocus={(event) => rememberFocus("body", event.currentTarget)}
                    onChange={(event) => setField("body", event.target.value)}
                  />
                  <FieldDescription>
                    Plain text only. Separate paragraphs with a blank line. Item tables and action buttons are added
                    automatically.
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="tpl-footer">Note box (optional)</FieldLabel>
                  <Textarea
                    id="tpl-footer"
                    rows={3}
                    maxLength={HANDOFF_TEMPLATE_LIMITS.footer}
                    value={draft.footer}
                    onFocus={(event) => rememberFocus("footer", event.currentTarget)}
                    onChange={(event) => setField("footer", event.target.value)}
                    placeholder="Leave blank to hide the note box."
                  />
                </Field>
              </>
            )}
          </FieldGroup>

          {!validation.ok ? <FieldError>{validation.error}</FieldError> : null}
        </SettingsSection>

        <SettingsActions>
          <Button type="submit" disabled={busy || !validation.ok || !dirty}>
            {busy ? "Saving…" : "Save template"}
          </Button>
          {row.isCustom ? (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button type="button" variant="outline" disabled={busy}>
                  <RotateCcw className="size-3.5" aria-hidden />
                  Reset to default
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Reset {meta.label.toLowerCase()}?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This removes your custom wording and restores the Nidus default template.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={() => void onReset()}>Reset to default</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : (
            <Button type="button" variant="outline" disabled={busy || matchesDefaults} onClick={() => void onReset()}>
              <RotateCcw className="size-3.5" aria-hidden />
              Reset edits
            </Button>
          )}
        </SettingsActions>
      </form>

      <div className="flex flex-col gap-4 xl:sticky xl:top-6">
        <SettingsSection
          card
          title="Live preview"
          description="Rendered with sample equipment and your company branding."
          actions={
            isPrintable ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant={signedPreview ? "outline" : "secondary"}
                  onClick={() => setSignedPreview(false)}
                >
                  Paper form
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={signedPreview ? "secondary" : "outline"}
                  onClick={() => setSignedPreview(true)}
                >
                  Signed
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!preview?.html}
                  onClick={() => {
                    if (preview?.html) printHtmlDocument(preview.html);
                  }}
                >
                  <Printer className="size-3.5" aria-hidden />
                  Print sample
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant={previewMode === "rendered" ? "secondary" : "outline"}
                  onClick={() => setPreviewMode("rendered")}
                >
                  Rendered
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={previewMode === "text" ? "secondary" : "outline"}
                  onClick={() => setPreviewMode("text")}
                >
                  Plain text
                </Button>
              </div>
            )
          }
        >
          {preview === undefined ? (
            <p className="text-sm text-muted-foreground">Rendering preview…</p>
          ) : (
            <div className="flex flex-col gap-3">
              {!isPrintable ? (
                <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
                  <span className="text-xs font-medium text-muted-foreground">Subject: </span>
                  <span className="font-medium">{preview.subject}</span>
                </div>
              ) : null}
              {!isPrintable && previewMode === "text" ? (
                <pre className="max-h-[540px] overflow-auto whitespace-pre-wrap rounded-md border bg-muted/30 p-3 font-mono text-xs leading-relaxed text-foreground">
                  {preview.text}
                </pre>
              ) : (
                <div className="overflow-hidden rounded-lg border bg-white">
                  <iframe
                    title={`${meta.label} preview`}
                    sandbox=""
                    srcDoc={preview.html}
                    className="h-[560px] w-full border-0 bg-white"
                  />
                </div>
              )}
            </div>
          )}
        </SettingsSection>
      </div>
    </div>
  );
}
