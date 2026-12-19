import { useStockFields } from "~/components/stock-fields";
import { api } from "@itam/convex/api";
import {
  ASSET_CONDITIONS,
  ASSET_CONDITION_LABELS,
  cleanExtraFields,
  readConvexError,
  type AssetCondition,
  type ExtraField,
} from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { toast } from "sonner";
import { ExtraFieldsEditor } from "~/components/extra-fields-editor";
import { OptionSelect } from "~/components/option-select";
import { CategoryPicker } from "~/components/catalog-pickers";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";

type StockDetail = NonNullable<FunctionReturnType<typeof api.stock.get>>;

/** Edits a stock item's details, condition, and custom fields in place. The SKU stays fixed: labels carry it. */
export function StockEditForm({ item, onDone }: { item: StockDetail; onDone: () => void }) {
  const update = useMutation(api.stock.update);
  const categories = useQuery(api.categories.list, {});
  const [name, setName] = useState(item.name);
  const [unit, setUnit] = useState(item.unit);
  const [description, setDescription] = useState(item.description ?? "");
  const [categoryId, setCategoryId] = useState<string>(item.categoryId ?? "");
  const custom = useStockFields(categoryId, item);
  const [condition, setCondition] = useState<AssetCondition | "">(item.condition ?? "");
  const [extra, setExtra] = useState<ExtraField[]>(item.extraFields);
  const [busy, setBusy] = useState(false);

  const stockCategories = (categories?.categories ?? []).filter(
    (category) => (!category.isArchived && category.kind !== "asset") || category.id === item.categoryId,
  );

  return (
    <form
      className="flex flex-col gap-5 rounded-lg border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const extraFields = cleanExtraFields(extra);
        if (!extraFields.ok) {
          toast.error(extraFields.error);
          return;
        }
        const result = custom.read();
        if (!result.ok) {
          toast.error(result.error);
          return;
        }
        setBusy(true);
        void update({
          customFields: result.values,
          stockItemId: item.id,
          name,
          unit,
          extraFields: extraFields.values,
          ...(description.trim() ? { description: description.trim() } : {}),
          ...(categoryId ? { categoryId: categoryId as never } : {}),
          ...(condition ? { condition } : {}),
        })
          .then(() => {
            toast.success("Stock item saved");
            onDone();
          })
          .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the item.")))
          .finally(() => setBusy(false));
      }}
    >
      <FieldGroup className="grid gap-3 md:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="stock-edit-sku">SKU</FieldLabel>
          <Input id="stock-edit-sku" value={item.sku} disabled className="font-mono" />
          <FieldDescription>Printed labels carry the SKU, so it does not change.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="stock-edit-name">Name</FieldLabel>
          <Input id="stock-edit-name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} />
        </Field>
        <Field>
          <FieldLabel htmlFor="stock-edit-condition">Condition</FieldLabel>
          <OptionSelect
            id="stock-edit-condition"
            value={condition}
            onValueChange={(value) => setCondition(value as AssetCondition | "")}
            placeholder="Not set"
            options={[
              { value: "", label: "Not set" },
              ...ASSET_CONDITIONS.map((value) => ({ value, label: ASSET_CONDITION_LABELS[value] })),
            ]}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="stock-edit-unit">Unit</FieldLabel>
          <Input id="stock-edit-unit" value={unit} onChange={(event) => setUnit(event.target.value)} placeholder="each" maxLength={20} />
        </Field>
        <Field className="md:col-span-2">
          <FieldLabel htmlFor="stock-edit-category">Category</FieldLabel>
          <CategoryPicker
            id="stock-edit-category"
            kind="stock"
            value={categoryId}
            onValueChange={setCategoryId}
            placeholder="None"
            noneLabel="None"
            categories={stockCategories}
          />
        </Field>
      {custom.controls}
        <Field className="md:col-span-2">
          <FieldLabel htmlFor="stock-edit-description">Description</FieldLabel>
          <Textarea
            id="stock-edit-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            maxLength={400}
          />
        </Field>
      </FieldGroup>

      <div className="flex flex-col gap-3 border-t pt-4">
        <div>
          <h3 className="text-sm font-medium">Custom fields</h3>
          <p className="text-sm text-muted-foreground">Add anything else, such as the vendor part number or which bin it lives in.</p>
        </div>
        <ExtraFieldsEditor
          idPrefix="stock-edit-extra"
          value={extra}
          onChange={setExtra}
          namePlaceholder="Name, e.g. Bin"
          valuePlaceholder="Value, e.g. Top shelf, left"
        />
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save changes"}
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
