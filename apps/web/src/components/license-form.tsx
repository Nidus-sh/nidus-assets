import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { LICENSE_BILLING, LICENSE_BILLING_LABELS, LICENSE_KINDS, LICENSE_KIND_LABELS, readConvexError, type LicenseBilling, type LicenseKind } from "@itam/shared";
import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { OptionSelect } from "~/components/option-select";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { VendorInput } from "~/components/vendor-picker";

export type LicenseDraft = {
  name: string;
  vendor: string;
  kind: LicenseKind;
  seats: string;
  cost: string;
  currency: string;
  billing: LicenseBilling | "";
  renewalDay: string;
  autoRenews: boolean;
  notes: string;
};

export function emptyLicense(): LicenseDraft {
  return {
    name: "",
    vendor: "",
    kind: "saas",
    seats: "",
    cost: "",
    currency: "USD",
    billing: "yearly",
    renewalDay: "",
    autoRenews: true,
    notes: "",
  };
}

/** Cost text ("59.99") to minor units, or undefined when blank. Throws on nonsense. */
export function costToMinor(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) throw new Error("Enter the cost as a number, like 59.99.");
  const [whole, fraction = ""] = trimmed.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

export function minorToCostText(minor: number | null) {
  if (minor === null) return "";
  return `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;
}

export function LicenseForm({
  licenseId,
  initial,
  onDone,
}: {
  licenseId?: Id<"softwareLicenses">;
  initial: LicenseDraft;
  onDone: (licenseId: Id<"softwareLicenses">) => void;
}) {
  const create = useMutation(api.licenses.create);
  const update = useMutation(api.licenses.update);
  const [draft, setDraft] = useState(initial);
  const [pending, setPending] = useState(false);
  const set = <K extends keyof LicenseDraft>(key: K, value: LicenseDraft[K]) => setDraft((current) => ({ ...current, [key]: value }));

  async function save() {
    setPending(true);
    try {
      const seats = draft.seats.trim() ? Number(draft.seats.trim()) : undefined;
      const costMinor = costToMinor(draft.cost);
      const fields = {
        name: draft.name,
        vendor: draft.vendor.trim() || undefined,
        kind: draft.kind,
        seats,
        costMinor,
        currency: costMinor !== undefined ? draft.currency.trim().toUpperCase() : undefined,
        billing: draft.billing || undefined,
        renewalDay: draft.renewalDay || undefined,
        autoRenews: draft.autoRenews,
        notes: draft.notes.trim() || undefined,
      };
      if (licenseId) {
        await update({ licenseId, ...fields });
        toast.success("License saved.");
        onDone(licenseId);
      } else {
        const created = await create(fields);
        toast.success("License added.");
        onDone(created.licenseId);
      }
    } catch (caught) {
      toast.error(readConvexError(caught, caught instanceof Error ? caught.message : "Could not save the license."));
      setPending(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="license-name">Name</FieldLabel>
          <Input id="license-name" value={draft.name} onChange={(event) => set("name", event.target.value)} placeholder="Microsoft 365 E3" />
        </Field>
        <Field>
          <FieldLabel htmlFor="license-vendor">Vendor</FieldLabel>
          <VendorInput id="license-vendor" value={draft.vendor} onChange={(val) => set("vendor", val)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="license-kind">Type</FieldLabel>
          <OptionSelect
            id="license-kind"
            value={draft.kind}
            onValueChange={(value) => set("kind", value as LicenseKind)}
            options={LICENSE_KINDS.map((kind) => ({ value: kind, label: LICENSE_KIND_LABELS[kind] }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="license-seats">Seats</FieldLabel>
          <Input id="license-seats" inputMode="numeric" value={draft.seats} onChange={(event) => set("seats", event.target.value)} />
          <FieldDescription>Leave blank for unlimited.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="license-cost">Cost</FieldLabel>
          <div className="flex gap-2">
            <Input id="license-cost" inputMode="decimal" value={draft.cost} onChange={(event) => set("cost", event.target.value)} placeholder="0.00" />
            <Input
              aria-label="Currency"
              className="w-20"
              maxLength={3}
              value={draft.currency}
              onChange={(event) => set("currency", event.target.value.toUpperCase())}
            />
          </div>
        </Field>
        <Field>
          <FieldLabel htmlFor="license-billing">Billed</FieldLabel>
          <OptionSelect
            id="license-billing"
            value={draft.billing}
            onValueChange={(value) => set("billing", value as LicenseBilling | "")}
            options={[{ value: "", label: "Not set" }, ...LICENSE_BILLING.map((billing) => ({ value: billing, label: LICENSE_BILLING_LABELS[billing] }))]}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="license-renewal">Renews or ends on</FieldLabel>
          <Input id="license-renewal" type="date" value={draft.renewalDay} onChange={(event) => set("renewalDay", event.target.value)} />
          <FieldDescription>Listed in the weekly Renewals due alert during the 30 days before.</FieldDescription>
        </Field>
        <div className="flex items-end pb-2">
          <CheckField id="license-auto" label="Renews automatically" checked={draft.autoRenews} onCheckedChange={(value) => set("autoRenews", value)} />
        </div>
      </div>
      <Field>
        <FieldLabel htmlFor="license-notes">Notes</FieldLabel>
        <Textarea id="license-notes" value={draft.notes} onChange={(event) => set("notes", event.target.value)} rows={3} />
      </Field>
      <div className="flex justify-end">
        <Button type="submit" disabled={pending || !draft.name.trim()}>
          {licenseId ? "Save license" : "Add license"}
        </Button>
      </div>
    </form>
  );
}
