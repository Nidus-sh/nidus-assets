/**
 * Outbound deployment shipping, vendor RMA shipments, and unified tracking.
 */

export const SHIPMENT_DIRECTIONS = ["outbound_deployment", "vendor_rma", "inbound_return"] as const;
export type ShipmentDirection = (typeof SHIPMENT_DIRECTIONS)[number];

export const SHIPMENT_DIRECTION_LABELS: Record<ShipmentDirection, string> = {
  outbound_deployment: "Outbound deployment",
  vendor_rma: "Vendor RMA shipment",
  inbound_return: "Inbound return",
};

export const SHIPMENT_STATUSES = [
  "draft",
  "packed",
  "shipped",
  "in_transit",
  "delivered",
  "exception",
  "cancelled",
] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export const SHIPMENT_STATUS_LABELS: Record<ShipmentStatus, string> = {
  draft: "Draft",
  packed: "Packed",
  shipped: "Shipped",
  in_transit: "In transit",
  delivered: "Delivered",
  exception: "Delivery exception",
  cancelled: "Cancelled",
};

export const SHIPMENT_CARRIERS = ["ups", "fedex", "usps", "dhl", "other"] as const;
export type ShipmentCarrier = (typeof SHIPMENT_CARRIERS)[number];

export const SHIPMENT_CARRIER_LABELS: Record<ShipmentCarrier, string> = {
  ups: "UPS",
  fedex: "FedEx",
  usps: "USPS",
  dhl: "DHL",
  other: "Other carrier",
};

export const SHIPMENT_NOTES_MAX = 800;
export const SHIPMENT_TRACKING_MAX = 120;
export const SHIPMENT_ADDRESS_MAX = 300;
export const SHIPMENT_MAX_ASSETS = 25;

export function isShipmentOpen(status: ShipmentStatus): boolean {
  return status !== "delivered" && status !== "cancelled";
}

/** Validates an explicit https:// tracking URL or builds a standard carrier tracking link. */
export function carrierTrackingUrl(
  carrier: ShipmentCarrier,
  trackingNumber?: string | null,
  customUrl?: string | null,
): string | null {
  const custom = customUrl?.trim();
  if (custom) {
    try {
      const parsed = new URL(custom);
      if (parsed.protocol === "https:") return parsed.toString();
    } catch {
      return null;
    }
    return null;
  }
  const code = trackingNumber?.trim().replace(/\s+/g, "");
  if (!code) return null;
  const encoded = encodeURIComponent(code);
  switch (carrier) {
    case "ups":
      return `https://www.ups.com/track?tracknum=${encoded}`;
    case "fedex":
      return `https://www.fedex.com/fedextrack/?trknbr=${encoded}`;
    case "usps":
      return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encoded}`;
    case "dhl":
      return `https://www.dhl.com/en/express/tracking.html?AWB=${encoded}`;
    case "other":
      return null;
  }
}

export function cleanCustomTrackingUrl(raw: string | undefined): string | undefined {
  const s = raw?.trim();
  if (!s) return undefined;
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== "https:") return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}
