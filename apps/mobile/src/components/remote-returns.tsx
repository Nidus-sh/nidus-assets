import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { Alert, Linking } from "react-native";
import { useLive, useMutation, useRun } from "~/lib/data";
import { dayString, formatDay, parseDay } from "~/lib/format";
import { DateRow } from "./date-row";
import { ActionRow, Field, InfoRow, Note, Section, SectionFooter } from "./ui";

type Detail = FunctionReturnType<typeof api.lifecycle.get>;
type Item = Detail["returns"][number];

export function RemoteReturns({ personId }: { personId: Id<"directoryPeople"> }) {
  const open = useLive(api.remoteReturns.openForPerson, { personId });
  const detail = useLive(api.lifecycle.get, open.data ? { checklistId: open.data } : "skip");
  const data = detail.data;
  if (open.error || detail.error)
    return (
      <Section title="Equipment returns">
        <Note tone="danger">{open.error || detail.error || ""}</Note>
      </Section>
    );
  if (!data || data.checklist.status !== "open") return null;
  return (
    <>
      {data.returns.map((item) => (
        <ReturnSection key={`${item.assignmentId}-${item.shipment?.details?.revision ?? 0}`} data={data} item={item} />
      ))}
    </>
  );
}

function ReturnSection({ data, item }: { data: Detail; item: Item }) {
  const [form, setForm] = useState<"request" | "shipped" | null>(null);
  const advance = useMutation(api.remoteReturns.advance);
  const { busy, run } = useRun();
  const shipment = item.shipment;
  const details = shipment?.details;
  const status = shipment?.status;
  const label = details?.labelUrl;
  const pending = status === "requested" || status === "shipped";
  const confirm = (next: "received" | "inspected") => {
    const receive = next === "received";
    Alert.alert(
      receive ? "Receive and check in?" : "Mark inspected?",
      receive
        ? `Return ${item.assetTag} to stock at its current location and end the assignment.`
        : `Confirm you inspected ${item.assetTag}.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: receive ? "Check in" : "Mark inspected",
          onPress: () => void run(() => advance({ checklistId: data.checklist.id, assignmentId: item.assignmentId, status: next })),
        },
      ],
    );
  };
  return (
    <Section title={`Return · ${item.assetTag}`}>
      <InfoRow label={item.name} value={status ? status[0]!.toUpperCase() + status.slice(1) : "Still held"} />
      {shipment && pending ? (
        <InfoRow label={shipment.dueDay < new Date().toISOString().slice(0, 10) ? "Overdue" : "Due"} value={formatDay(shipment.dueDay)} />
      ) : null}
      {details && !form ? (
        <>
          <InfoRow label="Ship to" value={details.address} />
          {details.tracking ? <InfoRow label="Tracking" value={details.tracking} /> : null}
          {details.emailStatus ? <InfoRow label={`Email · ${details.emailStatus}`} value={details.email ?? ""} /> : null}
          {label ? (
            <ActionRow label="Open return label" onPress={() => void run(() => Linking.openURL(label), "Couldn't open label")} />
          ) : null}
        </>
      ) : null}
      {item.canRequest && form ? (
        <ReturnForm item={item} data={data} shipping={form === "shipped"} close={() => setForm(null)} />
      ) : item.canRequest ? (
        <>
          {!shipment || status === "requested" ? (
            <ActionRow label={shipment ? "Edit request" : "Request return"} onPress={() => setForm("request")} />
          ) : null}
          {status === "requested" ? <ActionRow label="Mark shipped" onPress={() => setForm("shipped")} /> : null}
          {pending && data.canReceive ? (
            <ActionRow label="Receive and check in" disabled={busy} onPress={() => confirm("received")} />
          ) : null}
          {status === "received" ? <ActionRow label="Mark inspected" disabled={busy} onPress={() => confirm("inspected")} /> : null}
        </>
      ) : null}
    </Section>
  );
}

function ReturnForm({ item, data, shipping, close }: { item: Item; data: Detail; shipping: boolean; close: () => void }) {
  const details = item.shipment?.details;
  const [address, setAddress] = useState(details?.address ?? "");
  const [due, setDue] = useState(() => parseDay(item.shipment?.dueDay ?? data.checklist.dueDay));
  const [email, setEmail] = useState((details ? details.email : data.checklist.personEmail) ?? "");
  const [labelUrl, setLabelUrl] = useState(details?.labelUrl ?? "");
  const [tracking, setTracking] = useState(details?.tracking ?? "");
  const request = useMutation(api.remoteReturns.request);
  const advance = useMutation(api.remoteReturns.advance);
  const { busy, run } = useRun();
  const save = () =>
    void run(async () => {
      const keys = { checklistId: data.checklist.id, assignmentId: item.assignmentId };
      if (shipping) await advance({ ...keys, status: "shipped", tracking });
      else await request({ ...keys, revision: details?.revision, address, dueDay: due ? dayString(due) : "", email, labelUrl, tracking });
      close();
    });
  return (
    <>
      {!shipping ? (
        <>
          <Field placeholder="Full return address" multiline defaultValue={address} onChangeText={setAddress} />
          <DateRow title="Return due" value={due} optional={false} onChange={setDue} />
          <Field label="Recipient email" autoCapitalize="none" keyboardType="email-address" defaultValue={email} onChangeText={setEmail} />
          <Field label="Label link" autoCapitalize="none" autoCorrect={false} defaultValue={labelUrl} onChangeText={setLabelUrl} />
        </>
      ) : null}
      <Field label="Tracking number" autoCorrect={false} defaultValue={tracking} onChangeText={setTracking} />
      <ActionRow
        label={shipping ? "Save shipment" : "Save request"}
        disabled={busy || (shipping ? !tracking.trim() : !address.trim() || !due)}
        onPress={save}
      />
      <ActionRow label="Cancel" disabled={busy} onPress={close} />
      {!shipping ? (
        <SectionFooter>
          <Note>
            Saving emails the instructions and weekly overdue reminders until shipment. Leave email blank to coordinate the return yourself.
          </Note>
        </SectionFooter>
      ) : null}
    </>
  );
}
