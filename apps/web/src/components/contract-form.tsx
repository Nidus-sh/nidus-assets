import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { CONTRACT_KINDS, CONTRACT_KIND_LABELS, LICENSE_BILLING, LICENSE_BILLING_LABELS, readConvexError, type ContractKind, type LicenseBilling } from "@itam/shared";
import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { costToMinor } from "~/components/license-form";
import { OptionSelect } from "~/components/option-select";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { VendorInput } from "~/components/vendor-picker";

export type ContractDraft = {
  name: string;
  vendor: string;
  kind: ContractKind;
  reference: string;
  coverage: string;
  startDay: string;
  endDay: string;
  noticeDays: string;
  autoRenews: boolean;
  cost: string;
  currency: string;
  billing: LicenseBilling | "";
  notes: string;
};

export function emptyContract(): ContractDraft {
  return {
    name: "",
    vendor: "",
    kind: "support",
    reference: "",
    coverage: "",
    startDay: "",
    endDay: "",
    noticeDays: "30",
    autoRenews: false,
    cost: "",
    currency: "USD",
    billing: "yearly",
    notes: "",
  };
}

export function ContractForm({
  contractId,
  initial,
  onDone,
}: {
  contractId?: Id<"contracts">;
  initial: ContractDraft;
  onDone: (contractId: Id<"contracts">) => void;
}) {
  const create = useMutation(api.contracts.create);
  const update = useMutation(api.contracts.update);
  const [draft, setDraft] = useState(initial);
  const [pending, setPending] = useState(false);
  const set = <K extends keyof ContractDraft>(key: K, value: ContractDraft[K]) => setDraft((current) => ({ ...current, [key]: value }));

  async function save() {
    setPending(true);
    try {
      const costMinor = costToMinor(draft.cost);
      const notice = draft.noticeDays.trim();
      const fields = {
        name: draft.name,
        vendor: draft.vendor.trim() || undefined,
        kind: draft.kind,
        reference: draft.reference.trim() || undefined,
        coverage: draft.coverage.trim() || undefined,
        startDay: draft.startDay || undefined,
        endDay: draft.endDay || undefined,
        noticeDays: notice ? Number(notice) : undefined,
        autoRenews: draft.autoRenews,
        costMinor,
        currency: costMinor !== undefined ? draft.currency.trim().toUpperCase() : undefined,
        billing: draft.billing || undefined,
        notes: draft.notes.trim() || undefined,
      };
      if (contractId) {
        await update({ contractId, ...fields });
        toast.success("Contract saved.");
        onDone(contractId);
      } else {
        const created = await create(fields);
        toast.success("Contract added.");
        onDone(created.contractId);
      }
    } catch (caught) {
      toast.error(readConvexError(caught, caught instanceof Error ? caught.message : "Could not save the contract."));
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
          <FieldLabel htmlFor="contract-name">Name</FieldLabel>
          <Input id="contract-name" value={draft.name} onChange={(event) => set("name", event.target.value)} placeholder="Dell ProSupport Plus" />
        </Field>
        <Field>
          <FieldLabel htmlFor="contract-vendor">Vendor</FieldLabel>
          <VendorInput id="contract-vendor" value={draft.vendor} onChange={(val) => set("vendor", val)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="contract-kind">Type</FieldLabel>
          <OptionSelect
            id="contract-kind"
            value={draft.kind}
            onValueChange={(value) => set("kind", value as ContractKind)}
            options={CONTRACT_KINDS.map((kind) => ({ value: kind, label: CONTRACT_KIND_LABELS[kind] }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="contract-reference">Contract number</FieldLabel>
          <Input id="contract-reference" value={draft.reference} onChange={(event) => set("reference", event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="contract-start">Starts</FieldLabel>
          <Input id="contract-start" type="date" value={draft.startDay} onChange={(event) => set("startDay", event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="contract-end">Ends</FieldLabel>
          <Input id="contract-end" type="date" value={draft.endDay} onChange={(event) => set("endDay", event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="contract-notice">Notice period (days)</FieldLabel>
          <Input id="contract-notice" inputMode="numeric" value={draft.noticeDays} onChange={(event) => set("noticeDays", event.target.value)} />
          <FieldDescription>How long before the end you must cancel or renegotiate. The alert counts down to that day.</FieldDescription>
        </Field>
        <div className="flex items-end pb-2">
          <CheckField id="contract-auto" label="Renews automatically" checked={draft.autoRenews} onCheckedChange={(value) => set("autoRenews", value)} />
        </div>
        <Field>
          <FieldLabel htmlFor="contract-cost">Cost</FieldLabel>
          <div className="flex gap-2">
            <Input id="contract-cost" inputMode="decimal" value={draft.cost} onChange={(event) => set("cost", event.target.value)} placeholder="0.00" />
            <Input aria-label="Currency" className="w-20" maxLength={3} value={draft.currency} onChange={(event) => set("currency", event.target.value.toUpperCase())} />
          </div>
        </Field>
        <Field>
          <FieldLabel htmlFor="contract-billing">Billed</FieldLabel>
          <OptionSelect
            id="contract-billing"
            value={draft.billing}
            onValueChange={(value) => set("billing", value as LicenseBilling | "")}
            options={[{ value: "", label: "Not set" }, ...LICENSE_BILLING.map((billing) => ({ value: billing, label: LICENSE_BILLING_LABELS[billing] }))]}
          />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="contract-coverage">Coverage</FieldLabel>
        <Textarea
          id="contract-coverage"
          value={draft.coverage}
          onChange={(event) => set("coverage", event.target.value)}
          placeholder="Covered equipment, sites, or SLA scope"
          rows={2}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="contract-notes">Notes</FieldLabel>
        <Textarea id="contract-notes" value={draft.notes} onChange={(event) => set("notes", event.target.value)} rows={3} />
      </Field>
      <div className="flex justify-end">
        <Button type="submit" disabled={pending || !draft.name.trim()}>
          {contractId ? "Save contract" : "Add contract"}
        </Button>
      </div>
    </form>
  );
}
