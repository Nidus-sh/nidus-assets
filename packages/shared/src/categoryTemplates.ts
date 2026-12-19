/**
 * Category templates (asset ownership plan, phase 4). A template is a reusable
 * category: a name, a kind, a default depreciation life and its custom fields.
 * Applying one copies it into a real category; nothing stays linked, so
 * changing a template never changes categories made from it.
 *
 * Built-in templates are plain data here, the same for every company. Company
 * templates live in the `categoryTemplates` table and share `checkTemplate`.
 */
import { FIELD_TYPES, type CategoryKind, type FieldType } from "./model";
import { validateFieldKey } from "./catalog";

export type TemplateField = {
  key: string;
  label: string;
  fieldType: FieldType;
  required?: boolean;
  allowedValues?: string[];
};

export type CategoryTemplate = {
  /** Stable id: `builtin:<key>` for built-ins. */
  key: string;
  name: string;
  description: string;
  group: TemplateGroup;
  kind: CategoryKind;
  /** Straight-line life for this category; unset follows the company. */
  depreciationMonths?: number;
  fields: TemplateField[];
};

export const TEMPLATE_GROUPS = ["network", "printing", "end_user", "rooms", "stock"] as const;
export type TemplateGroup = (typeof TEMPLATE_GROUPS)[number];
export const TEMPLATE_GROUP_LABELS: Record<TemplateGroup, string> = {
  network: "Network and infrastructure",
  printing: "Printing",
  end_user: "End user",
  rooms: "Meeting rooms and facilities",
  stock: "Stock",
};

/** Most fields a template may carry (a category reads at most 40). */
export const TEMPLATE_FIELDS_MAX = 30;
/** Most templates a company may keep. */
export const COMPANY_TEMPLATES_MAX = 200;
export const TEMPLATE_NAME_MAX = 80;
export const TEMPLATE_DESCRIPTION_MAX = 240;
export const TEMPLATE_VALUES_MAX = 30;
/** Format marker in exported template files. */
export const TEMPLATE_FILE_FORMAT = "nidus.category-template.v1";

const text = (key: string, label: string, required = false): TemplateField => ({ key, label, fieldType: "text", required });
const num = (key: string, label: string): TemplateField => ({ key, label, fieldType: "number" });
const date = (key: string, label: string): TemplateField => ({ key, label, fieldType: "date" });
const yes = (key: string, label: string): TemplateField => ({ key, label, fieldType: "boolean" });
const pick = (key: string, label: string, allowedValues: string[]): TemplateField => ({
  key,
  label,
  fieldType: "select",
  allowedValues,
});

const hostname = text("hostname", "Hostname");
const ip = text("ip_address", "IP address");
const mac = text("mac_address", "MAC address");
const firmware = text("firmware", "Firmware version");
const mgmtUrl = text("management_url", "Management URL");
const rack = text("rack", "Rack");
const uPosition = num("u_position", "U position");
const endOfSupport = date("end_of_support", "End of support");

export const BUILTIN_TEMPLATES: readonly CategoryTemplate[] = [
  // Network and infrastructure
  {
    key: "builtin:server",
    name: "Servers",
    description: "Physical servers and hypervisor hosts.",
    group: "network",
    kind: "asset",
    depreciationMonths: 60,
    fields: [
      hostname,
      ip,
      text("oob_url", "iLO / iDRAC URL"),
      text("operating_system", "Operating system"),
      text("cpu", "CPU"),
      num("ram_gb", "RAM (GB)"),
      num("storage_tb", "Storage (TB)"),
      pick("role", "Role", ["Hypervisor", "File server", "Domain controller", "Database", "Application", "Backup", "Other"]),
      rack,
      uPosition,
      endOfSupport,
    ],
  },
  {
    key: "builtin:switch",
    name: "Network switches",
    description: "Access, core and distribution switches.",
    group: "network",
    kind: "asset",
    depreciationMonths: 60,
    fields: [hostname, ip, mac, firmware, num("port_count", "Port count"), yes("poe", "PoE"), text("stack_member", "Stack member"), rack, uPosition, mgmtUrl, endOfSupport],
  },
  {
    key: "builtin:firewall",
    name: "Firewalls and routers",
    description: "Edge firewalls, routers and SD-WAN appliances.",
    group: "network",
    kind: "asset",
    depreciationMonths: 60,
    fields: [hostname, text("wan_ip", "WAN IP"), text("lan_ip", "LAN IP"), firmware, yes("ha_pair", "HA pair"), date("license_expires", "Security license expires"), mgmtUrl, endOfSupport],
  },
  {
    key: "builtin:access_point",
    name: "Wireless access points",
    description: "Wi-Fi access points.",
    group: "network",
    kind: "asset",
    depreciationMonths: 60,
    fields: [text("ap_name", "AP name"), ip, mac, pick("controller", "Controller", ["UniFi", "Meraki", "Aruba", "Ruckus", "Other"]), text("ssids", "SSIDs"), text("mount_location", "Mount location"), firmware],
  },
  {
    key: "builtin:storage",
    name: "Storage (NAS and SAN)",
    description: "Network storage arrays.",
    group: "network",
    kind: "asset",
    depreciationMonths: 60,
    fields: [hostname, ip, num("raw_capacity_tb", "Raw capacity (TB)"), pick("raid_level", "RAID level", ["RAID 1", "RAID 5", "RAID 6", "RAID 10", "Other"]), num("drive_count", "Drive count"), firmware, mgmtUrl, endOfSupport],
  },
  {
    key: "builtin:ups",
    name: "UPS",
    description: "Uninterruptible power supplies.",
    group: "network",
    kind: "asset",
    depreciationMonths: 60,
    fields: [num("capacity_va", "Capacity (VA)"), date("battery_installed", "Battery installed"), date("battery_replace_by", "Replace battery by"), text("network_card_ip", "Network card IP"), text("protected_devices", "Protected devices")],
  },
  {
    key: "builtin:pdu",
    name: "PDUs",
    description: "Rack power distribution units.",
    group: "network",
    kind: "asset",
    depreciationMonths: 60,
    fields: [ip, num("outlet_count", "Outlet count"), pick("pdu_type", "Type", ["Basic", "Metered", "Switched"]), rack],
  },
  {
    key: "builtin:rack",
    name: "Racks",
    description: "Server and network racks.",
    group: "network",
    kind: "asset",
    depreciationMonths: 120,
    fields: [text("room", "Room"), num("height_u", "Height (U)"), text("power_circuits", "Power circuits")],
  },
  {
    key: "builtin:isp",
    name: "Modems and ISP gear",
    description: "Modems, ONTs and gear an internet provider supplies.",
    group: "network",
    kind: "asset",
    fields: [text("isp", "Provider"), text("circuit_id", "Circuit ID"), text("account_number", "Account number"), text("static_ips", "Static IPs"), text("support_phone", "Support phone")],
  },
  // Printing
  {
    key: "builtin:printer",
    name: "Printers and copiers",
    description: "Shared printers and multifunction copiers.",
    group: "printing",
    kind: "asset",
    depreciationMonths: 60,
    fields: [ip, hostname, mac, yes("color", "Color"), num("meter_count", "Meter count"), text("toner_model", "Toner model"), text("service_phone", "Service phone")],
  },
  {
    key: "builtin:label_printer",
    name: "Label printers",
    description: "Asset tag and shipping label printers.",
    group: "printing",
    kind: "asset",
    fields: [ip, text("label_size", "Label size"), pick("connection", "Connection", ["USB", "Network", "Bluetooth"])],
  },
  {
    key: "builtin:scanner",
    name: "Scanners",
    description: "Document scanners.",
    group: "printing",
    kind: "asset",
    fields: [ip, pick("scan_to", "Scans to", ["Email", "Folder", "Cloud", "Computer"])],
  },
  // End user
  {
    key: "builtin:laptop",
    name: "Laptops",
    description: "Company-issued notebooks.",
    group: "end_user",
    kind: "asset",
    depreciationMonths: 36,
    fields: [text("cpu", "CPU"), num("ram_gb", "RAM (GB)"), num("storage_gb", "Storage (GB)"), text("operating_system", "Operating system"), yes("encrypted", "Disk encrypted")],
  },
  {
    key: "builtin:desktop",
    name: "Desktops",
    description: "Fixed workstations and kiosks.",
    group: "end_user",
    kind: "asset",
    depreciationMonths: 48,
    fields: [text("cpu", "CPU"), num("ram_gb", "RAM (GB)"), num("storage_gb", "Storage (GB)"), text("operating_system", "Operating system"), yes("encrypted", "Disk encrypted")],
  },
  {
    key: "builtin:monitor",
    name: "Monitors",
    description: "External displays.",
    group: "end_user",
    kind: "asset",
    depreciationMonths: 60,
    fields: [num("size_in", "Size (in)"), text("resolution", "Resolution"), text("ports", "Ports")],
  },
  {
    key: "builtin:dock",
    name: "Docking stations",
    description: "USB-C and Thunderbolt docks.",
    group: "end_user",
    kind: "asset",
    fields: [pick("connection", "Connection", ["USB-C", "Thunderbolt", "Proprietary"]), firmware],
  },
  {
    key: "builtin:phone",
    name: "Mobile phones",
    description: "Company mobile phones.",
    group: "end_user",
    kind: "asset",
    depreciationMonths: 24,
    fields: [text("phone_number", "Phone number"), text("carrier", "Carrier"), text("imei", "IMEI"), text("plan", "Plan")],
  },
  {
    key: "builtin:tablet",
    name: "Tablets",
    description: "iPads and Android tablets.",
    group: "end_user",
    kind: "asset",
    depreciationMonths: 36,
    fields: [text("phone_number", "Phone number"), text("carrier", "Carrier"), text("imei", "IMEI"), text("plan", "Plan")],
  },
  {
    key: "builtin:desk_phone",
    name: "Desk phones",
    description: "VoIP desk phones.",
    group: "end_user",
    kind: "asset",
    fields: [text("extension", "Extension"), mac, ip, text("model_line", "Model line")],
  },
  {
    key: "builtin:headset",
    name: "Headsets",
    description: "Wired and wireless headsets.",
    group: "end_user",
    kind: "asset",
    fields: [pick("connection", "Connection", ["USB", "Bluetooth", "DECT", "3.5 mm"])],
  },
  // Meeting rooms and facilities
  {
    key: "builtin:room_display",
    name: "Room displays",
    description: "TVs and displays in meeting rooms.",
    group: "rooms",
    kind: "asset",
    fields: [num("size_in", "Size (in)"), text("input", "Input"), text("mounted_in", "Mounted in")],
  },
  {
    key: "builtin:video_conferencing",
    name: "Video conferencing",
    description: "Room systems, cameras and speakerphones.",
    group: "rooms",
    kind: "asset",
    fields: [pick("platform", "Platform", ["Teams Rooms", "Zoom Rooms", "Google Meet", "Other"]), ip, text("room", "Room")],
  },
  {
    key: "builtin:projector",
    name: "Projectors",
    description: "Projectors and their lamps.",
    group: "rooms",
    kind: "asset",
    fields: [num("lamp_hours", "Lamp hours"), date("lamp_replace_by", "Replace lamp by")],
  },
  {
    key: "builtin:camera",
    name: "Security cameras",
    description: "IP cameras.",
    group: "rooms",
    kind: "asset",
    fields: [ip, mac, text("nvr", "Recorder (NVR)"), text("view", "What it sees")],
  },
  {
    key: "builtin:nvr",
    name: "NVRs and DVRs",
    description: "Video recorders.",
    group: "rooms",
    kind: "asset",
    fields: [ip, num("channels", "Channels"), num("retention_days", "Retention (days)"), num("storage_tb", "Storage (TB)")],
  },
  {
    key: "builtin:door_access",
    name: "Door access controllers",
    description: "Badge and door controllers.",
    group: "rooms",
    kind: "asset",
    fields: [ip, text("doors", "Doors"), text("system", "System")],
  },
  // Stock
  { key: "builtin:toner", name: "Toner and ink", description: "Printer supplies counted by quantity.", group: "stock", kind: "stock", fields: [] },
  { key: "builtin:cables", name: "Cables and adapters", description: "Patch cables, chargers and adapters.", group: "stock", kind: "stock", fields: [] },
  { key: "builtin:peripherals", name: "Peripherals", description: "Keyboards, mice and webcams.", group: "stock", kind: "stock", fields: [] },
];

export function builtinTemplate(key: string) {
  return BUILTIN_TEMPLATES.find((template) => template.key === key) ?? null;
}

export type TemplateDraft = {
  name: string;
  description?: string | null;
  kind: CategoryKind;
  depreciationMonths?: number | null;
  fields: TemplateField[];
};

/**
 * Checks and cleans a template (typed by a person or read from a file).
 * Returns the cleaned template or the first problem, in words.
 */
export function checkTemplate(draft: TemplateDraft): { ok: true; value: TemplateDraft } | { ok: false; error: string } {
  const name = typeof draft.name === "string" ? draft.name.trim() : "";
  if (name.length < 2 || name.length > TEMPLATE_NAME_MAX) {
    return { ok: false, error: `Template name must be 2–${TEMPLATE_NAME_MAX} characters.` };
  }
  if (!["asset", "stock", "both"].includes(draft.kind)) {
    return { ok: false, error: "Used for must be asset, stock or both." };
  }
  const description = typeof draft.description === "string" ? draft.description.trim() : "";
  if (description.length > TEMPLATE_DESCRIPTION_MAX) {
    return { ok: false, error: `Description must be ${TEMPLATE_DESCRIPTION_MAX} characters or fewer.` };
  }
  const months = draft.depreciationMonths ?? null;
  if (months !== null && (!Number.isInteger(months) || months < 1 || months > 240)) {
    return { ok: false, error: "Depreciation must be a whole number of months from 1 to 240." };
  }
  if (!Array.isArray(draft.fields)) {
    return { ok: false, error: "Fields must be a list." };
  }
  if (draft.fields.length > TEMPLATE_FIELDS_MAX) {
    return { ok: false, error: `A template can have at most ${TEMPLATE_FIELDS_MAX} fields.` };
  }
  const seen = new Set<string>();
  const fields: TemplateField[] = [];
  for (const raw of draft.fields) {
    const key = typeof raw?.key === "string" ? raw.key.trim() : "";
    const label = typeof raw?.label === "string" ? raw.label.trim() : "";
    if (!validateFieldKey(key)) {
      return { ok: false, error: `Field key "${key}" must start with a letter and use lowercase letters, numbers and underscores.` };
    }
    if (seen.has(key)) return { ok: false, error: `Field key "${key}" is used twice.` };
    seen.add(key);
    if (label.length < 1 || label.length > 80) return { ok: false, error: `Field "${key}" needs a label of 1–80 characters.` };
    if (!(FIELD_TYPES as readonly string[]).includes(raw.fieldType)) {
      return { ok: false, error: `Field "${key}" has an unknown type.` };
    }
    const values =
      raw.fieldType === "select"
        ? [...new Set((Array.isArray(raw.allowedValues) ? raw.allowedValues : []).map((value) => String(value).trim()).filter(Boolean))]
        : [];
    if (raw.fieldType === "select" && values.length === 0) return { ok: false, error: `Select field "${key}" needs at least one value.` };
    if (values.length > TEMPLATE_VALUES_MAX) return { ok: false, error: `Select field "${key}" can list at most ${TEMPLATE_VALUES_MAX} values.` };
    fields.push({
      key,
      label,
      fieldType: raw.fieldType,
      required: raw.required === true,
      ...(raw.fieldType === "select" ? { allowedValues: values } : {}),
    });
  }
  return {
    ok: true,
    value: { name, description: description || null, kind: draft.kind, depreciationMonths: months, fields },
  };
}

/** The JSON a template downloads as, and imports from. */
export function templateFileJson(template: TemplateDraft) {
  return JSON.stringify(
    {
      format: TEMPLATE_FILE_FORMAT,
      name: template.name,
      description: template.description ?? null,
      kind: template.kind,
      depreciationMonths: template.depreciationMonths ?? null,
      fields: template.fields,
    },
    null,
    2,
  );
}

/** Reads a template file. Checks the format marker, then `checkTemplate`. */
export function readTemplateFile(json: string): { ok: true; value: TemplateDraft } | { ok: false; error: string } {
  if (json.length > 100_000) return { ok: false, error: "That file is too large for a template." };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, error: "That file is not valid JSON." };
  }
  if (!parsed || typeof parsed !== "object" || (parsed as { format?: unknown }).format !== TEMPLATE_FILE_FORMAT) {
    return { ok: false, error: "That file is not a Nidus category template." };
  }
  const file = parsed as Record<string, unknown>;
  return checkTemplate({
    name: file.name as string,
    description: (file.description as string | null) ?? null,
    kind: file.kind as CategoryKind,
    depreciationMonths: (file.depreciationMonths as number | null) ?? null,
    fields: file.fields as TemplateField[],
  });
}
