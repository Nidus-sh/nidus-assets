import { RecordFields } from "~/components/record-fields";
import { useMyAccess } from "~/components/access-gate";
import { api } from "@itam/convex/api";
import {
  CATEGORY_KINDS,
  CATEGORY_KIND_LABELS,
  FIELD_TYPES,
  FIELD_TYPE_LABELS,
  readConvexError,
  type CategoryKind,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ChevronRight, LayoutTemplate } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import { CheckField } from "~/components/check-field";
import { OptionSelect } from "~/components/option-select";
import { Page, PageHeader } from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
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
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";

export const Route = createFileRoute("/_app/categories/$categoryId")({
  component: CategoryPage,
});

const KIND_TONES = { asset: "info", stock: "good", both: "neutral" } as const;

type Category = NonNullable<ReturnType<typeof useCategory>>;
type CategoryField = Category["fields"][number];

function useCategory(categoryId: string) {
  return useQuery(api.categories.get, { categoryId: categoryId as never });
}

function CategoryPage() {
  const { categoryId } = Route.useParams();
  return <CategoryDetail key={categoryId} categoryId={categoryId} />;
}

function CategoryDetail({ categoryId }: { categoryId: string }) {
  const category = useCategory(categoryId);
  if (category === undefined) {
    return <PageSkeleton variant="detail" stats={0} label="Loading category…" />;
  }
  if (category === null) {
    return <p className="text-sm text-muted-foreground">This category was not found in your company.</p>;
  }
  const fields = category.fields.filter((field) => !field.isArchived);
  return (
    <Page>
      <PageHeader
        eyebrow={
          <span className="flex items-center gap-1">
            <Link to="/categories" className="hover:text-foreground hover:underline">
              Categories
            </Link>
            <ChevronRight className="size-3" />
          </span>
        }
        title={category.name}
        actions={<SaveAsTemplate categoryId={category.id} name={category.name} />}
        description={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <ToneBadge tone={KIND_TONES[category.kind]}>{CATEGORY_KIND_LABELS[category.kind]}</ToneBadge>
            {category.description ? <span>{category.description}</span> : null}
          </span>
        }
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="flex flex-col gap-6">
          <CategoryDetails key={category.id} category={category} />
          <DeleteCategory category={category} />
        </div>
        <div className="flex flex-col gap-6">
          <CustomFields category={category} fields={fields} />
        </div>
      </div>
      <RecordFields key={categoryId} kind="categories" id={categoryId} />
    </Page>
  );
}

function CategoryDetails({ category }: { category: Category }) {
  const update = useMutation(api.categories.update);
  const [name, setName] = useState(category.name);
  const [description, setDescription] = useState(category.description ?? "");
  const [kind, setKind] = useState<CategoryKind>(category.kind);
  const [busy, setBusy] = useState(false);
  const changed = name !== category.name || description !== (category.description ?? "") || kind !== category.kind;
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-medium">Details</h2>
      <form
        className="grid gap-3 rounded-lg border p-3"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          void update({ categoryId: category.id, name, kind, description })
            .then(() => toast.success("Category saved"))
            .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the category.")))
            .finally(() => setBusy(false));
        }}
      >
        <Field>
          <FieldLabel htmlFor="category-edit-name">Name</FieldLabel>
          <Input id="category-edit-name" value={name} onChange={(event) => setName(event.target.value)} required />
        </Field>
        <Field>
          <FieldLabel htmlFor="category-edit-description">Description</FieldLabel>
          <Input
            id="category-edit-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Optional"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="category-edit-kind">Used for</FieldLabel>
          <OptionSelect
            id="category-edit-kind"
            value={kind}
            onValueChange={(value) => setKind(value as CategoryKind)}
            options={CATEGORY_KINDS.map((value) => ({ value, label: CATEGORY_KIND_LABELS[value] }))}
          />
          <p className="text-xs text-muted-foreground">
            Assets and stock: stock you can issue as assets, one per unit, like laptops. Switching to Stock is blocked
            while the category still has assets.
          </p>
        </Field>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy || !changed || name.trim().length < 2}>
            Save changes
          </Button>
        </div>
      </form>
    </section>
  );
}

function DeleteCategory({ category }: { category: Category }) {
  const archive = useMutation(api.categories.archive);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-medium">Delete category</h2>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
        <p className="text-sm text-muted-foreground">
          Hides the category and its custom fields. Move or archive its assets and stock items first.
        </p>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button type="button" variant="destructive" size="sm">
              Delete category
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete “{category.name}”?</AlertDialogTitle>
              <AlertDialogDescription>
                The category and its custom fields are hidden from every list. Existing assets and stock items keep
                their data but lose the category. This cannot be undone from the app yet.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void archive({ categoryId: category.id })
                    .then(() => {
                      toast.success("Category deleted");
                      void navigate({ to: "/categories" });
                    })
                    .catch((error: unknown) => toast.error(readConvexError(error, "Could not delete the category.")))
                    .finally(() => setBusy(false));
                }}
              >
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </section>
  );
}

function CustomFields({ category, fields }: { category: Category; fields: CategoryField[] }) {
  const access = useMyAccess();
  const permissions = access?.permissions ?? [];
  const canEditFields =
    category.kind === "stock"
      ? permissions.includes("assets.write") || permissions.includes("inventory.write")
      : permissions.includes("assets.write");
  const createField = useMutation(api.categories.createField);
  const [key, setKey] = useState("");
  const [label, setLabel] = useState("");
  const [fieldType, setFieldType] = useState<(typeof FIELD_TYPES)[number]>("text");
  const [choices, setChoices] = useState("");
  const [required, setRequired] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium">Custom fields</h2>
        {fields.length === 0 ? (
          <p className="text-sm text-muted-foreground">No custom fields.</p>
        ) : (
          <ul className="divide-y rounded-lg border text-sm">
            {fields.map((field) => (
              <li key={field.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="min-w-0">
                  <div className="font-medium">{field.label}</div>
                  <div className="font-mono text-xs text-muted-foreground">{field.key}</div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <ToneBadge>{FIELD_TYPE_LABELS[field.fieldType]}</ToneBadge>
                  {field.required ? <ToneBadge tone="warn">Required</ToneBadge> : null}
                  {canEditFields ? <RemoveField field={field} /> : null}
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">Removed field values are dropped the next time a record is edited.</p>
      </section>
      {canEditFields ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-medium">Add a field</h2>
          <form
            className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (busy) return;
              setBusy(true);
              void createField({
                categoryId: category.id,
                key,
                label,
                fieldType,
                required,
                ...(fieldType === "select" ? { allowedValues: choices.split(",").map((v) => v.trim()).filter(Boolean) } : {}),
              })
                .then(() => {
                  setKey("");
                  setLabel("");
                  setFieldType("text");
                  setRequired(false);
                  setChoices("");
                  toast.success("Field added");
                })
                .catch((error: unknown) => toast.error(readConvexError(error, "Could not add the field.")))
                .finally(() => setBusy(false));
            }}
          >
            <Field>
              <FieldLabel htmlFor="field-label">Label</FieldLabel>
              <Input id="field-label" value={label} onChange={(event) => setLabel(event.target.value)} required />
            </Field>
            <Field>
              <FieldLabel htmlFor="field-key">Key</FieldLabel>
              <Input id="field-key" value={key} onChange={(event) => setKey(event.target.value)} placeholder="ram_gb" required />
            </Field>
            <Field>
              <FieldLabel htmlFor="field-type">Type</FieldLabel>
              <OptionSelect
                id="field-type"
                value={fieldType}
                onValueChange={(value) => setFieldType(value as typeof fieldType)}
                options={FIELD_TYPES.map((value) => ({ value, label: FIELD_TYPE_LABELS[value] }))}
              />
            </Field>
            {fieldType === "select" && (
              <Field>
                <FieldLabel htmlFor="field-choices">Options (comma separated)</FieldLabel>
                <Input id="field-choices" value={choices} onChange={(event) => setChoices(event.target.value)} required />
              </Field>
            )}
            <div className="flex items-end">
              <CheckField id="field-required" label="Required" checked={required} onCheckedChange={setRequired} />
            </div>
            <div className="flex justify-end sm:col-span-2">
              <Button type="submit" disabled={busy}>
                {busy ? "Adding…" : "Add field"}
              </Button>
            </div>
          </form>
        </section>
      ) : null}
    </>
  );
}

function RemoveField({ field }: { field: CategoryField }) {
  const archiveField = useMutation(api.categories.archiveField);
  const [busy, setBusy] = useState(false);
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="ghost" size="sm" aria-label={`Remove field ${field.label}`}>
          Remove
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove “{field.label}”?</AlertDialogTitle>
          <AlertDialogDescription>
            Existing values are dropped the next time a record is
            edited.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void archiveField({ fieldId: field.id })
                .then(() => toast.success("Field removed"))
                .catch((error: unknown) => toast.error(readConvexError(error, "Could not remove the field.")))
                .finally(() => setBusy(false));
            }}
          >
            Remove
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Copies this category and its active fields into a company template. */
function SaveAsTemplate({ categoryId, name }: { categoryId: Category["id"]; name: string }) {
  const save = useMutation(api.categoryTemplates.saveFromCategory);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void save({ categoryId })
          .then(({ templateId }) => {
            toast.success(`Saved ${name} as a template.`);
            void navigate({ to: "/categories/templates/$templateId", params: { templateId } });
          })
          .catch((error: unknown) => {
            toast.error(readConvexError(error, "Could not save the template."));
            setBusy(false);
          });
      }}
    >
      <LayoutTemplate />
      Save as template
    </Button>
  );
}
