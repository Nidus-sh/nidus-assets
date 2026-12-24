import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { useRouter } from "expo-router";
import { useLive } from "~/lib/data";
import { formatDate, whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { statusColorFor } from "./receipt-status";
import { InfoRow, NavRow, Note, Section, SectionFooter } from "./ui";

export type ReceiptTarget = { userId?: string; personId?: string };

/** Staff receipts are handed out by people who can assign assets or issue stock. */
export function useCanHandOut() {
  const { has, can } = useSession();
  return has("receipts") && (can("assets.assign") || can("inventory.write"));
}

/** A person's receipts, with "Sign a receipt on this device". */
export function PersonReceipts({ target, name }: { target: ReceiptTarget; name: string }) {
  const router = useRouter();
  const { has, can } = useSession();
  const handOut = useCanHandOut();
  const visible = has("receipts") && (can("people.read") || handOut);
  const receipts = useLive(
    api.receipts.forPerson,
    visible
      ? {
          userId: target.userId as Id<"users"> | undefined,
          personId: target.personId as Id<"directoryPeople"> | undefined,
        }
      : "skip",
  );
  if (!visible) return null;
  return (
    <Section title="Receipts">
      {handOut ? (
        <NavRow title="Check out kit" onPress={() => router.push({
          pathname: "/kits", params: { userId: target.userId ?? "", personId: target.personId ?? "" },
        })} />
      ) : null}
      {handOut ? (
        <NavRow
          icon="signature"
          title="Sign a receipt on this device"
          onPress={() => router.push({ pathname: "/request-receipt", params: { userId: target.userId ?? "", personId: target.personId ?? "" } })}
        />
      ) : null}
      {(receipts.data?.receipts ?? []).map((row) => (
        <NavRow
          key={row.id}
          title={row.reference}
          subtitle={[
            row.kind === "sale" ? "Sale" : null,
            `${whole(row.lineCount)} ${row.lineCount === 1 ? "item" : "items"}`,
            formatDate(row.requestedAt),
          ]
            .filter(Boolean)
            .join(" · ")}
          value={row.itemsChanged ? "Items changed" : statusColorFor(row.status).label}
          onPress={() => router.push(routes.receipt(row.id))}
        />
      ))}
      {receipts.data && receipts.data.receipts.length === 0 ? <InfoRow label="No receipts yet" value="" /> : null}
      {handOut ? (
        <SectionFooter>
          <Note>{`Pick what ${name} is getting and hand them this device to sign. They are emailed a signed copy.`}</Note>
        </SectionFooter>
      ) : null}
    </Section>
  );
}
