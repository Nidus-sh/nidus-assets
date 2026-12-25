import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { kitCart, readConvexError } from "@itam/shared";
import { useNavigate } from "@tanstack/react-router";
import { useConvex, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Camera, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CameraScanner } from "~/routes/_app/scan";
import { ConfirmDialog } from "./confirm-dialog";
import { ItemSearchPicker } from "./item-search-picker";
import { BlockSkeleton } from "./loading";
import { OptionSelect } from "./option-select";
import { Section } from "./page-kit";
import { PersonPicker, type PickedPerson } from "./person-picker";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Field, FieldLabel } from "./ui/field";
import { Input } from "./ui/input";

type Kit = FunctionReturnType<typeof api.kits.list>["kits"][number];
type Target = { userId: Id<"users"> } | { personId: Id<"directoryPeople"> };
type Pick = NonNullable<FunctionReturnType<typeof api.kits.scan>>;

export function Kits() {
  const data = useQuery(api.kits.list, {});
  const [editing, setEditing] = useState<Kit | "new" | null>(null);
  const [issuing, setIssuing] = useState<Kit | null>(null);
  return (
    <Section
      title="Kits"
      description="Save a set of assets and stock to hand out together on one receipt."
      actions={
        data?.canManage ? (
          <Button onClick={() => setEditing("new")}>
            <Plus />
            New kit
          </Button>
        ) : null
      }
    >
      {!data ? (
        <BlockSkeleton lines={3} label="Loading kits…" />
      ) : !data.kits.length ? (
        <p className="text-sm text-muted-foreground">No kits yet.</p>
      ) : (
        <ul className="divide-y rounded-lg border bg-card text-card-foreground">
          {data.kits.map((kit) => (
            <li key={kit.id} className="flex flex-wrap items-center gap-2 p-3">
              <div className="mr-auto">
                <div className="font-medium">{kit.name}</div>
                <div className="text-sm text-muted-foreground">
                  {kit.assetCount} assets · {kit.stockCount} stock units
                </div>
              </div>
              {data.canManage ? (
                <Button size="sm" variant="outline" onClick={() => setEditing(kit)}>
                  Edit
                </Button>
              ) : null}
              {kit.canIssue ? (
                <Button size="sm" onClick={() => setIssuing(kit)}>
                  Check out
                </Button>
              ) : (
                <span className="text-sm text-muted-foreground">Requires permission to issue every item</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing ? <KitEditor kit={editing === "new" ? null : editing} close={() => setEditing(null)} /> : null}
      {issuing ? <KitCheckout initial={issuing.id} close={() => setIssuing(null)} /> : null}
    </Section>
  );
}

function KitEditor({ kit, close }: { kit: Kit | null; close: () => void }) {
  const categories = useQuery(api.categories.list, {});
  const items = useQuery(api.stock.search, { query: "" });
  const save = useMutation(api.kits.save);
  const archive = useMutation(api.kits.archive);
  const [name, setName] = useState(kit?.name ?? "");
  const [assets, setAssets] = useState(
    (kit?.definition?.assets ?? []).map((line) => ({ ...line, quantity: String(line.quantity) })),
  );
  const [stock, setStock] = useState(
    (kit?.definition?.stock ?? []).map((line) => ({ ...line, quantity: String(line.quantity), label: "" })),
  );
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    try {
      await save({
        kitId: kit?.id,
        name,
        assets: assets.map((line) => ({ ...line, quantity: Number(line.quantity) })),
        stock: stock.map(({ stockItemId, quantity }) => ({ stockItemId, quantity: Number(quantity) })),
      });
      toast.success("Kit saved.");
      close();
    } catch (error) {
      toast.error(readConvexError(error, "Could not update the kit."));
      setBusy(false);
    }
  }
  async function archiveKit() {
    if (!kit) return;
    setBusy(true);
    try {
      await archive({ kitId: kit.id });
      toast.success("Kit archived.");
      close();
    } catch (error) {
      toast.error(readConvexError(error, "Could not archive the kit."));
      setBusy(false);
      return false;
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{kit ? "Edit kit" : "New kit"}</DialogTitle>
          <DialogDescription>
            Choose what each person gets. Pick the actual tags and stock locations at checkout.
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="kit-name">Kit name</FieldLabel>
          <Input
            id="kit-name"
            value={name}
            maxLength={120}
            placeholder="New hire"
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel>Assets</FieldLabel>
          {assets.map((line, i) => {
            const patch = (change: Partial<typeof line>) => setAssets(assets.map((a, j) => (i === j ? { ...a, ...change } : a)));
            return (
              <div key={i} className="grid grid-cols-[1fr_5rem_auto] gap-2 sm:grid-cols-[1fr_1fr_5rem_auto]">
                <OptionSelect
                  ariaLabel="Asset category"
                  className="col-span-3 sm:col-span-1"
                  value={line.categoryId}
                  onValueChange={(value) => patch({ categoryId: value as Id<"categories"> })}
                  options={[
                    { value: "", label: "Choose category" },
                    ...(categories?.categories ?? [])
                      .filter((c) => c.kind !== "stock")
                      .map((c) => ({ value: c.id, label: c.name })),
                  ]}
                />
                <Input
                  aria-label="Exact model (optional)"
                  placeholder="Any model"
                  maxLength={200}
                  value={line.model ?? ""}
                  onChange={(e) => patch({ model: e.target.value })}
                />
                <Input
                  aria-label="Asset quantity"
                  type="number"
                  min={1}
                  value={line.quantity}
                  onChange={(e) => patch({ quantity: e.target.value })}
                />
                <Button
                  variant="ghost"
                  aria-label="Remove asset line"
                  onClick={() => setAssets(assets.filter((_, j) => i !== j))}
                >
                  <Trash2 />
                </Button>
              </div>
            );
          })}
          <Button variant="outline" onClick={() => setAssets([...assets, { categoryId: "" as Id<"categories">, quantity: "1" }])}>
            <Plus />
            Add asset category
          </Button>
        </Field>
        <Field>
          <FieldLabel>Stock</FieldLabel>
          {stock.map((line, i) => {
            const item = items?.items.find((row) => row.id === line.stockItemId);
            return (
              <div key={line.stockItemId} className="flex items-center gap-2">
                <span className="mr-auto text-sm">
                  {line.label || (item ? `${item.sku} · ${item.name}` : "Unavailable stock item")}
                </span>
                <Input
                  className="w-20"
                  aria-label="Stock quantity"
                  type="number"
                  min={1}
                  value={line.quantity}
                  onChange={(e) => setStock(stock.map((s, j) => (i === j ? { ...s, quantity: e.target.value } : s)))}
                />
                <Button variant="ghost" aria-label="Remove stock line" onClick={() => setStock(stock.filter((_, j) => i !== j))}>
                  <Trash2 />
                </Button>
              </div>
            );
          })}
          <ItemSearchPicker
            kind="stock"
            selected={null}
            placeholder="Add stock by SKU or name"
            excludeIds={stock.map((s) => s.stockItemId)}
            onPick={(hit) =>
              setStock([...stock, { stockItemId: hit.id as Id<"stockItems">, label: `${hit.code} · ${hit.name}`, quantity: "1" }])
            }
          />
        </Field>
        <DialogFooter>
          {kit ? (
            <ConfirmDialog
              trigger={
                <Button type="button" className="mr-auto" variant="ghost" disabled={busy}>
                  Archive kit
                </Button>
              }
              title={`Archive “${kit.name}”?`}
              description="It will no longer be available for checkout. Existing receipts and assignments stay intact."
              confirmLabel="Archive kit"
              destructive
              onConfirm={archiveKit}
            />
          ) : null}
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={busy || !name.trim() || !(assets.length + stock.length) || assets.some((a) => !a.categoryId)}
            onClick={() => void submit()}
          >
            Save kit
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function KitCheckout({
  initial,
  taskId,
  target,
  close,
}: {
  initial?: Id<"kits">;
  taskId?: Id<"lifecycleTasks">;
  target?: Target;
  close: () => void;
}) {
  const data = useQuery(api.kits.list, {});
  const [id, setId] = useState(initial);
  const [person, setPerson] = useState<PickedPerson | null>(null);
  const recipient =
    target ?? (person?.userId ? { userId: person.userId } : person?.personId ? { personId: person.personId } : null);
  const details = useQuery(api.receipts.candidates, recipient ?? "skip");
  const options = data?.kits.filter((row) => row.canIssue);
  const selected = options?.find((row) => row.id === id);
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            Check out {selected?.name ?? "a kit"}
            {details?.recipientName ? ` to ${details.recipientName}` : ""}
          </DialogTitle>
          <DialogDescription>Assign every asset and issue the stock together on one receipt.</DialogDescription>
        </DialogHeader>
        {!target ? <PersonPicker value={person} onChange={setPerson} /> : null}
        {!taskId && options?.length ? (
          <OptionSelect
            ariaLabel="Kit"
            value={id ?? ""}
            placeholder="Choose kit"
            onValueChange={(value) => setId(value as Id<"kits">)}
            options={options.map((row) => ({ value: row.id, label: row.name }))}
          />
        ) : null}
        {options && (!options.length || (id && !selected)) ? (
          <p className="text-sm">No kit available to issue. Check Inventory → Kits.</p>
        ) : null}
        {details && !details.reachable ? <p className="text-sm text-destructive">{details.reason}</p> : null}
        {selected ? (
          <KitLines
            key={`${selected.id}:${selected.revision}`}
            kitId={selected.id}
            taskId={taskId}
            target={details?.reachable ? recipient : null}
            close={close}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function KitLines({
  kitId,
  taskId,
  target,
  close,
}: {
  kitId: Id<"kits">;
  taskId?: Id<"lifecycleTasks">;
  target: Target | null;
  close: () => void;
}) {
  const kit = useQuery(api.kits.prepare, { kitId });
  const convex = useConvex();
  const checkout = useMutation(api.receipts.checkout);
  const navigate = useNavigate();
  const [picks, setPicks] = useState<Record<number, Pick | undefined>>({});
  const [sources, setSources] = useState<Record<string, Id<"locations">>>({});
  const [camera, setCamera] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  if (kit === undefined) return <BlockSkeleton lines={4} bordered={false} label="Loading kit items…" />;
  if (!kit) return <p>Some items are unavailable. Check the kit and your location access.</p>;
  const cart = kitCart(kit, picks, sources);

  async function scan(i: number, line: number, tag: string) {
    setCamera(null);
    if (!tag.trim()) return;
    setBusy(true);
    try {
      const hit = await convex.query(api.kits.scan, { kitId, line, tag });
      if (!hit) return toast.error("That tag does not match a free asset for this line.");
      if (Object.values(picks).some((p) => p?.id === hit.id)) return toast.error("That asset is already in the kit.");
      setPicks({ ...picks, [i]: hit });
    } catch (error) {
      toast.error(readConvexError(error, "Could not look up this tag."));
    } finally {
      setBusy(false);
    }
  }

  async function submit(signInPerson: boolean) {
    if (!target || !kit || !cart.checkout) return;
    setBusy(true);
    try {
      const result = await checkout({
        ...target,
        ...cart.checkout,
        kit: { kitId, revision: kit.revision, taskId },
        note: kit.name,
        signInPerson,
      });
      close();
      void navigate({
        to: signInPerson ? "/receipts/$receiptId/sign" : "/receipts/$receiptId",
        params: { receiptId: result.receiptId },
      });
    } catch (error) {
      toast.error(readConvexError(error, "Could not check out this kit."));
      setBusy(false);
    }
  }

  return (
    <>
      {cart.assets.map((slot, i) => (
        <Field key={i}>
          <FieldLabel htmlFor={`asset-${i}`}>{slot.label}</FieldLabel>
          <div className="grid gap-2 sm:grid-cols-2">
            <OptionSelect
              id={`asset-${i}`}
              value={slot.choice?.id ?? ""}
              disabled={busy}
              options={[
                { value: "", label: slot.options.length ? "Choose asset" : "No matches listed" },
                ...slot.options.map((o) => ({ value: o.id, label: o.label })),
              ]}
              onValueChange={(id) => setPicks({ ...picks, [i]: slot.options.find((o) => o.id === id) })}
            />
            <form
              className="flex gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                const tag = String(new FormData(e.currentTarget).get("tag") ?? "");
                e.currentTarget.reset();
                void scan(i, slot.line, tag);
              }}
            >
              <Input name="tag" aria-label={`Scan ${slot.label}`} placeholder="Scan or enter tag" disabled={busy} />
              <Button type="submit" variant="outline" disabled={busy}>
                Use
              </Button>
              <Button
                type="button"
                variant="outline"
                aria-label="Scan with camera"
                disabled={busy}
                onClick={() => setCamera(camera === i ? null : i)}
              >
                <Camera />
              </Button>
            </form>
          </div>
          {camera === i ? <CameraScanner onCode={(code) => void scan(i, slot.line, code)} /> : null}
        </Field>
      ))}
      {cart.stock.map((line) => (
        <Field key={line.stockItemId}>
          <FieldLabel htmlFor={line.stockItemId}>{line.label}</FieldLabel>
          {line.locations.length ? (
            <OptionSelect
              id={line.stockItemId}
              placeholder="Issue from…"
              value={line.location?.id ?? ""}
              disabled={busy}
              options={line.locations.map((o) => ({ value: o.id, label: o.label }))}
              onValueChange={(id) => setSources({ ...sources, [line.stockItemId]: id as Id<"locations"> })}
            />
          ) : (
            <p className="text-sm text-destructive">No location has enough stock.</p>
          )}
        </Field>
      ))}
      <DialogFooter>
        <Button variant="outline" disabled={busy || !target || !cart.checkout} onClick={() => void submit(true)}>
          Check out and sign here
        </Button>
        <Button disabled={busy || !target || !cart.checkout} onClick={() => void submit(false)}>
          Check out and send receipt
        </Button>
      </DialogFooter>
    </>
  );
}
