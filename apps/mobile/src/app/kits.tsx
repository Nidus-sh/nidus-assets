import { Picker } from "@expo/ui";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { kitCart } from "@itam/shared";
import { useConvex } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useRef, useState } from "react";
import { Alert } from "react-native";
import { RecipientSearch, type Recipient } from "~/components/pickers";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, Loading, NavRow, PrimaryButton, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { awaitPick } from "~/lib/pick-bus";
import { routes } from "~/lib/routes";
import { pickCode } from "~/lib/scan-bus";

type Kit = FunctionReturnType<typeof api.kits.list>["kits"][number];
type Pick = NonNullable<FunctionReturnType<typeof api.kits.scan>>;
type Selection = { kitId: Id<"kits">; taskId?: Id<"lifecycleTasks"> };
type Target = { personId: Id<"directoryPeople"> } | { userId: Id<"users"> };

export default function KitsSheet() {
  const params = useLocalSearchParams<{ userId?: string; personId?: string }>();
  const personId = (params.personId || undefined) as Id<"directoryPeople"> | undefined;
  const userId = (params.userId || undefined) as Id<"users"> | undefined;
  const data = useLive(api.kits.list, { personId });
  const [editing, setEditing] = useState<Kit | "new" | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const selected = data.data?.kits.find((row) => row.id === selection?.kitId);
  const target =
    selection?.taskId && personId
      ? { personId }
      : userId
        ? { userId }
        : personId
          ? { personId }
          : recipient?.userId
            ? { userId: recipient.userId as Id<"users"> }
            : recipient?.personId
              ? { personId: recipient.personId as Id<"directoryPeople"> }
              : null;
  if (data.status === "loading") return <Loading />;
  if (data.status === "error")
    return (
      <FormScreen>
        <ErrorNote message={data.error} />
      </FormScreen>
    );
  if (editing) return <KitEditor kit={editing === "new" ? null : editing} done={() => setEditing(null)} />;
  return (
    <>
      <SheetHeader
        title={selected?.name ?? "Kits"}
        cancelLabel={selection ? "Back" : "Close"}
        onCancel={selection ? () => setSelection(null) : undefined}
      />
      <FormScreen>
        {selection && selected ? (
          <>
            <Section>
              <ActionRow label="Choose another kit" onPress={() => setSelection(null)} />
              {!personId && !userId ? <RecipientSearch selected={recipient} onSelect={setRecipient} /> : null}
            </Section>
            <Checkout key={`${selected.id}:${selected.revision}`} selection={selection} target={target} />
          </>
        ) : (
          <>
            {data.data.onboarding.length ? (
              <Section title="Onboarding">
                {data.data.onboarding.map((task) => (
                  <NavRow
                    key={task.taskId}
                    title={data.data.kits.find((k) => k.id === task.kitId)!.name}
                    subtitle="Check out and complete task"
                    onPress={() => setSelection(task)}
                  />
                ))}
              </Section>
            ) : null}
            <Section title="Check out">
              {data.data.kits
                .filter((k) => k.canIssue && !data.data.onboarding.some((task) => task.kitId === k.id))
                .map((k) => (
                  <NavRow
                    key={k.id}
                    title={k.name}
                    subtitle={`${k.assetCount} assets · ${k.stockCount} stock units`}
                    onPress={() => setSelection({ kitId: k.id })}
                  />
                ))}
              {!data.data.kits.some((k) => k.canIssue) ? <NavRow title="No kits available to issue" /> : null}
            </Section>
            {data.data.canManage ? (
              <Section title="Manage kits">
                <ActionRow icon="add" label="New kit" onPress={() => setEditing("new")} />
                {data.data.kits.map((k) => (
                  <NavRow key={k.id} title={k.name} value="Edit" onPress={() => setEditing(k)} />
                ))}
              </Section>
            ) : null}
          </>
        )}
      </FormScreen>
    </>
  );
}

function Checkout({ selection, target }: { selection: Selection; target: Target | null }) {
  const router = useRouter();
  const convex = useConvex();
  const { busy, run } = useRun();
  const kit = useLive(api.kits.prepare, { kitId: selection.kitId });
  const details = useLive(api.receipts.candidates, target ?? "skip");
  const checkout = useMutation(api.receipts.checkout);
  const [picks, setPicks] = useState<Record<number, Pick | undefined>>({});
  const [sources, setSources] = useState<Record<string, Id<"locations">>>({});
  if (kit.status === "loading")
    return (
      <Section>
        <NavRow title="Loading items…" />
      </Section>
    );
  if (!kit.data)
    return <ErrorNote message={kit.error ?? "Some items are unavailable. Check the kit and your location access."} />;
  const { name, revision } = kit.data;
  const cart = kitCart(kit.data, picks, sources);

  function scan(index: number, line: number) {
    void run(async () => {
      const tag = await pickCode(router, "Scan asset tag");
      if (!tag) return;
      const hit = await convex.query(api.kits.scan, { kitId: selection.kitId, line, tag });
      if (!hit) throw new Error("That tag does not match a free asset for this line.");
      if (Object.values(picks).some((p) => p?.id === hit.id)) throw new Error("That asset is already in the kit.");
      setPicks({ ...picks, [index]: hit });
    }, "Couldn’t use this tag");
  }
  function submit(signInPerson: boolean) {
    void run(async () => {
      if (!target || !cart.checkout) return;
      const { receiptId } = await checkout({
        ...target,
        ...cart.checkout,
        kit: { ...selection, revision },
        note: name,
        signInPerson,
      });
      if (signInPerson) router.replace({ pathname: "/sign-receipt/[id]", params: { id: receiptId, mode: "inPerson" } });
      else {
        router.back();
        router.push(routes.receipt(receiptId));
      }
    }, "Couldn’t check out kit");
  }
  const disabled = busy || !details.data?.reachable || !cart.checkout;
  return (
    <>
      {cart.assets.map((slot, i) => (
        <Section key={i} title={slot.label}>
          <Picker
            selectedValue={slot.choice?.id ?? ""}
            onValueChange={(value) => setPicks({ ...picks, [i]: slot.options.find((o) => o.id === value) })}
          >
            <Picker.Item label={slot.options.length ? "Choose asset" : "No matches listed"} value="" />
            {slot.options.map((o) => (
              <Picker.Item key={o.id} value={o.id} label={o.label} />
            ))}
          </Picker>
          <ActionRow icon="scan" label="Scan asset tag" disabled={busy} onPress={() => scan(i, slot.line)} />
        </Section>
      ))}
      {cart.stock.map((line) => (
        <Section key={line.stockItemId} title={line.label}>
          {line.locations.length ? (
            <Picker
              selectedValue={line.location?.id ?? ""}
              onValueChange={(value) => setSources({ ...sources, [line.stockItemId]: value as Id<"locations"> })}
            >
              <Picker.Item label="Issue from…" value="" />
              {line.locations.map((o) => (
                <Picker.Item key={o.id} value={o.id} label={o.label} />
              ))}
            </Picker>
          ) : (
            <NavRow title="No location has enough stock" />
          )}
        </Section>
      ))}
      <ErrorNote message={details.error ?? details.data?.reason ?? null} />
      <Section title={details.data?.recipientName ?? "Checkout"}>
        <PrimaryButton label="Check out and sign here" disabled={disabled} onPress={() => submit(true)} />
        <ActionRow label="Check out and send receipt" disabled={disabled} onPress={() => submit(false)} />
      </Section>
    </>
  );
}

function KitEditor({ kit, done }: { kit: Kit | null; done: () => void }) {
  const router = useRouter();
  const { busy, run } = useRun();
  const categories = useLive(api.categories.list, {});
  const items = useLive(api.stock.search, { query: "" });
  const save = useMutation(api.kits.save);
  const archive = useMutation(api.kits.archive);
  const [name, setName] = useState(kit?.name ?? "");
  const nextKey = useRef(kit?.definition?.assets.length ?? 0);
  const [assets, setAssets] = useState(
    (kit?.definition?.assets ?? []).map((line, key) => ({ ...line, key, quantity: String(line.quantity) })),
  );
  const [stock, setStock] = useState(
    (kit?.definition?.stock ?? []).map((line) => ({ ...line, quantity: String(line.quantity), label: "" })),
  );
  function submit() {
    void run(async () => {
      await save({
        kitId: kit?.id,
        name,
        assets: assets.map((a) => ({ categoryId: a.categoryId, model: a.model, quantity: Number(a.quantity) })),
        stock: stock.map((s) => ({ stockItemId: s.stockItemId, quantity: Number(s.quantity) })),
      });
      done();
    });
  }
  async function addStock() {
    const choice = await awaitPick(() => router.push("/stock-picker"));
    if (!choice) return;
    if (stock.some((s) => s.stockItemId === choice.id))
      return Alert.alert("Already added", "Change the quantity on the existing line.");
    setStock([...stock, { stockItemId: choice.id as Id<"stockItems">, label: choice.name, quantity: "1" }]);
  }
  return (
    <>
      <SheetHeader
        title={kit ? "Edit kit" : "New kit"}
        cancelLabel="Back"
        onCancel={done}
        confirm="Save"
        onConfirm={submit}
        busy={busy}
        disabled={!name.trim() || assets.some((a) => !a.categoryId) || !(assets.length + stock.length)}
      />
      <FormScreen>
        <Section>
          <Field label="Kit name" defaultValue={name} maxLength={120} onChangeText={setName} />
        </Section>
        {assets.map((line, i) => {
          const patch = (change: Partial<typeof line>) =>
            setAssets((prev) => prev.map((row, j) => (i === j ? { ...row, ...change } : row)));
          return (
            <Section key={line.key} title={`Asset ${i + 1}`}>
              <Picker selectedValue={line.categoryId} onValueChange={(value) => patch({ categoryId: value as Id<"categories"> })}>
                <Picker.Item label="Choose category" value="" />
                {categories.data?.categories
                  .filter((c) => c.kind !== "stock")
                  .map((c) => (
                    <Picker.Item key={c.id} label={c.name} value={c.id} />
                  ))}
              </Picker>
              <Field
                label="Model"
                placeholder="Any model"
                defaultValue={line.model ?? ""}
                onChangeText={(model) => patch({ model })}
              />
              <Field
                label="Quantity"
                keyboardType="number-pad"
                defaultValue={line.quantity}
                onChangeText={(quantity) => patch({ quantity })}
              />
              <ActionRow destructive label="Remove asset line" onPress={() => setAssets(assets.filter((_, j) => i !== j))} />
            </Section>
          );
        })}
        {stock.map((line, i) => (
          <Section
            key={line.stockItemId}
            title={line.label || items.data?.items.find((s) => s.id === line.stockItemId)?.name || "Stock item"}
          >
            <Field
              label="Quantity"
              keyboardType="number-pad"
              defaultValue={line.quantity}
              onChangeText={(quantity) => setStock((prev) => prev.map((s, j) => (i === j ? { ...s, quantity } : s)))}
            />
            <ActionRow destructive label="Remove stock line" onPress={() => setStock(stock.filter((_, j) => i !== j))} />
          </Section>
        ))}
        <Section>
          <ActionRow
            icon="add"
            label="Add asset category"
            onPress={() => setAssets([...assets, { key: nextKey.current++, categoryId: "" as Id<"categories">, quantity: "1" }])}
          />
          <ActionRow icon="add" label="Add stock" onPress={() => void addStock()} />
          {kit ? (
            <ActionRow
              destructive
              label="Archive kit"
              onPress={() =>
                Alert.alert("Archive kit?", "This kit will no longer be available for checkout.", [
                  { text: "Cancel", style: "cancel" },
                  {
                    text: "Archive",
                    style: "destructive",
                    onPress: () =>
                      void run(async () => {
                        await archive({ kitId: kit.id });
                        done();
                      }),
                  },
                ])
              }
            />
          ) : null}
          <ActionRow label="Back to kits" onPress={done} />
        </Section>
      </FormScreen>
    </>
  );
}
