import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  VENDOR_KINDS,
  VENDOR_KIND_LABELS,
  readConvexError,
  vendorMatchKeys,
  vendorNameKey,
  type VendorKind,
} from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import { useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { OptionSelect } from "~/components/option-select";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";

export type VendorOption = {
  id: Id<"vendors">;
  name: string;
  kind: VendorKind;
  aliases: string[];
  rmaPortalUrl: string | null;
  rmaInstructions: string | null;
  supportUrl: string | null;
  supportEmail: string | null;
  supportPhone: string | null;
};

/**
 * Reusable vendor input with native datalist autocomplete against the company's
 * active vendors. Typing a saved vendor name or alias resolves its `vendorId`;
 * typing any other name keeps free-text entry frictionless.
 */
export function VendorInput({
  id,
  name,
  value,
  onChange,
  onSelectVendor,
  placeholder = "Dell, CDW, Apple…",
  required,
  disabled,
}: {
  id?: string;
  name?: string;
  value: string;
  onChange: (value: string, vendorId?: Id<"vendors">) => void;
  onSelectVendor?: (vendor: VendorOption | null) => void;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
}) {
  const listId = useId();
  const options = useQuery(api.vendors.options, {});

  const byKey = useMemo(() => {
    const map = new Map<string, VendorOption>();
    for (const option of options ?? []) {
      for (const k of vendorMatchKeys(option)) {
        if (!map.has(k)) map.set(k, option);
      }
    }
    return map;
  }, [options]);

  return (
    <>
      <Input
        id={id}
        name={name}
        list={listId}
        value={value}
        required={required}
        disabled={disabled}
        autoComplete="organization"
        placeholder={placeholder}
        onChange={(event) => {
          const next = event.target.value;
          const match = byKey.get(vendorNameKey(next)) ?? null;
          onChange(next, match?.id);
          onSelectVendor?.(match);
        }}
      />
      <datalist id={listId}>
        {(options ?? []).map((option) => (
          <option key={option.id} value={option.name} />
        ))}
      </datalist>
    </>
  );
}

export type VendorDraft = {
  name: string;
  kind: VendorKind;
  aliasesText: string;
  website: string;
  supportUrl: string;
  accountNumber: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  supportEmail: string;
  supportPhone: string;
  paymentTerms: string;
  rmaPortalUrl: string;
  rmaInstructions: string;
  notes: string;
};

export function emptyVendor(): VendorDraft {
  return {
    name: "",
    kind: "hardware",
    aliasesText: "",
    website: "",
    supportUrl: "",
    accountNumber: "",
    contactName: "",
    contactEmail: "",
    contactPhone: "",
    supportEmail: "",
    supportPhone: "",
    paymentTerms: "",
    rmaPortalUrl: "",
    rmaInstructions: "",
    notes: "",
  };
}

export function VendorForm({
  vendorId,
  initial,
  onDone,
}: {
  vendorId?: Id<"vendors">;
  initial: VendorDraft;
  onDone: (vendorId: Id<"vendors">) => void;
}) {
  const create = useMutation(api.vendors.create);
  const update = useMutation(api.vendors.update);
  const [draft, setDraft] = useState(initial);
  const [pending, setPending] = useState(false);

  const set = <K extends keyof VendorDraft>(key: K, value: VendorDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  async function save() {
    setPending(true);
    try {
      const aliases = draft.aliasesText
        .split(/[,\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const fields = {
        name: draft.name,
        kind: draft.kind,
        aliases: aliases.length > 0 ? aliases : undefined,
        website: draft.website.trim() || undefined,
        supportUrl: draft.supportUrl.trim() || undefined,
        accountNumber: draft.accountNumber.trim() || undefined,
        contactName: draft.contactName.trim() || undefined,
        contactEmail: draft.contactEmail.trim() || undefined,
        contactPhone: draft.contactPhone.trim() || undefined,
        supportEmail: draft.supportEmail.trim() || undefined,
        supportPhone: draft.supportPhone.trim() || undefined,
        paymentTerms: draft.paymentTerms.trim() || undefined,
        rmaPortalUrl: draft.rmaPortalUrl.trim() || undefined,
        rmaInstructions: draft.rmaInstructions.trim() || undefined,
        notes: draft.notes.trim() || undefined,
      };
      if (vendorId) {
        await update({ vendorId, ...fields });
        toast.success("Vendor saved.");
        onDone(vendorId);
      } else {
        const created = await create(fields);
        toast.success("Vendor added.");
        onDone(created.vendorId);
      }
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not save the vendor."));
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
          <FieldLabel htmlFor="vendor-name">Name</FieldLabel>
          <Input
            id="vendor-name"
            value={draft.name}
            onChange={(event) => set("name", event.target.value)}
            placeholder="Dell Technologies"
            required
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="vendor-kind">Type</FieldLabel>
          <OptionSelect
            id="vendor-kind"
            value={draft.kind}
            onValueChange={(value) => set("kind", value as VendorKind)}
            options={VENDOR_KINDS.map((kind) => ({ value: kind, label: VENDOR_KIND_LABELS[kind] }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="vendor-account">Account number</FieldLabel>
          <Input
            id="vendor-account"
            value={draft.accountNumber}
            onChange={(event) => set("accountNumber", event.target.value)}
            placeholder="Optional"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="vendor-terms">Payment terms</FieldLabel>
          <Input
            id="vendor-terms"
            value={draft.paymentTerms}
            onChange={(event) => set("paymentTerms", event.target.value)}
            placeholder="Net 30"
          />
        </Field>
        <Field className="sm:col-span-2">
          <FieldLabel htmlFor="vendor-aliases">Alternate names (aliases)</FieldLabel>
          <Input
            id="vendor-aliases"
            value={draft.aliasesText}
            onChange={(event) => set("aliasesText", event.target.value)}
            placeholder="Dell, Dell depot, Dell Inc."
          />
          <FieldDescription>
            Comma-separated names used on older assets, invoices, or repairs so they roll up under this vendor.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="vendor-website">Website</FieldLabel>
          <Input
            id="vendor-website"
            value={draft.website}
            onChange={(event) => set("website", event.target.value)}
            placeholder="https://www.dell.com"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="vendor-support-url">Support portal</FieldLabel>
          <Input
            id="vendor-support-url"
            value={draft.supportUrl}
            onChange={(event) => set("supportUrl", event.target.value)}
            placeholder="https://www.dell.com/support"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="vendor-contact-name">Account rep</FieldLabel>
          <Input
            id="vendor-contact-name"
            value={draft.contactName}
            onChange={(event) => set("contactName", event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="vendor-contact-email">Account rep email</FieldLabel>
          <Input
            id="vendor-contact-email"
            type="email"
            value={draft.contactEmail}
            onChange={(event) => set("contactEmail", event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="vendor-contact-phone">Account rep phone</FieldLabel>
          <Input
            id="vendor-contact-phone"
            value={draft.contactPhone}
            onChange={(event) => set("contactPhone", event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="vendor-support-phone">Support phone</FieldLabel>
          <Input
            id="vendor-support-phone"
            value={draft.supportPhone}
            onChange={(event) => set("supportPhone", event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="vendor-support-email">Support email</FieldLabel>
          <Input
            id="vendor-support-email"
            type="email"
            value={draft.supportEmail}
            onChange={(event) => set("supportEmail", event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="vendor-rma-url">RMA portal URL</FieldLabel>
          <Input
            id="vendor-rma-url"
            value={draft.rmaPortalUrl}
            onChange={(event) => set("rmaPortalUrl", event.target.value)}
            placeholder="https://..."
          />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="vendor-rma-instructions">RMA instructions</FieldLabel>
        <Textarea
          id="vendor-rma-instructions"
          rows={2}
          value={draft.rmaInstructions}
          onChange={(event) => set("rmaInstructions", event.target.value)}
          placeholder="Packaging rules, advance replacement steps, or required warranty info…"
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="vendor-notes">Notes</FieldLabel>
        <Textarea
          id="vendor-notes"
          rows={2}
          value={draft.notes}
          onChange={(event) => set("notes", event.target.value)}
        />
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="submit" disabled={pending || !draft.name.trim()}>
          {pending ? "Saving…" : vendorId ? "Save changes" : "Add vendor"}
        </Button>
      </div>
    </form>
  );
}
