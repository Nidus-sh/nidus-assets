import { afterEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies } from "../test/kit";
import { api, internal } from "./_generated/api";
import {
  googleAssertion,
  parseGoogleChromeDevices,
  parseJamfComputers,
  parseJamfMobileDevices,
  parseKandjiDevices,
} from "./lib/mdmFetch";
import { cleanMdmSecret, kandjiApiOrigin, publicHttpsOrigin } from "./lib/mdmSources";

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.ITAM_DISCOVERY_DRY_RUN;
});

describe("device source parsing", () => {
  test("Jamf computers and mobile devices", () => {
    const computers = parseJamfComputers({
      totalCount: 1,
      results: [
        {
          id: "17",
          general: { name: "Ada's MacBook" },
          hardware: { serialNumber: "C02XYZ", make: "Apple", model: "MacBook Air" },
          operatingSystem: { name: "macOS", version: "15.1" },
          userAndLocation: { email: "ada@contoso.example" },
        },
        { general: { name: "no id" } },
      ],
    });
    expect(computers.devices).toEqual([
      {
        externalId: "computer-17",
        name: "Ada's MacBook",
        nameFromDevice: true,
        serialRaw: "C02XYZ",
        manufacturer: "Apple",
        model: "MacBook Air",
        operatingSystem: "macOS 15.1",
        userPrincipalName: "ada@contoso.example",
      },
    ]);
    const mobile = parseJamfMobileDevices({ totalCount: 1, results: [{ id: 3, name: "iPad 3", serialNumber: "DMP1", model: "iPad Pro", osVersion: "18.1" }] });
    expect(mobile.devices[0]).toMatchObject({ externalId: "mobile-3", serialRaw: "DMP1", operatingSystem: "iOS 18.1" });
  });

  test("Kandji and Google", () => {
    expect(
      parseKandjiDevices([{ device_id: "abc", device_name: "Mac-1", serial_number: "S1", model: "Mac mini", platform: "Mac", os_version: "15.0", user: { email: "x@y.z" } }]),
    ).toEqual([
      { externalId: "abc", name: "Mac-1", nameFromDevice: true, serialRaw: "S1", manufacturer: "Apple", model: "Mac mini", operatingSystem: "Mac 15.0", userPrincipalName: "x@y.z" },
    ]);
    expect(parseKandjiDevices({ not: "a list" })).toEqual([]);
    const google = parseGoogleChromeDevices({
      chromeosdevices: [{ deviceId: "g1", serialNumber: "5CD1", model: "Chromebook 314", annotatedAssetId: "CB-22", osVersion: "130", annotatedUser: "kid@school.example" }],
      nextPageToken: "next",
    });
    expect(google.nextPageToken).toBe("next");
    expect(google.devices[0]).toMatchObject({ externalId: "g1", name: "CB-22", operatingSystem: "ChromeOS 130", userPrincipalName: "kid@school.example" });
  });

  test("saved URLs must be public https names", () => {
    expect(publicHttpsOrigin("https://contoso.jamfcloud.com/")).toBe("https://contoso.jamfcloud.com");
    expect(publicHttpsOrigin("http://contoso.jamfcloud.com")).toBeNull();
    expect(publicHttpsOrigin("https://10.0.0.5")).toBeNull();
    expect(publicHttpsOrigin("https://169.254.169.254")).toBeNull();
    expect(publicHttpsOrigin("https://[::1]")).toBeNull();
    expect(publicHttpsOrigin("https://localhost")).toBeNull();
    expect(publicHttpsOrigin("https://foo.localhost")).toBeNull();
    expect(publicHttpsOrigin("https://foo.localhost.")).toBeNull();
    expect(publicHttpsOrigin("https://jamf.corp.internal")).toBeNull();
    expect(publicHttpsOrigin("https://jamf.localdomain")).toBeNull();
    expect(publicHttpsOrigin("https://router.home.arpa")).toBeNull();
    expect(publicHttpsOrigin("https://user:pw@contoso.jamfcloud.com")).toBeNull();
    expect(kandjiApiOrigin("https://contoso.api.kandji.io")).toBe("https://contoso.api.kandji.io");
    expect(kandjiApiOrigin("https://contoso.api.eu.kandji.io")).toBe("https://contoso.api.eu.kandji.io");
    expect(kandjiApiOrigin("https://evil.example")).toBeNull();
  });

  test("the Google service-account assertion is a verifiable RS256 JWT", async () => {
    const pair = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    );
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8))}\n-----END PRIVATE KEY-----\n`;
    expect(cleanMdmSecret("google", JSON.stringify({ private_key: pem }))).toBe(pem.trim());
    const jwt = await googleAssertion(
      { provider: "google", customerId: "my_customer", adminEmail: "admin@school.example", serviceAccountEmail: "nidus@p.iam.gserviceaccount.com", privateKeyPem: pem },
      1_700_000_000,
    );
    const [header, claims, signature] = jwt.split(".");
    const decode = (part: string) => Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
    expect(JSON.parse(new TextDecoder().decode(decode(claims!)))).toMatchObject({ sub: "admin@school.example", exp: 1_700_003_600 });
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", pair.publicKey, decode(signature!), new TextEncoder().encode(`${header}.${claims}`));
    expect(ok).toBe(true);
  });
});

describe("Kandji sync end to end", () => {
  test("saved settings sync devices into the Discovery queue", async () => {
    const { t, admin, viewer } = await bootTwoCompanies();
    await expect(viewer.query(api.deviceSources.getSettings, {})).rejects.toThrow();
    await expect(
      admin.mutation(api.deviceSources.saveSettings, { provider: "kandji", enabled: true, fields: { apiUrl: "https://evil.example" }, secret: "token-12345678" }),
    ).rejects.toThrow(/Kandji API URL/);
    await admin.mutation(api.deviceSources.saveSettings, {
      provider: "kandji",
      enabled: true,
      fields: { apiUrl: "https://contoso.api.kandji.io" },
      secret: "token-12345678",
    });
    const settings = await admin.query(api.deviceSources.getSettings, {});
    const kandji = settings.settings.find((row) => row.provider === "kandji")!;
    expect(kandji).toMatchObject({ enabled: true, secretConfigured: true, secretLast4: "5678", fields: { apiUrl: "https://contoso.api.kandji.io" } });
    expect(JSON.stringify(settings)).not.toContain("token-12345678");

    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push(url);
      expect((init?.headers as Record<string, string> | undefined)?.Authorization).toBe("Bearer token-12345678");
      return new Response(
        JSON.stringify([{ device_id: "k-1", device_name: "KANDJI-MAC", serial_number: "KSER1", model: "MacBook Pro", platform: "Mac", os_version: "15.1" }]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const tenantId = await t.run(async (ctx) => (await ctx.db.query("integrationConfigs").withIndex("by_provider", (q) => q.eq("provider", "kandji")).first())!.tenantId);
    const result = await t.action(internal.discovery.syncProvider, { tenantId, provider: "kandji" });
    expect(result.ok).toBe(true);
    expect(calls[0]).toBe("https://contoso.api.kandji.io/api/v1/devices?limit=100&offset=0");
    const candidates = await t.run(async (ctx) => (await ctx.db.query("discoveryCandidates").collect()).filter((row) => row.source === "kandji"));
    expect(candidates).toHaveLength(1);
  });
});

describe("device source fetchers", () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  test("Datto signs in with public-client and the API key, then reads serials from each audit", async () => {
    const { fetchDattoDevices } = await import("./lib/discoveryFetch");
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith("/auth/oauth/token")) return json({ access_token: "tok" });
      if (url.includes("/api/v2/account/devices")) {
        return json({
          pageDetails: { nextPageUrl: null },
          devices: [
            { id: 1, uid: "u-1", hostname: "Desk", deviceClass: "device" },
            { id: 2, uid: "u-2", hostname: "Printer", deviceClass: "printer" },
            { id: 3, uid: "u-3", hostname: "Old", deviceClass: "device", deleted: true },
            { id: 4, uid: "u-4", hostname: "Laptop", deviceClass: "device" },
          ],
        });
      }
      if (url.endsWith("/api/v2/audit/device/u-1")) {
        return json({ bios: { serialNumber: "SN-1" }, systemInfo: { manufacturer: "Dell Inc.", model: "OptiPlex 7090" } });
      }
      if (url.endsWith("/api/v2/audit/device/u-4")) return json({}, 500);
      throw new Error(`unexpected ${url}`);
    }) as typeof fetch;
    const devices = await fetchDattoDevices(
      { apiUrl: "https://merlot-api.centrastage.net", apiKey: "datto-key-1234", apiSecret: "datto-secret-1234" },
      fetchImpl,
    );
    const token = calls[0]!;
    expect((token.init?.headers as Record<string, string> | undefined)?.Authorization).toBe(`Basic ${btoa("public-client:public")}`);
    const body = new URLSearchParams(String(token.init?.body));
    expect(body.get("grant_type")).toBe("password");
    expect(body.get("username")).toBe("datto-key-1234");
    expect(body.get("password")).toBe("datto-secret-1234");
    expect(devices.map((device) => device.externalId)).toEqual(["u-1", "u-2", "u-4"]);
    expect(devices[0]).toMatchObject({ serialRaw: "SN-1", manufacturer: "Dell Inc.", model: "OptiPlex 7090" });
    expect(devices[2]?.serialRaw).toBeUndefined();
    expect(devices.every((device) => !("dattoAuditable" in device))).toBe(true);
    expect(calls.some((call) => call.url.endsWith("/audit/device/u-2"))).toBe(false);
  });

  test("Jamf skips a list the API role cannot read, and fails only when it can read neither", async () => {
    const { fetchJamfDevices } = await import("./lib/mdmFetch");
    const config = { provider: "jamf" as const, baseUrl: "https://acme.jamfcloud.com", clientId: "client", clientSecret: "secret-1234" };
    const computersOnly = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/oauth/token")) return json({ access_token: "tok" });
      if (url.includes("computers-inventory")) {
        return json({ totalCount: 1, results: [{ id: "1", general: { name: "Mac" }, hardware: { serialNumber: "C02" } }] });
      }
      return json({}, 403);
    }) as typeof fetch;
    expect((await fetchJamfDevices(config, computersOnly)).map((device) => device.externalId)).toEqual(["computer-1"]);

    const detailMissing = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/oauth/token")) return json({ access_token: "tok" });
      if (url.includes("computers-inventory")) return json({}, 403);
      if (url.includes("/mobile-devices/detail")) return json({}, 404);
      return json({ totalCount: 1, results: [{ id: "9", name: "iPad", serialNumber: "DMP", type: "ios" }] });
    }) as typeof fetch;
    expect((await fetchJamfDevices(config, detailMissing)).map((device) => device.externalId)).toEqual(["mobile-9"]);

    const neither = (async (input: RequestInfo | URL) =>
      String(input).endsWith("/api/oauth/token") ? json({ access_token: "tok" }) : json({}, 403)) as typeof fetch;
    await expect(fetchJamfDevices(config, neither)).rejects.toThrow(/Read Computers or Read Mobile Devices/);
  });

  test("Jamf mobile detail rows read nested sections", () => {
    const parsed = parseJamfMobileDevices({
      totalCount: 1,
      results: [
        {
          mobileDeviceId: "5",
          deviceType: "iOS",
          general: { displayName: "Ada's iPhone", osVersion: "18.1" },
          hardware: { serialNumber: "F17", model: "iPhone 16" },
          userAndLocation: { emailAddress: "ada@contoso.example" },
        },
      ],
    });
    expect(parsed.devices[0]).toMatchObject({
      externalId: "mobile-5",
      name: "Ada's iPhone",
      serialRaw: "F17",
      model: "iPhone 16",
      operatingSystem: "iOS 18.1",
      userPrincipalName: "ada@contoso.example",
    });
  });

  test("Google skips deprovisioned Chromebooks and accepts a key with escaped newlines", () => {
    const parsed = parseGoogleChromeDevices({
      chromeosdevices: [
        { deviceId: "a", serialNumber: "S1", status: "ACTIVE" },
        { deviceId: "b", serialNumber: "S2", status: "DEPROVISIONED" },
      ],
    });
    expect(parsed.devices.map((device) => device.externalId)).toEqual(["a"]);
    const pem = cleanMdmSecret("google", "-----BEGIN PRIVATE KEY-----\\nMIIEabc\\n-----END PRIVATE KEY-----\\n");
    expect(pem).toBe("-----BEGIN PRIVATE KEY-----\nMIIEabc\n-----END PRIVATE KEY-----");
  });
});
