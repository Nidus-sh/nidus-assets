import { api } from "@itam/convex/api";
import { useQuery } from "convex/react";
import { useState } from "react";
import { buildCustomFields, CustomFieldControl, rawValuesFrom, shownValue } from "./category-fields";

export function useStockFields(categoryId: string, item?: {
  categoryId: string | null;
  customFields: Array<{ key: string; valueJson: string }>;
}) {
  const category = useQuery(api.categories.get, categoryId ? { categoryId: categoryId as never } : "skip");
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>({});
  const fields = category?.kind === "stock" ? category.fields.filter((field) => !field.isArchived) : [];
  const values = {
    ...rawValuesFrom(fields, item?.categoryId === categoryId ? item.customFields : []),
    ...drafts[categoryId],
  };
  return {
    read: () => categoryId && !category
      ? { ok: false as const, error: "Category fields are still loading." }
      : buildCustomFields(fields, values),
    controls: fields.map((field) => (
      <CustomFieldControl
        key={field.key}
        field={field}
        idPrefix="stock-custom"
        value={shownValue(field, values)}
        onChange={(value) => setDrafts((old) => ({
          ...old,
          [categoryId]: { ...old[categoryId], [field.key]: value },
        }))}
      />
    )),
  };
}
