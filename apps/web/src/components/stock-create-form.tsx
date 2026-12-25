import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { readConvexError } from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import { ArrowLeft } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { CategoryPicker } from "~/components/catalog-pickers";
import { MoneyFields, moneyDraft, readMoney } from "~/components/money-fields";
import { useStockFields } from "~/components/stock-fields";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";

export type CreateStockItemResult = {
  stockItemId: Id<"stockItems">;
  sku: string;
  name: string;
};

type CategoryChoice = { id: string; name: string; kind?: string };

export type CreateStockItemFormProps = {
  /**
   * `"stock"` offers all non-archived stock + mixed categories and renders stock-only custom fields.
   * `"both"` restricts to `"Assets and stock"` categories (used when creating SKUs for tagged assets).
   */
  categoryKind?: "stock" | "both";
  /** Pre-filtered categories; when omitted, loaded automatically from `api.categories.list`. */
  categories?: readonly CategoryChoice[];
  defaultReorderPoint?: number | null;
  initialName?: string;
  initialSku?: string;
  skuPlaceholder?: string;
  namePlaceholder?: string;
  categoryDescription?: ReactNode;
  costPlaceholder?: string;
  submitLabel?: string;
  cancelLabel?: string;
  backLabel?: string;
  onCancel?: () => void;
  onBack?: () => void;
  onCreated: (result: CreateStockItemResult) => void;
  /** Suppress the default success toast when the caller shows its own (e.g. with an "Open" action). */
  suppressToast?: boolean;
  idPrefix?: string;
};

/**
 * Shared stock/inventory item creation form used across Inventory, New Asset,
 * and Link Asset to Inventory.
 */
export function CreateStockItemForm({
  categoryKind = "stock",
  categories: providedCategories,
  defaultReorderPoint = null,
  initialName = "",
  initialSku = "",
  skuPlaceholder,
  namePlaceholder,
  categoryDescription,
  costPlaceholder,
  submitLabel = "Create item",
  cancelLabel = "Cancel",
  backLabel = "Back",
  onCancel,
  onBack,
  onCreated,
  suppressToast = false,
  idPrefix = "create-stock",
}: CreateStockItemFormProps) {
  const create = useMutation(api.stock.create);
  const queriedCategories = useQuery(api.categories.list, providedCategories ? "skip" : {});
  const categories = useMemo(() => {
    if (providedCategories) return providedCategories;
    const rows = (queriedCategories?.categories ?? []).filter((row) => !row.isArchived);
    return categoryKind === "both" ? rows.filter((row) => row.kind === "both") : rows.filter((row) => row.kind !== "asset");
  }, [providedCategories, queriedCategories, categoryKind]);

  const [sku, setSku] = useState(initialSku);
  const [name, setName] = useState(initialName);
  const [categoryId, setCategoryId] = useState("");
  const [unit, setUnit] = useState("each");
  const [reorderPoint, setReorderPoint] = useState("");
  const [unitCost, setUnitCost] = useState(() => moneyDraft(null, null));
  const [busy, setBusy] = useState(false);

  const custom = useStockFields(categoryKind === "stock" ? categoryId : "");
  const reorderTrimmed = reorderPoint.trim();
  const reorderInvalid = reorderTrimmed !== "" && !/^\d+$/.test(reorderTrimmed);

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (reorderInvalid) return;
        const cost = readMoney(unitCost, "Unit cost");
        if (!cost.ok) {
          toast.error(cost.error);
          return;
        }
        const customResult = categoryKind === "stock" ? custom.read() : { ok: true as const, values: [] };
        if (!customResult.ok) {
          toast.error(customResult.error);
          return;
        }
        setBusy(true);
        void create({
          sku,
          name,
          ...(categoryKind === "stock" ? { customFields: customResult.values } : {}),
          ...(unit.trim() ? { unit: unit.trim() } : {}),
          ...(categoryId ? { categoryId: categoryId as Id<"categories"> } : {}),
          ...(reorderTrimmed ? { reorderPoint: Number(reorderTrimmed) } : {}),
          ...(cost.value ? { unitCostMinor: cost.value.minor, unitCurrency: cost.value.currency } : {}),
        })
          .then((result) => {
            if (!suppressToast) {
              toast.success(categoryKind === "both" ? "Inventory item created" : "Stock item created");
            }
            onCreated({ stockItemId: result.stockItemId, sku: sku.trim(), name: name.trim() });
          })
          .catch((error: unknown) =>
            toast.error(
              readConvexError(
                error,
                categoryKind === "both" ? "Could not create the inventory item." : "Could not create the item.",
              ),
            ),
          )
          .finally(() => setBusy(false));
      }}
    >
      <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-sku`}>SKU</FieldLabel>
          <Input
            id={`${idPrefix}-sku`}
            value={sku}
            onChange={(event) => setSku(event.target.value)}
            placeholder={skuPlaceholder ?? (categoryKind === "both" ? "MBP-14-M4" : "CBL-USBC-1M")}
            required
            autoFocus
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-name`}>Name</FieldLabel>
          <Input
            id={`${idPrefix}-name`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={namePlaceholder}
            required
            autoComplete="off"
          />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-category`}>Category</FieldLabel>
        <CategoryPicker
          id={`${idPrefix}-category`}
          kind={categoryKind}
          value={categoryId}
          onValueChange={setCategoryId}
          placeholder={categoryKind === "both" ? "Choose a category" : "None"}
          noneLabel="None"
          categories={categories}
        />
        {categoryDescription ? <FieldDescription>{categoryDescription}</FieldDescription> : null}
      </Field>
      {categoryKind === "stock" ? custom.controls : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-unit`}>Unit</FieldLabel>
          <Input
            id={`${idPrefix}-unit`}
            value={unit}
            onChange={(event) => setUnit(event.target.value)}
            placeholder="each"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-reorder`}>Reorder at</FieldLabel>
          <Input
            id={`${idPrefix}-reorder`}
            inputMode="numeric"
            value={reorderPoint}
            aria-invalid={reorderInvalid || undefined}
            onChange={(event) => setReorderPoint(event.target.value)}
            placeholder={defaultReorderPoint === null ? "Default" : `Default (${defaultReorderPoint})`}
          />
        </Field>
      </div>
      <MoneyFields
        id={`${idPrefix}-cost`}
        label="Unit cost (optional)"
        value={unitCost}
        onChange={setUnitCost}
        placeholder={costPlaceholder ?? (categoryKind === "both" ? "1299.00" : "12.99")}
      />
      {onBack ? (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <Button type="button" variant="outline" onClick={onBack} disabled={busy}>
            <ArrowLeft />
            {backLabel}
          </Button>
          <Button type="submit" disabled={busy || reorderInvalid}>
            {busy ? <Spinner /> : null}
            {submitLabel}
          </Button>
        </div>
      ) : (
        <DialogFooter className="pt-1">
          {onCancel ? (
            <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
              {cancelLabel}
            </Button>
          ) : null}
          <Button type="submit" disabled={busy || reorderInvalid}>
            {busy ? <Spinner /> : null}
            {submitLabel}
          </Button>
        </DialogFooter>
      )}
    </form>
  );
}

/** Standalone dialog wrapper around `CreateStockItemForm` that resets state on open. */
export function CreateStockItemDialog({
  open,
  onOpenChange,
  title,
  description,
  categoryKind = "stock",
  ...formProps
}: Omit<CreateStockItemFormProps, "onCancel" | "onBack"> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: ReactNode;
  description?: ReactNode;
}) {
  const defaultTitle = categoryKind === "both" ? "New inventory item" : "New stock item";
  const defaultDescription =
    categoryKind === "both"
      ? "Add this item to inventory first. It will be selected automatically so you can continue."
      : "Starts at zero. Record a receipt to add units.";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title ?? defaultTitle}</DialogTitle>
          <DialogDescription>{description ?? defaultDescription}</DialogDescription>
        </DialogHeader>
        {open ? (
          <CreateStockItemForm
            categoryKind={categoryKind}
            onCancel={() => onOpenChange(false)}
            {...formProps}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
