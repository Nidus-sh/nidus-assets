import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  EQUIPMENT_REQUEST_KINDS,
  EQUIPMENT_REQUEST_KIND_LABELS,
  formatMinor,
  readConvexError,
  type EquipmentRequestKind,
} from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import { Archive, ArchiveRestore, Plus, ShoppingCart } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { MoneyFields, moneyDraft, readMoney } from "~/components/money-fields";
import { OptionSelect } from "~/components/option-select";
import { Section, TableFrame, TableMessage } from "~/components/page-kit";
import { shiftDay, todayDay } from "~/components/projects-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";
import { VendorInput } from "~/components/vendor-picker";

export function HardwareCatalogPanel() {
  const [includeArchived, setIncludeArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const data = useQuery(api.catalogItems.list, { includeInactive: true, includeArchived });
  const setArchived = useMutation(api.catalogItems.setArchived);

  if (!data?.canManage) return null;

  return (
    <Section
      title={`Hardware catalog (${data.items.length})`}
      description="Curated standard hardware options that staff can pick on My equipment to prefill requests."
      actions={
        <div className="flex flex-wrap items-center gap-3">
          <CheckField
            id="catalog-show-archived"
            label="Show archived"
            checked={includeArchived}
            onCheckedChange={setIncludeArchived}
          />
          <Button type="button" size="sm" variant="outline" onClick={() => setCreating(true)}>
            <Plus />
            Add catalog item
          </Button>
        </div>
      }
    >
      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Item</TableHead>
              <TableHead className="hidden sm:table-cell">Category / Type</TableHead>
              <TableHead className="hidden md:table-cell">Vendor</TableHead>
              <TableHead className="text-right">Est. cost</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.items.length === 0 ? (
              <TableMessage colSpan={5}>No catalog items yet. Add standard laptops, monitors, or accessories.</TableMessage>
            ) : (
              data.items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-2 font-medium">
                      <span>{item.name}</span>
                      {item.isArchived ? (
                        <ToneBadge tone="muted">Archived</ToneBadge>
                      ) : !item.isActive ? (
                        <ToneBadge tone="warn">Hidden</ToneBadge>
                      ) : null}
                      {item.departmentTag ? <ToneBadge tone="neutral">{item.departmentTag}</ToneBadge> : null}
                    </div>
                    {item.specs ? <div className="text-xs text-muted-foreground">{item.specs}</div> : null}
                  </TableCell>
                  <TableCell className="hidden text-sm sm:table-cell">
                    {[item.categoryName, item.kindLabel].filter(Boolean).join(" · ")}
                  </TableCell>
                  <TableCell className="hidden text-sm text-muted-foreground md:table-cell">
                    {item.vendor ?? "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {item.estimatedCostMinor !== null && item.currency
                      ? formatMinor(item.estimatedCostMinor, item.currency)
                      : "—"}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        void setArchived({ itemId: item.id, isArchived: !item.isArchived })
                          .then(() => toast.success(item.isArchived ? "Catalog item restored." : "Catalog item archived."))
                          .catch((e: unknown) => toast.error(readConvexError(e, "Could not update catalog item.")));
                      }}
                    >
                      {item.isArchived ? <ArchiveRestore /> : <Archive />}
                      {item.isArchived ? "Restore" : "Archive"}
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </TableFrame>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Add hardware catalog item</DialogTitle>
            <DialogDescription>Standard equipment staff can pick when requesting hardware.</DialogDescription>
          </DialogHeader>
          {creating ? <CatalogItemForm onDone={() => setCreating(false)} /> : null}
        </DialogContent>
      </Dialog>
    </Section>
  );
}

function CatalogItemForm({ onDone }: { onDone: () => void }) {
  const save = useMutation(api.catalogItems.save);
  const categories = useQuery(api.categories.list, {});
  const assetCategories = (categories?.categories ?? []).filter((c) => !c.isArchived && c.kind !== "stock");

  const [name, setName] = useState("");
  const [kind, setKind] = useState<EquipmentRequestKind>("new_hardware");
  const [categoryId, setCategoryId] = useState("");
  const [specs, setSpecs] = useState("");
  const [description, setDescription] = useState("");
  const [vendor, setVendor] = useState("");
  const [vendorId, setVendorId] = useState<Id<"vendors"> | undefined>(undefined);
  const [departmentTag, setDepartmentTag] = useState("");
  const [price, setPrice] = useState(() => moneyDraft(undefined, "USD"));
  const [busy, setBusy] = useState(false);

  const money = readMoney(price, "Estimated cost");

  async function submit() {
    if (!money.ok) return;
    setBusy(true);
    try {
      await save({
        name: name.trim(),
        kind,
        ...(categoryId ? { categoryId: categoryId as Id<"categories"> } : {}),
        specs: specs.trim() || undefined,
        description: description.trim() || undefined,
        vendor: vendor.trim() || undefined,
        ...(vendorId ? { vendorId } : {}),
        departmentTag: departmentTag.trim() || undefined,
        ...(money.value ? { estimatedCostMinor: money.value.minor, currency: money.value.currency } : {}),
        isActive: true,
      });
      toast.success("Catalog item added.");
      onDone();
    } catch (error) {
      toast.error(readConvexError(error, "Could not save catalog item."));
      setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field>
        <FieldLabel htmlFor="cat-name">Item name</FieldLabel>
        <Input
          id="cat-name"
          required
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Engineering MacBook Pro 16, 27-inch USB-C Monitor…"
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel>Request type</FieldLabel>
          <OptionSelect
            value={kind}
            onValueChange={(v) => setKind(v as EquipmentRequestKind)}
            options={EQUIPMENT_REQUEST_KINDS.map((k) => ({ value: k, label: EQUIPMENT_REQUEST_KIND_LABELS[k] }))}
          />
        </Field>
        <Field>
          <FieldLabel>Asset category (optional)</FieldLabel>
          <OptionSelect
            value={categoryId}
            onValueChange={setCategoryId}
            options={[{ value: "", label: "None" }, ...assetCategories.map((c) => ({ value: c.id, label: c.name }))]}
          />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="cat-specs">Specs summary (optional)</FieldLabel>
        <Input
          id="cat-specs"
          maxLength={400}
          value={specs}
          onChange={(e) => setSpecs(e.target.value)}
          placeholder="M4 Pro · 36GB RAM · 1TB SSD"
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="cat-vendor">Preferred vendor (optional)</FieldLabel>
          <VendorInput
            id="cat-vendor"
            value={vendor}
            onChange={(val, id) => {
              setVendor(val);
              setVendorId(id);
            }}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="cat-dept">Team / department tag (optional)</FieldLabel>
          <Input
            id="cat-dept"
            maxLength={60}
            value={departmentTag}
            onChange={(e) => setDepartmentTag(e.target.value)}
            placeholder="Engineering, All staff…"
          />
        </Field>
      </div>
      <MoneyFields id="cat-price" label="Estimated unit cost (optional)" value={price} onChange={setPrice} />
      <Field>
        <FieldLabel htmlFor="cat-desc">Notes for staff (optional)</FieldLabel>
        <Textarea id="cat-desc" rows={2} maxLength={600} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !name.trim() || !money.ok}>
          Add item
        </Button>
      </DialogFooter>
    </form>
  );
}

export function CreatePoFromRequestDialog({
  request,
  onClose,
  onCreated,
}: {
  request: {
    id: Id<"equipmentRequests">;
    title: string;
    categoryId: Id<"categories"> | null;
  } | null;
  onClose: () => void;
  onCreated: (orderId: Id<"purchaseOrders">) => void;
}) {
  const createFromRequest = useMutation(api.purchaseOrders.createFromRequest);
  const categories = useQuery(api.categories.list, request ? {} : "skip");
  const assetCategories = (categories?.categories ?? []).filter((c) => !c.isArchived && c.kind !== "stock");

  const [number, setNumber] = useState(() => `PO-${todayDay().replace(/-/g, "")}`);
  const [vendor, setVendor] = useState("");
  const [vendorId, setVendorId] = useState<Id<"vendors"> | undefined>(undefined);
  const [costCenter, setCostCenter] = useState("IT");
  const [expectedDay, setExpectedDay] = useState(() => shiftDay(todayDay(), 14));
  const [categoryId, setCategoryId] = useState<string>(request?.categoryId ?? "");
  const [model, setModel] = useState(request?.title ?? "");
  const [quantity, setQuantity] = useState("1");
  const [price, setPrice] = useState(() => moneyDraft(undefined, "USD"));
  const [busy, setBusy] = useState(false);

  const money = readMoney(price, "Unit cost");
  const effectiveCategory = categoryId || request?.categoryId || assetCategories[0]?.id || "";

  async function submit() {
    if (!request || !money.ok || !money.value) return;
    setBusy(true);
    try {
      const res = await createFromRequest({
        requestId: request.id,
        number: number.trim(),
        vendor: vendor.trim(),
        ...(vendorId ? { vendorId } : {}),
        expectedDay,
        costCenter: costCenter.trim(),
        currency: money.value.currency,
        ...(effectiveCategory ? { categoryId: effectiveCategory as Id<"categories"> } : {}),
        model: (model.trim() || request.title).slice(0, 120),
        quantity: Number(quantity),
        unitCostMinor: money.value.minor,
      });
      toast.success(
        res.status === "pending_approval"
          ? "Purchase order drafted and sent for approval."
          : "Purchase order created from request.",
      );
      onCreated(res.orderId);
    } catch (error) {
      toast.error(readConvexError(error, "Could not create purchase order."));
      setBusy(false);
    }
  }

  return (
    <Dialog open={request !== null} onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShoppingCart className="size-4" />
            Create PO from request
          </DialogTitle>
          <DialogDescription>{request?.title ?? ""}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="req-po-num">PO number</FieldLabel>
              <Input id="req-po-num" required value={number} onChange={(e) => setNumber(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="req-po-vendor">Vendor</FieldLabel>
              <VendorInput
                id="req-po-vendor"
                required
                value={vendor}
                onChange={(val, id) => {
                  setVendor(val);
                  setVendorId(id);
                }}
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="req-po-cc">Cost center</FieldLabel>
              <Input id="req-po-cc" required value={costCenter} onChange={(e) => setCostCenter(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="req-po-day">Expected delivery</FieldLabel>
              <Input id="req-po-day" type="date" required value={expectedDay} onChange={(e) => setExpectedDay(e.target.value)} />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel>Category</FieldLabel>
              <OptionSelect
                value={effectiveCategory}
                onValueChange={setCategoryId}
                options={assetCategories.map((c) => ({ value: c.id, label: c.name }))}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="req-po-qty">Quantity</FieldLabel>
              <Input id="req-po-qty" type="number" min={1} max={250} required value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="req-po-model">Model</FieldLabel>
            <Input
              id="req-po-model"
              required
              value={model || request?.title || ""}
              onChange={(e) => setModel(e.target.value)}
            />
          </Field>
          <MoneyFields id="req-po-cost" label="Unit cost" value={price} onChange={setPrice} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !vendor.trim() || !money.ok || !money.value || !effectiveCategory}>
              Create purchase order
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
