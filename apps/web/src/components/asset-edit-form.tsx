import { api } from "@itam/convex/api";
import {
  ASSET_CONDITIONS,
  ASSET_CONDITION_LABELS,
  ASSET_OWNERSHIP,
  ASSET_OWNERSHIP_LABELS,
  ASSET_STATUSES,
  ASSET_STATUS_LABELS,
  cleanExtraFields,
  readConvexError,
  validateMoney,
  type AssetCondition,
  type AssetOwnership,
  type AssetStatus,
  type ExtraField,
} from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { toast } from "sonner";
import {
  buildCustomFields,
  CustomFieldControl,
  isoDate,
  majorText,
  minorUnits,
  rawFromJson,
  shownValue,
  utcDateMs,
} from "~/components/category-fields";
import { ExtraFieldsEditor } from "~/components/extra-fields-editor";
import { WarrantyPresetButtons } from "~/components/warranty-presets";
import { BlockSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { CategoryPicker } from "~/components/catalog-pickers";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { VendorInput } from "~/components/vendor-picker";
import { Textarea } from "~/components/ui/textarea";

type AssetDetail = NonNullable<FunctionReturnType<typeof api.assets.get>>;

const editableStatuses = ASSET_STATUSES.filter((status) => status !== "assigned");

/**
 * Edits an asset's details, condition, and custom fields in place on its page.
 * The tag has its own dialog (it keeps the old tag as an alias), and location
 * changes go through the transfer form so they leave a history row.
 */
export function AssetEditForm({ asset, onDone }: { asset: AssetDetail; onDone: () => void }) {
  const update = useMutation(api.assets.update);
  const categories = useQuery(api.categories.list, {});
  const held = asset.status === "assigned" || asset.assigneeId !== null || asset.assigneePersonId !== null;
  const [name, setName] = useState(asset.name);
  const [categoryId, setCategoryId] = useState<string>(asset.categoryId);
  const [make, setMake] = useState(asset.make ?? "");
  const [model, setModel] = useState(asset.model ?? "");
  const [serials, setSerials] = useState(
    [...asset.serials]
      .sort((left, right) => Number(right.isPrimary) - Number(left.isPrimary))
      .map((serial) => serial.serialRaw)
      .join(", "),
  );
  const [condition, setCondition] = useState<AssetCondition>(asset.condition);
  const [status, setStatus] = useState<AssetStatus>(asset.status);
  const [ownership, setOwnership] = useState<AssetOwnership>(asset.ownership);
  const [purchaseDate, setPurchaseDate] = useState(isoDate(asset.purchaseDate));
  const [warranty, setWarranty] = useState(isoDate(asset.warrantyExpiresAt));
  const [purchaseCost, setPurchaseCost] = useState(majorText(asset.purchaseCostMinor));
  const [purchaseCurrency, setPurchaseCurrency] = useState(asset.purchaseCurrency ?? "");
  const [vendor, setVendor] = useState(asset.vendor ?? "");
  const [costCenter, setCostCenter] = useState(asset.costCenter ?? "");
  const [notes, setNotes] = useState(asset.notes ?? "");
  const [custom, setCustom] = useState<Record<string, string>>(() =>
    Object.fromEntries(asset.customFields.map((row) => [row.key, rawFromJson("text", row.valueJson)])),
  );
  const [extra, setExtra] = useState<ExtraField[]>(asset.extraFields);
  const [busy, setBusy] = useState(false);
  const category = useQuery(api.categories.get, categoryId ? { categoryId: categoryId as never } : "skip");
  const fields = (category?.fields ?? []).filter((field) => !field.isArchived);

  const assetCategories = (categories?.categories ?? []).filter(
    (item) => (!item.isArchived && item.kind !== "stock") || item.id === asset.categoryId,
  );

  function submit() {
    const purchased = utcDateMs(purchaseDate);
    const warrantyExpiresAt = utcDateMs(warranty);
    if (purchaseDate && purchased === undefined) {
      toast.error("Purchase date must be a real date.");
      return;
    }
    if (warranty && warrantyExpiresAt === undefined) {
      toast.error("Warranty date must be a real date.");
      return;
    }
    const cost = minorUnits(purchaseCost);
    if (purchaseCost.trim() && cost === undefined) {
      toast.error("Purchase cost must be a positive amount with up to two decimal places.");
      return;
    }
    const moneyError = validateMoney(cost, purchaseCurrency);
    if (moneyError) {
      toast.error(moneyError);
      return;
    }
    if (category === undefined) {
      toast.error("Category fields are still loading.");
      return;
    }
    const built = buildCustomFields(fields, custom);
    if (!built.ok) {
      toast.error(built.error);
      return;
    }
    const extraFields = cleanExtraFields(extra);
    if (!extraFields.ok) {
      toast.error(extraFields.error);
      return;
    }
    const serialList = serials
      .split(/[,\n]/)
      .map((serial) => serial.trim())
      .filter(Boolean);
    setBusy(true);
    void update({
      assetId: asset.id,
      assetTag: asset.assetTag,
      categoryId: categoryId as never,
      name,
      condition,
      status: held ? asset.status : status,
      ownership,
      serials: serialList.map((serialRaw, index) => ({ serialRaw, isPrimary: index === 0 })),
      customFields: built.values,
      extraFields: extraFields.values,
      ...(asset.locationId ? { locationId: asset.locationId } : {}),
      ...(make.trim() ? { make: make.trim() } : {}),
      ...(model.trim() ? { model: model.trim() } : {}),
      ...(vendor.trim() ? { vendor: vendor.trim() } : {}),
      costCenter: costCenter.trim() || null,
      ...(notes.trim() ? { notes: notes.trim() } : {}),
      ...(purchased !== undefined ? { purchaseDate: purchased } : {}),
      ...(warrantyExpiresAt !== undefined ? { warrantyExpiresAt } : {}),
      ...(cost !== undefined ? { purchaseCostMinor: cost, purchaseCurrency: purchaseCurrency.trim().toUpperCase() } : {}),
    })
      .then(() => {
        toast.success("Asset saved");
        onDone();
      })
      .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the asset.")))
      .finally(() => setBusy(false));
  }

  return (
    <form
      className="flex flex-col gap-5 rounded-lg border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <FieldGroup className="grid gap-3 md:grid-cols-2">
        <Field className="md:col-span-2">
          <FieldLabel htmlFor="edit-name">Name</FieldLabel>
          <Input id="edit-name" value={name} onChange={(event) => setName(event.target.value)} required autoComplete="off" />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-condition">Condition</FieldLabel>
          <OptionSelect
            id="edit-condition"
            value={condition}
            onValueChange={(value) => setCondition(value as AssetCondition)}
            options={ASSET_CONDITIONS.map((value) => ({ value, label: ASSET_CONDITION_LABELS[value] }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-status">Status</FieldLabel>
          {held ? (
            <>
              <Input id="edit-status" value={ASSET_STATUS_LABELS[asset.status]} disabled />
              <FieldDescription>Return the asset to change its status.</FieldDescription>
            </>
          ) : (
            <OptionSelect
              id="edit-status"
              value={status}
              onValueChange={(value) => setStatus(value as AssetStatus)}
              options={editableStatuses.map((value) => ({ value, label: ASSET_STATUS_LABELS[value] }))}
            />
          )}
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-category">Category</FieldLabel>
          <CategoryPicker
            id="edit-category"
            kind="asset"
            value={categoryId}
            onValueChange={(value) => {
              setCategoryId(value);
              setCustom({});
            }}
            categories={assetCategories}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-serials">Serials</FieldLabel>
          <Input
            id="edit-serials"
            value={serials}
            onChange={(event) => setSerials(event.target.value)}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="characters"
            spellCheck={false}
          />
          <FieldDescription>Separate with commas. The first is the primary serial.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-make">Make</FieldLabel>
          <Input id="edit-make" value={make} onChange={(event) => setMake(event.target.value)} autoComplete="off" />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-model">Model</FieldLabel>
          <Input id="edit-model" value={model} onChange={(event) => setModel(event.target.value)} autoComplete="off" />
        </Field>
        <OwnershipField id="edit-ownership" value={ownership} onValueChange={setOwnership} />
        <Field>
          <FieldLabel htmlFor="edit-purchased">Purchase date</FieldLabel>
          <Input id="edit-purchased" type="date" value={purchaseDate} onChange={(event) => setPurchaseDate(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-warranty">Warranty ends</FieldLabel>
          <Input id="edit-warranty" type="date" value={warranty} onChange={(event) => setWarranty(event.target.value)} />
          <WarrantyPresetButtons baseDate={purchaseDate} onPick={setWarranty} />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-cost">{costLabel(ownership)}</FieldLabel>
          <Input
            id="edit-cost"
            inputMode="decimal"
            value={purchaseCost}
            onChange={(event) => setPurchaseCost(event.target.value)}
            placeholder="1299.00"
            autoComplete="off"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-currency">Currency</FieldLabel>
          <Input
            id="edit-currency"
            value={purchaseCurrency}
            onChange={(event) => setPurchaseCurrency(event.target.value.toUpperCase())}
            placeholder="USD"
            maxLength={3}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-vendor">Vendor</FieldLabel>
          <VendorInput id="edit-vendor" value={vendor} onChange={(val) => setVendor(val)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-cost-center">Cost center</FieldLabel>
          <Input
            id="edit-cost-center"
            value={costCenter}
            maxLength={64}
            autoComplete="off"
            placeholder={!asset.costCenter && asset.chargedCostCenter ? `Holder's: ${asset.chargedCostCenter}` : "Holder's cost center"}
            onChange={(event) => setCostCenter(event.target.value)}
          />
        </Field>
      </FieldGroup>

      {categoryId && category === undefined ? <BlockSkeleton lines={2} label="Loading category fields…" /> : null}
      {fields.length > 0 ? (
        <div className="flex flex-col gap-3 border-t pt-4">
          <h3 className="text-sm font-medium">Category fields</h3>
          <FieldGroup className="grid gap-3 md:grid-cols-2">
            {fields.map((field) => (
              <CustomFieldControl
                key={field.key}
                idPrefix="edit-custom"
                field={field}
                value={shownValue(field, custom)}
                onChange={(value) => setCustom((current) => ({ ...current, [field.key]: value }))}
              />
            ))}
          </FieldGroup>
        </div>
      ) : null}

      <div className="flex flex-col gap-3 border-t pt-4">
        <div>
          <h3 className="text-sm font-medium">Custom fields</h3>
          <p className="text-sm text-muted-foreground">Add anything else, such as the exact desk or drawer it is in.</p>
        </div>
        <ExtraFieldsEditor idPrefix="edit-extra" value={extra} onChange={setExtra} />
      </div>

      <Field className="border-t pt-4">
        <FieldLabel htmlFor="edit-notes">Notes</FieldLabel>
        <Textarea id="edit-notes" value={notes} onChange={(event) => setNotes(event.target.value)} />
      </Field>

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

/** Purchase cost reads as a buyout value for gear the company doesn't own. */
export function costLabel(ownership: AssetOwnership) {
  return ownership === "owned" ? "Purchase cost" : "Buyout value";
}

/** Owned, leased, rented or vendor-managed. Only owned assets depreciate. */
export function OwnershipField({
  id,
  value,
  onValueChange,
}: {
  id: string;
  value: AssetOwnership;
  onValueChange: (value: AssetOwnership) => void;
}) {
  return (
    <Field className="md:col-span-2">
      <FieldLabel htmlFor={id}>Ownership</FieldLabel>
      <OptionSelect
        id={id}
        value={value}
        onValueChange={(next) => onValueChange(next as AssetOwnership)}
        options={ASSET_OWNERSHIP.map((option) => ({ value: option, label: ASSET_OWNERSHIP_LABELS[option] }))}
      />
      <FieldDescription>
        {value === "owned"
          ? "Owned assets depreciate."
          : "Not depreciated. Keep the lease terms on a lease contract and link this asset to it."}
      </FieldDescription>
    </Field>
  );
}
