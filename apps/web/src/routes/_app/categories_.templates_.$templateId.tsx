import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  CATEGORY_KINDS,
  CATEGORY_KIND_LABELS,
  FIELD_TYPES,
  FIELD_TYPE_LABELS,
  TEMPLATE_FIELDS_MAX,
  checkTemplate,
  readConvexError,
  type CategoryKind,
  type FieldType,
  type TemplateField,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ArrowDown, ArrowUp, ChevronRight, Download, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { Page, PageHeader } from "~/components/page-kit";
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
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { downloadTemplate } from "~/routes/_app/categories_.templates";

export const Route = createFileRoute("/_app/categories_/templates_/$templateId")({
  head: () => ({ meta: [{ title: "Category template · Nidus" }] }),
  component: TemplateRoute,
});

type Draft = {
  name: string;
  description: string;
  kind: CategoryKind;
  depreciationMonths: string;
  fields: Array<TemplateField & { values: string }>;
};

const EMPTY: Draft = { name: "", description: "", kind: "asset", depreciationMonths: "", fields: [] };

function TemplateRoute() {
  const { templateId } = Route.useParams();
  const isNew = templateId === "new";
  const template = useQuery(api.categoryTemplates.get, isNew ? "skip" : { templateId: templateId as Id<"categoryTemplates"> });
  if (!isNew && template === undefined) return <PageSkeleton />;
  if (!isNew && template === null) {
    return (
      <Page>
        <PageHeader title="Template deleted" description="This template was deleted. Categories made from it keep their fields." />
        <Link to="/categories/templates" className="text-sm text-primary hover:underline">
          Back to templates
        </Link>
      </Page>
    );
  }
  const initial: Draft = template
    ? {
        name: template.name,
        description: template.description ?? "",
        kind: template.kind,
        depreciationMonths: template.depreciationMonths ? String(template.depreciationMonths) : "",
        fields: template.fields.map((field) => ({ ...field, values: (field.allowedValues ?? []).join(", ") })),
      }
    : EMPTY;
  return (
    <TemplateEditor
      key={template ? `${template.id}:${template.updatedAt}` : "new"}
      templateId={isNew ? null : (templateId as Id<"categoryTemplates">)}
      initial={initial}
      canEdit={isNew || (template?.canEdit ?? false)}
    />
  );
}

/** Field keys come from labels: "Port count" → port_count. */
function keyFromLabel(label: string) {
  const key = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^[^a-z]+/, "")
    .slice(0, 40);
  return key || "field";
}

function TemplateEditor({
  templateId,
  initial,
  canEdit,
}: {
  templateId: Id<"categoryTemplates"> | null;
  initial: Draft;
  canEdit: boolean;
}) {
  const create = useMutation(api.categoryTemplates.create);
  const update = useMutation(api.categoryTemplates.update);
  const archive = useMutation(api.categoryTemplates.archive);
  const navigate = useNavigate();
  const [draft, setDraft] = useState<Draft>(initial);
  const [pending, setPending] = useState(false);
  // Keys stay editable, but follow the label until someone types one.
  const [keyTouched, setKeyTouched] = useState<boolean[]>(() => initial.fields.map(() => true));

  const set = (patch: Partial<Draft>) => setDraft((now) => ({ ...now, ...patch }));
  const setField = (index: number, patch: Partial<Draft["fields"][number]>) =>
    setDraft((now) => ({ ...now, fields: now.fields.map((field, at) => (at === index ? { ...field, ...patch } : field)) }));
  const move = (index: number, by: -1 | 1) => {
    const to = index + by;
    if (to < 0 || to >= draft.fields.length) return;
    const swap = <T,>(list: T[]) => {
      const next = [...list];
      [next[index], next[to]] = [next[to]!, next[index]!];
      return next;
    };
    setDraft((now) => ({ ...now, fields: swap(now.fields) }));
    setKeyTouched(swap);
  };

  function payload() {
    const months = draft.depreciationMonths.trim();
    return {
      name: draft.name,
      description: draft.description.trim() || null,
      kind: draft.kind,
      depreciationMonths: months ? Number(months) : null,
      fields:
          draft.fields.map((field) => ({
              key: field.key,
              label: field.label,
              fieldType: field.fieldType,
              required: field.required === true,
              ...(field.fieldType === "select"
                ? { allowedValues: field.values.split(",").map((value) => value.trim()).filter(Boolean) }
                : {}),
            })),
    };
  }

  function save() {
    const body = payload();
    const checked = checkTemplate(body);
    if (!checked.ok) {
      toast.error(checked.error);
      return;
    }
    setPending(true);
    const done = templateId ? update({ templateId, ...body }).then(() => templateId) : create(body).then((row) => row.templateId);
    void done
      .then((id) => {
        toast.success("Template saved.");
        setPending(false);
        if (!templateId) void navigate({ to: "/categories/templates/$templateId", params: { templateId: id }, replace: true });
      })
      .catch((error: unknown) => {
        toast.error(readConvexError(error, "Could not save the template."));
        setPending(false);
      });
  }

  return (
    <Page>
      <PageHeader
        eyebrow={
          <span className="flex items-center gap-1">
            <Link to="/categories" className="hover:text-foreground hover:underline">
              Categories
            </Link>
            <ChevronRight className="size-3" />
            <Link to="/categories/templates" className="hover:text-foreground hover:underline">
              Templates
            </Link>
            <ChevronRight className="size-3" />
          </span>
        }
        title={templateId ? initial.name : "New template"}
        description="Your own category template. Applying it copies the fields into a category."
        actions={
          templateId ? (
            <Button type="button" variant="outline" onClick={() => downloadTemplate({ ...payload() })}>
              <Download />
              Download
            </Button>
          ) : null
        }
      />

      <form
        className="flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <fieldset disabled={!canEdit || pending} className="grid gap-4 rounded-lg border p-4 md:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="template-name">Name</FieldLabel>
            <Input id="template-name" value={draft.name} maxLength={80} onChange={(event) => set({ name: event.target.value })} required />
          </Field>
          <Field>
            <FieldLabel htmlFor="template-kind">Used for</FieldLabel>
            <OptionSelect
              id="template-kind"
              value={draft.kind}
              onValueChange={(value) => set({ kind: value as CategoryKind })}
              options={CATEGORY_KINDS.map((value) => ({ value, label: CATEGORY_KIND_LABELS[value] }))}
            />
          </Field>
          <Field className="md:col-span-2">
            <FieldLabel htmlFor="template-description">Description</FieldLabel>
            <Textarea
              id="template-description"
              rows={2}
              maxLength={240}
              value={draft.description}
              onChange={(event) => set({ description: event.target.value })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="template-months">Depreciation (months)</FieldLabel>
            <Input
              id="template-months"
              inputMode="numeric"
              value={draft.depreciationMonths}
              placeholder="Company default"
              onChange={(event) => set({ depreciationMonths: event.target.value.replace(/[^0-9]/g, "") })}
            />
            <FieldDescription>Set on the new category only when an admin applies the template.</FieldDescription>
          </Field>
        </fieldset>

          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-medium">
                Fields <span className="text-sm font-normal text-muted-foreground">({draft.fields.length} of {TEMPLATE_FIELDS_MAX})</span>
              </h2>
              {canEdit ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={draft.fields.length >= TEMPLATE_FIELDS_MAX}
                  onClick={() => {
                    set({ fields: [...draft.fields, { key: "", label: "", fieldType: "text", required: false, values: "" }] });
                    setKeyTouched((now) => [...now, false]);
                  }}
                >
                  <Plus />
                  Add field
                </Button>
              ) : null}
            </div>
            {draft.fields.length === 0 ? (
              <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">No fields yet. Add the details this kind of equipment needs, such as IP address or firmware.</p>
            ) : (
              <ol className="flex flex-col gap-3">
                {draft.fields.map((field, index) => (
                  <li key={index} className="grid gap-3 rounded-lg border p-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_10rem_auto]">
                    <Field>
                      <FieldLabel htmlFor={`field-label-${index}`}>Label</FieldLabel>
                      <Input
                        id={`field-label-${index}`}
                        value={field.label}
                        maxLength={80}
                        disabled={!canEdit}
                        onChange={(event) =>
                          setField(index, {
                            label: event.target.value,
                            ...(keyTouched[index] ? {} : { key: keyFromLabel(event.target.value) }),
                          })
                        }
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`field-key-${index}`}>Key</FieldLabel>
                      <Input
                        id={`field-key-${index}`}
                        className="font-mono text-xs"
                        value={field.key}
                        maxLength={41}
                        disabled={!canEdit}
                        autoCapitalize="none"
                        spellCheck={false}
                        onChange={(event) => {
                          setField(index, { key: event.target.value });
                          setKeyTouched((now) => now.map((touched, at) => (at === index ? true : touched)));
                        }}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`field-type-${index}`}>Type</FieldLabel>
                      <OptionSelect
                        id={`field-type-${index}`}
                        value={field.fieldType}
                        disabled={!canEdit}
                        onValueChange={(value) => setField(index, { fieldType: value as FieldType })}
                        options={FIELD_TYPES.map((value) => ({ value, label: FIELD_TYPE_LABELS[value] }))}
                      />
                    </Field>
                    <div className="flex items-end gap-1">
                      <Button type="button" variant="ghost" size="icon" aria-label="Move up" disabled={!canEdit || index === 0} onClick={() => move(index, -1)}>
                        <ArrowUp />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="Move down"
                        disabled={!canEdit || index === draft.fields.length - 1}
                        onClick={() => move(index, 1)}
                      >
                        <ArrowDown />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="Remove field"
                        disabled={!canEdit}
                        onClick={() => {
                          set({ fields: draft.fields.filter((_, at) => at !== index) });
                          setKeyTouched((now) => now.filter((_, at) => at !== index));
                        }}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                    {field.fieldType === "select" ? (
                      <Field className="md:col-span-3">
                        <FieldLabel htmlFor={`field-values-${index}`}>Choices</FieldLabel>
                        <Input
                          id={`field-values-${index}`}
                          value={field.values}
                          disabled={!canEdit}
                          placeholder="Separate with commas"
                          onChange={(event) => setField(index, { values: event.target.value })}
                        />
                      </Field>
                    ) : null}
                    <CheckField
                      id={`field-required-${index}`}
                      label="Required"
                      checked={field.required === true}
                      onCheckedChange={(checked) => setField(index, { required: checked })}
                    />
                  </li>
                ))}
              </ol>
            )}
          </section>

        {canEdit ? (
          <div className="flex flex-wrap justify-between gap-2 border-t pt-4">
            <Button type="submit" disabled={pending || draft.name.trim().length < 2}>
              {pending ? "Saving…" : "Save template"}
            </Button>
            {templateId ? (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button type="button" variant="outline" disabled={pending}>
                    <Trash2 />
                    Delete template
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Delete this template?</AlertDialogTitle>
                    <AlertDialogDescription>Categories already made from it keep their fields.</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() => {
                        void archive({ templateId })
                          .then(() => {
                            toast.success("Template deleted.");
                            void navigate({ to: "/categories/templates" });
                          })
                          .catch((error: unknown) => toast.error(readConvexError(error, "Could not delete the template.")));
                      }}
                    >
                      Delete template
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
          </div>
        ) : null}
      </form>
    </Page>
  );
}
