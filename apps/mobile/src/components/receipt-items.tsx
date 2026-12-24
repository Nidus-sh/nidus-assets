import { WIPE_METHOD_LABELS, type WipeMethod } from "@itam/shared";
import { Fragment } from "react";
import { formatDay, formatMoney } from "~/lib/format";
import { InfoRow, NavRow, Note, Section } from "./ui";

type Line = {
  kind: string;
  name: string;
  assetTag?: string;
  sku?: string;
  serial?: string | null;
  quantity: number;
  unit?: string;
  unitCostMinor?: number | null;
  currency?: string | null;
  soldDay?: string;
  wipeMethod?: WipeMethod;
  wipeConfirmedAt?: number | null;
  wipeCertificateRef?: string | null;
};

const lineCode = (line: Line) => line.assetTag ?? line.sku ?? "";
const quantityText = (line: Line) =>
  line.kind === "sale"
    ? line.unitCostMinor != null
      ? formatMoney(line.unitCostMinor, line.currency ?? "USD")
      : "—"
    : line.kind === "stock"
      ? `${Math.round(line.quantity).toLocaleString()} ${line.unit ?? ""}`.trim()
      : Math.round(line.quantity).toLocaleString();

/** What a receipt lists, with lines that changed since it was issued. */
export function ReceiptItems({ lines, changes, note }: { lines: Line[]; changes: { index: number; reason: string }[]; note?: string | null }) {
  const isSale = lines.length > 0 && lines.every((line) => line.kind === "sale");
  return (
    <Section title={isSale ? "Sold device" : `Items (${lines.length})`}>
      {note ? <Note>{note}</Note> : null}
      {lines.map((line, index) => {
        const change = changes.find((row) => Math.round(row.index) === index);
        if (line.kind === "sale") {
          const wipeLabel = line.wipeMethod ? (WIPE_METHOD_LABELS[line.wipeMethod] ?? line.wipeMethod) : null;
          return (
            <Fragment key={index}>
              <NavRow
                title={line.name}
                subtitle={[line.serial ? `${lineCode(line)} · SN ${line.serial}` : lineCode(line), change ? `Changed: ${change.reason}` : null]
                  .filter(Boolean)
                  .join("\n")}
                value={quantityText(line)}
              />
              {line.soldDay ? <InfoRow label="Sale date" value={formatDay(line.soldDay)} /> : null}
              {wipeLabel ? (
                <InfoRow
                  label="Data wipe"
                  value={line.wipeConfirmedAt ? `${wipeLabel} · Confirmed` : wipeLabel}
                />
              ) : null}
              {line.wipeCertificateRef ? <InfoRow label="Wipe certificate" value={line.wipeCertificateRef} /> : null}
            </Fragment>
          );
        }
        return (
          <NavRow
            key={index}
            title={line.name}
            subtitle={[line.serial ? `${lineCode(line)} · SN ${line.serial}` : lineCode(line), change ? `Changed: ${change.reason}` : null].filter(Boolean).join("\n")}
            value={quantityText(line)}
          />
        );
      })}
    </Section>
  );
}
