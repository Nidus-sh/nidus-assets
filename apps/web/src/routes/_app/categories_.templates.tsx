import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  CATEGORY_KIND_LABELS,
  FIELD_TYPE_LABELS,
  TEMPLATE_GROUPS,
  TEMPLATE_GROUP_LABELS,
  readConvexError,
  slugifyName,
  templateFileJson,
  type CategoryKind,
  type TemplateField,
  type TemplateGroup,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ChevronRight, Download, FileUp, Pencil, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import { Page, PageHeader, SearchInput, Toolbar } from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";

export const Route = createFileRoute("/_app/categories_/templates")({
  head: () => ({ meta: [{ title: "Category templates · Nidus" }] }),
  component: TemplatesPage,
});

const KIND_TONES = { asset: "info", stock: "good", both: "neutral" } as const;

/** One template as the gallery shows it, built-in or the company's own. */
type Card = {
  /** `builtin:<key>` or the company template id. */
  id: string;
  builtin: boolean;
  name: string;
  description: string | null;
  kind: CategoryKind;
  depreciationMonths: number | null;
  group: TemplateGroup | null;
  fields: TemplateField[];
};

function TemplatesPage() {
  const data = useQuery(api.categoryTemplates.list, {});
  const importFile = useMutation(api.categoryTemplates.importFile);
  const navigate = useNavigate();
  const fileInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState("builtin");
  const [picked, setPicked] = useState<Card | null>(null);

  if (data === undefined) return <PageSkeleton />;

  const builtins: Card[] = data.builtins.map((row) => ({
    id: row.key,
    builtin: true,
    name: row.name,
    description: row.description,
    kind: row.kind,
    depreciationMonths: row.depreciationMonths ?? null,
    group: row.group,
    fields: row.fields,
  }));
  const company: Card[] = data.company.map((row) => ({
    id: row.id,
    builtin: false,
    name: row.name,
    description: row.description,
    kind: row.kind,
    depreciationMonths: row.depreciationMonths,
    group: null,
    fields: row.fields,
  }));
  const term = search.trim().toLowerCase();
  const matches = (card: Card) =>
    !term ||
    card.name.toLowerCase().includes(term) ||
    (card.description ?? "").toLowerCase().includes(term) ||
    card.fields.some((field) => field.label.toLowerCase().includes(term));

  async function onImport(file: File) {
    try {
      const { templateId } = await importFile({ json: await file.text() });
      toast.success("Template imported.");
      setTab("company");
      void navigate({ to: "/categories/templates/$templateId", params: { templateId } });
    } catch (error) {
      toast.error(readConvexError(error, "Could not import that file."));
    }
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
          </span>
        }
        title="Category templates"
        description="Start a category with the fields that kind of equipment needs. Applying a template copies it; later changes to the template don't touch your categories."
        actions={
          data.canEdit ? (
            <>
              <input
                ref={fileInput}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void onImport(file);
                }}
              />
              <Button type="button" variant="outline" onClick={() => fileInput.current?.click()}>
                <FileUp />
                Import file
              </Button>
              <Button asChild>
                <Link to="/categories/templates/$templateId" params={{ templateId: "new" }}>
                  <Plus />
                  New template
                </Link>
              </Button>
            </>
          ) : null
        }
      />

      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <Toolbar>
          <TabsList>
            <TabsTrigger value="builtin">Built-in</TabsTrigger>
            <TabsTrigger value="company">Your templates{company.length > 0 ? ` (${company.length})` : ""}</TabsTrigger>
          </TabsList>
          <SearchInput value={search} onChange={setSearch} placeholder="Search templates and fields" />
        </Toolbar>

        <TabsContent value="builtin" className="flex flex-col gap-8">
          {TEMPLATE_GROUPS.map((group) => {
            const cards = builtins.filter((card) => card.group === group && matches(card));
            if (cards.length === 0) return null;
            return (
              <section key={group} className="flex flex-col gap-3">
                <h2 className="text-sm font-medium text-muted-foreground">{TEMPLATE_GROUP_LABELS[group]}</h2>
                <CardGrid cards={cards} onPick={setPicked} />
              </section>
            );
          })}
          {builtins.every((card) => !matches(card)) ? <p className="text-sm text-muted-foreground">No built-in template matches.</p> : null}
        </TabsContent>

        <TabsContent value="company">
          {company.length === 0 ? (
            <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
              No templates of your own yet. Use <span className="font-medium text-foreground">New template</span>, open a category and
              choose <span className="font-medium text-foreground">Save as template</span>, or import a template file.
            </div>
          ) : company.some(matches) ? (
            <CardGrid cards={company.filter(matches)} onPick={setPicked} />
          ) : (
            <p className="text-sm text-muted-foreground">None of your templates match.</p>
          )}
        </TabsContent>
      </Tabs>

      <Dialog open={picked !== null} onOpenChange={(open) => (open ? null : setPicked(null))}>
        <DialogContent className="sm:max-w-2xl">
          {picked ? <ApplyTemplate key={picked.id} card={picked} canEdit={data.canEdit} onDone={() => setPicked(null)} /> : null}
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function CardGrid({ cards, onPick }: { cards: Card[]; onPick: (card: Card) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {cards.map((card) => (
        <button
          key={card.id}
          type="button"
          onClick={() => onPick(card)}
          className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-4 text-left transition-colors hover:border-primary/60 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <div className="flex items-start justify-between gap-2">
            <span className="font-medium">{card.name}</span>
            <ToneBadge tone={KIND_TONES[card.kind]}>{CATEGORY_KIND_LABELS[card.kind]}</ToneBadge>
          </div>
          {card.description ? <p className="text-sm text-muted-foreground">{card.description}</p> : null}
          <p className="line-clamp-2 text-xs text-muted-foreground">
            {card.fields.length === 0
              ? "No custom fields"
              : `${card.fields.length} ${card.fields.length === 1 ? "field" : "fields"}: ${card.fields.map((field) => field.label).join(", ")}`}
          </p>
        </button>
      ))}
    </div>
  );
}

function ApplyTemplate({ card, canEdit, onDone }: { card: Card; canEdit: boolean; onDone: () => void }) {
  const apply = useMutation(api.categoryTemplates.apply);
  const create = useMutation(api.categoryTemplates.create);
  const navigate = useNavigate();
  const [name, setName] = useState(card.name);
  const [pending, setPending] = useState(false);
  const source = card.builtin ? { builtinKey: card.id } : { templateId: card.id as Id<"categoryTemplates"> };
  const plan = useQuery(api.categoryTemplates.applyPlan, { ...source, name });

  function run(mergeIntoCategoryId?: Id<"categories">) {
    setPending(true);
    void apply({ ...source, name, ...(mergeIntoCategoryId ? { mergeIntoCategoryId } : {}) })
      .then((result) => {
        toast.success(
          result.created
            ? `Category ${name.trim()} created.`
            : result.fieldsAdded === 0
              ? "That category already had every field."
              : `Added ${result.fieldsAdded} ${result.fieldsAdded === 1 ? "field" : "fields"}.`,
        );
        onDone();
        void navigate({ to: "/categories/$categoryId", params: { categoryId: result.categoryId } });
      })
      .catch((error: unknown) => {
        toast.error(readConvexError(error, "Could not apply the template."));
        setPending(false);
      });
  }

  function copyToCompany() {
    setPending(true);
    void create({
      name: card.name,
      description: card.description,
      kind: card.kind,
      depreciationMonths: card.depreciationMonths,
      fields: card.fields,
    })
      .then(({ templateId }) => {
        onDone();
        void navigate({ to: "/categories/templates/$templateId", params: { templateId } });
      })
      .catch((error: unknown) => {
        toast.error(readConvexError(error, "Could not copy the template."));
        setPending(false);
      });
  }

  const existing = plan?.existing ?? null;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{card.name}</DialogTitle>
        <DialogDescription>
          {card.description ?? "Your template."} {CATEGORY_KIND_LABELS[card.kind]}
          {card.depreciationMonths ? ` · ${card.depreciationMonths}-month depreciation (set when an admin applies it)` : ""}
        </DialogDescription>
      </DialogHeader>

      {card.fields.length > 0 ? (
        <ul className="grid max-h-64 gap-x-4 gap-y-1 overflow-y-auto rounded-lg border p-3 text-sm sm:grid-cols-2">
          {card.fields.map((field) => (
            <li key={field.key} className="flex min-w-0 justify-between gap-2">
              <span className="truncate">
                {field.label}
                {field.required ? <span className="text-muted-foreground"> · required</span> : null}
              </span>
              <span className="shrink-0 text-muted-foreground">{FIELD_TYPE_LABELS[field.fieldType]}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">This template has no custom fields.</p>
      )}

      {canEdit ? (
        <div className="flex flex-col gap-3">
          <Field>
            <FieldLabel htmlFor="apply-name">Category name</FieldLabel>
            <Input id="apply-name" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
            {existing ? (
              <FieldDescription>
                You already have {existing.name}.{" "}
                {plan && plan.missingFields.length > 0
                  ? `Adding the template to it adds ${plan.missingFields.length} missing ${plan.missingFields.length === 1 ? "field" : "fields"} and keeps everything else.`
                  : "It already has every field in this template."}{" "}
                Or type another name to make a separate category.
              </FieldDescription>
            ) : null}
          </Field>
          <div className="flex flex-wrap justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => downloadTemplate(card)}>
                <Download />
                Download
              </Button>
              {card.builtin ? (
                <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={copyToCompany}>
                  <Pencil />
                  Copy and edit
                </Button>
              ) : (
                <Button asChild variant="ghost" size="sm">
                  <Link to="/categories/templates/$templateId" params={{ templateId: card.id }} onClick={onDone}>
                    <Pencil />
                    Edit template
                  </Link>
                </Button>
              )}
            </div>
            {existing ? (
              <Button type="button" disabled={pending || !plan || plan.missingFields.length === 0} onClick={() => run(existing.id)}>
                Add fields to {existing.name}
              </Button>
            ) : (
              <Button type="button" disabled={pending || name.trim().length < 2 || plan === undefined} onClick={() => run()}>
                Create category
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="flex justify-start">
          <Button type="button" variant="ghost" size="sm" onClick={() => downloadTemplate(card)}>
            <Download />
            Download
          </Button>
        </div>
      )}
    </>
  );
}

/** Saves the template as a JSON file another company can import. */
export function downloadTemplate(card: Pick<Card, "name" | "description" | "kind" | "depreciationMonths" | "fields">) {
  const blob = new Blob([templateFileJson(card)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${slugifyName(card.name) || "template"}.nidus-template.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}
