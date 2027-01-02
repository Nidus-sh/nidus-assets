/**
 * Device lists from Jamf Pro, Kandji and Google Workspace (ChromeOS). Each
 * fetcher returns at most DISCOVERY_DEVICE_CAP devices in the shape the
 * discovery ingest already takes. Parsing is split out so it can be tested
 * without the network.
 */
import { bytesToBase64Url } from "@itam/shared";
import { DISCOVERY_DEVICE_CAP, DISCOVERY_PAGE_CAP, type SourceDevice } from "./discoveryModel";
import { outboundFetch } from "./outbound";

export type JamfRuntime = { provider: "jamf"; baseUrl: string; clientId: string; clientSecret: string };
export type KandjiRuntime = { provider: "kandji"; apiUrl: string; apiToken: string };
export type GoogleRuntime = {
  provider: "google";
  customerId: string;
  adminEmail: string;
  serviceAccountEmail: string;
  privateKeyPem: string;
};
export type MdmRuntime = JamfRuntime | KandjiRuntime | GoogleRuntime;

function record(value: unknown) {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function text(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  const trimmed = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return trimmed || undefined;
}

async function failed(response: Response, label: string): Promise<never> {
  throw new Error(`${label} failed (${response.status}).`);
}

/* ------------------------------------ Jamf ------------------------------------ */

export function parseJamfComputers(body: unknown): { devices: SourceDevice[]; total: number } {
  const page = record(body);
  const rows = Array.isArray(page?.results) ? page.results : [];
  const devices: SourceDevice[] = [];
  for (const row of rows) {
    const item = record(row);
    const id = text(item?.id);
    if (!item || !id) continue;
    const general = record(item.general);
    const hardware = record(item.hardware);
    const os = record(item.operatingSystem);
    const security = record(item.security);
    const location = record(item.userAndLocation);
    const name = text(general?.name);
    const fvStatus = text(security?.fileVault2Status)?.toUpperCase();
    const encryptionState =
      fvStatus && fvStatus.includes("ENCRYPTED") && !fvStatus.includes("NOT")
        ? ("encrypted" as const)
        : fvStatus && (fvStatus.includes("NOT") || fvStatus.includes("NONE"))
          ? ("not_encrypted" as const)
          : undefined;
    const ramMb = typeof hardware?.totalRamMegabytes === "number" ? hardware.totalRamMegabytes : undefined;
    const ramGb = ramMb !== undefined && ramMb > 0 ? Math.round((ramMb / 1024) * 10) / 10 : undefined;
    const lastContactRaw = text(general?.lastContactTime);
    const lastContactMs = lastContactRaw ? Date.parse(lastContactRaw) : Number.NaN;
    devices.push({
      externalId: `computer-${id}`,
      name: name ?? ([text(hardware?.model), text(hardware?.serialNumber)].filter(Boolean).join(" ") || "Unnamed device"),
      nameFromDevice: Boolean(name),
      serialRaw: text(hardware?.serialNumber),
      manufacturer: text(hardware?.make) ?? "Apple",
      model: text(hardware?.model),
      operatingSystem: [text(os?.name), text(os?.version)].filter(Boolean).join(" ") || undefined,
      userPrincipalName: text(location?.email),
      ...(encryptionState ? { encryptionState } : {}),
      ...(ramGb !== undefined ? { ramGb } : {}),
      ...(Number.isFinite(lastContactMs) ? { lastCheckInAt: lastContactMs } : {}),
    });
  }
  return { devices, total: typeof page?.totalCount === "number" ? page.totalCount : devices.length };
}

export function parseJamfMobileDevices(body: unknown): { devices: SourceDevice[]; total: number } {
  const page = record(body);
  const rows = Array.isArray(page?.results) ? page.results : [];
  const devices: SourceDevice[] = [];
  for (const row of rows) {
    const item = record(row);
    const id = text(item?.id) ?? text(item?.mobileDeviceId);
    if (!item || !id) continue;
    // `/v2/mobile-devices/detail` nests these in sections; `/v2/mobile-devices` has them flat.
    const general = record(item.general);
    const hardware = record(item.hardware);
    const location = record(item.userAndLocation);
    const name = text(item.name) ?? text(item.displayName) ?? text(general?.displayName);
    const type = text(item.deviceType) ?? text(item.type) ?? text(item.osType);
    const platform = type?.toLowerCase() === "tvos" ? "tvOS" : type?.toLowerCase() === "watchos" ? "watchOS" : "iOS";
    devices.push({
      externalId: `mobile-${id}`,
      name: name ?? "Unnamed device",
      nameFromDevice: Boolean(name),
      serialRaw: text(item.serialNumber) ?? text(hardware?.serialNumber),
      manufacturer: "Apple",
      model: text(item.model) ?? text(hardware?.model) ?? text(item.modelIdentifier) ?? text(hardware?.modelIdentifier),
      operatingSystem: [platform, text(item.osVersion) ?? text(general?.osVersion)].filter(Boolean).join(" "),
      userPrincipalName: text(item.emailAddress) ?? text(location?.emailAddress) ?? text(item.username) ?? text(location?.username),
    });
  }
  return { devices, total: typeof page?.totalCount === "number" ? page.totalCount : devices.length };
}

export async function fetchJamfDevices(config: JamfRuntime, fetchImpl: typeof fetch = outboundFetch) {
  const token = await fetchImpl(`${config.baseUrl}/api/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: config.clientId, client_secret: config.clientSecret }),
  });
  if (!token.ok) await failed(token, "Jamf token request");
  const accessToken = text(record(await token.json())?.access_token);
  if (!accessToken) throw new Error("Jamf token request failed (no token).");
  const headers = { Authorization: `Bearer ${accessToken}`, Accept: "application/json" };
  const devices: SourceDevice[] = [];
  /** Pages through one list. Returns the HTTP status that stopped it on its first page, or null. */
  const readList = async (path: string, parse: (body: unknown) => { devices: SourceDevice[]; total: number }, label: string) => {
    for (let page = 0; page < DISCOVERY_PAGE_CAP && devices.length < DISCOVERY_DEVICE_CAP; page += 1) {
      const response = await fetchImpl(`${config.baseUrl}${path}${page}`, { headers });
      if (!response.ok) {
        if (page === 0 && [403, 404].includes(response.status)) return response.status;
        await failed(response, label);
      }
      const parsed = parse(await response.json());
      devices.push(...parsed.devices);
      if (parsed.devices.length === 0 || (page + 1) * 100 >= parsed.total) break;
    }
    return null;
  };
  const computers = await readList(
    "/api/v1/computers-inventory?section=GENERAL&section=HARDWARE&section=OPERATING_SYSTEM&section=USER_AND_LOCATION&page-size=100&page=",
    parseJamfComputers,
    "Jamf computer list",
  );
  // The detail list has OS versions and users; older Jamf Pro versions only have the summary list.
  let mobile = await readList(
    "/api/v2/mobile-devices/detail?section=GENERAL&section=HARDWARE&section=USER_AND_LOCATION&page-size=100&page=",
    parseJamfMobileDevices,
    "Jamf mobile device list",
  );
  if (mobile === 404) mobile = await readList("/api/v2/mobile-devices?page-size=100&page=", parseJamfMobileDevices, "Jamf mobile device list");
  // An API role may read only computers or only mobile devices (403). Fail only when neither list could be read.
  if (computers !== null && mobile !== null) {
    throw new Error(
      `Jamf device list failed (${computers}). Give the API role Read Computers or Read Mobile Devices.`,
    );
  }
  return devices.slice(0, DISCOVERY_DEVICE_CAP);
}

/* ----------------------------------- Kandji ----------------------------------- */

export function parseKandjiDevices(body: unknown): SourceDevice[] {
  const rows = Array.isArray(body) ? body : [];
  const devices: SourceDevice[] = [];
  for (const row of rows) {
    const item = record(row);
    const id = text(item?.device_id);
    if (!item || !id) continue;
    const user = record(item.user);
    const name = text(item.device_name);
    const encryptionState =
      item.filevault_enabled === true
        ? ("encrypted" as const)
        : item.filevault_enabled === false
          ? ("not_encrypted" as const)
          : undefined;
    const complianceState =
      item.mdm_enabled === true
        ? ("compliant" as const)
        : item.mdm_enabled === false
          ? ("noncompliant" as const)
          : undefined;
    const lastCheckInRaw = text(item.last_check_in);
    const lastCheckInMs = lastCheckInRaw ? Date.parse(lastCheckInRaw) : Number.NaN;
    devices.push({
      externalId: id,
      name: name ?? "Unnamed device",
      nameFromDevice: Boolean(name),
      serialRaw: text(item.serial_number),
      manufacturer: "Apple",
      model: text(item.model),
      operatingSystem: [text(item.platform), text(item.os_version)].filter(Boolean).join(" ") || undefined,
      userPrincipalName: text(user?.email),
      ...(encryptionState ? { encryptionState } : {}),
      ...(complianceState ? { complianceState } : {}),
      ...(Number.isFinite(lastCheckInMs) ? { lastCheckInAt: lastCheckInMs } : {}),
    });
  }
  return devices;
}

export async function fetchKandjiDevices(config: KandjiRuntime, fetchImpl: typeof fetch = outboundFetch) {
  const devices: SourceDevice[] = [];
  const limit = 100;
  for (let page = 0; page < DISCOVERY_PAGE_CAP && devices.length < DISCOVERY_DEVICE_CAP; page += 1) {
    const response = await fetchImpl(`${config.apiUrl}/api/v1/devices?limit=${limit}&offset=${page * limit}`, {
      headers: { Authorization: `Bearer ${config.apiToken}`, Accept: "application/json" },
    });
    if (!response.ok) await failed(response, "Kandji device list");
    const parsed = parseKandjiDevices(await response.json());
    devices.push(...parsed);
    if (parsed.length < limit) break;
  }
  return devices.slice(0, DISCOVERY_DEVICE_CAP);
}

/* ------------------------------- Google Workspace ------------------------------ */

export function parseGoogleChromeDevices(body: unknown): { devices: SourceDevice[]; nextPageToken: string | null } {
  const page = record(body);
  const rows = Array.isArray(page?.chromeosdevices) ? page.chromeosdevices : [];
  const devices: SourceDevice[] = [];
  for (const row of rows) {
    const item = record(row);
    const id = text(item?.deviceId);
    // Deprovisioned Chromebooks stay listed in the Admin console; they are no longer in use.
    if (!item || !id || text(item.status) === "DEPROVISIONED") continue;
    const name = text(item.annotatedAssetId);
    devices.push({
      externalId: id,
      name: name ?? ([text(item.model), text(item.serialNumber)].filter(Boolean).join(" ") || "Chromebook"),
      nameFromDevice: Boolean(name),
      serialRaw: text(item.serialNumber),
      manufacturer: text(item.manufacturer),
      model: text(item.model),
      operatingSystem: text(item.osVersion) ? `ChromeOS ${text(item.osVersion)}` : "ChromeOS",
      userPrincipalName: text(item.annotatedUser),
    });
  }
  return { devices, nextPageToken: text(page?.nextPageToken) ?? null };
}

function pemToPkcs8(pem: string) {
  const body = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\s+/g, "");
  const binary = atob(body);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** A service-account JWT for Google's token endpoint (domain-wide delegation to `adminEmail`). */
export async function googleAssertion(config: GoogleRuntime, nowSeconds: number) {
  const header = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = bytesToBase64Url(
    new TextEncoder().encode(
      JSON.stringify({
        iss: config.serviceAccountEmail,
        sub: config.adminEmail,
        scope: "https://www.googleapis.com/auth/admin.directory.device.chromeos.readonly",
        aud: "https://oauth2.googleapis.com/token",
        iat: nowSeconds,
        exp: nowSeconds + 3600,
      }),
    ),
  );
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8(config.privateKeyPem) as BufferSource,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${header}.${claims}`));
  return `${header}.${claims}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

export async function fetchGoogleDevices(config: GoogleRuntime, fetchImpl: typeof fetch = outboundFetch) {
  const token = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: await googleAssertion(config, Math.floor(Date.now() / 1000)),
    }),
  });
  if (!token.ok) await failed(token, "Google token request");
  const accessToken = text(record(await token.json())?.access_token);
  if (!accessToken) throw new Error("Google token request failed (no token).");
  const devices: SourceDevice[] = [];
  let pageToken: string | null = null;
  for (let page = 0; page < DISCOVERY_PAGE_CAP && devices.length < DISCOVERY_DEVICE_CAP; page += 1) {
    const url = new URL(`https://admin.googleapis.com/admin/directory/v1/customer/${encodeURIComponent(config.customerId)}/devices/chromeos`);
    url.searchParams.set("maxResults", "100");
    url.searchParams.set("projection", "BASIC");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const response = await fetchImpl(url.toString(), { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } });
    if (!response.ok) await failed(response, "Google device list");
    const parsed = parseGoogleChromeDevices(await response.json());
    devices.push(...parsed.devices);
    pageToken = parsed.nextPageToken;
    if (!pageToken) break;
  }
  return devices.slice(0, DISCOVERY_DEVICE_CAP);
}

export async function fetchMdmDevices(config: MdmRuntime, fetchImpl: typeof fetch = outboundFetch) {
  if (config.provider === "jamf") return await fetchJamfDevices(config, fetchImpl);
  if (config.provider === "kandji") return await fetchKandjiDevices(config, fetchImpl);
  return await fetchGoogleDevices(config, fetchImpl);
}
