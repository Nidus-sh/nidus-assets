import { describe, expect, test, vi } from "vitest";
import { expandCidrHosts, ipInCidr, parseArpOutput, parseIpNeigh, parseProcNetArp } from "./arp.js";
import { parseCliArgs } from "./cli.js";
import { buildMdnsQuery, correlateMdnsRecords, parseMdnsPacket, type DnsRecord } from "./mdns.js";
import { reportScanToNidus } from "./report.js";
import { mergeScanResults, runNetworkScan, type ScanProgress } from "./scan.js";
import {
  SNMP_OIDS,
  buildSnmpPacket,
  encodeInteger,
  encodeOctetString,
  encodeOid,
  parseSnmpResponse,
  parseSysDescr,
  vendorFromSysObjectId,
} from "./snmp.js";

function wrapBer(tag: number, bytes: number[]): number[] {
  const len = bytes.length;
  const lenBytes = len < 0x80 ? [len] : [0x81, len];
  return [tag, ...lenBytes, ...bytes];
}

describe("SNMP BER codec and parsers", () => {
  test("encodes a valid SNMPv2c GetRequest and decodes a synthetic GetResponse", () => {
    const req = buildSnmpPacket({
      version: 1,
      community: "public",
      requestId: 4242,
      pduType: "get",
      oids: [SNMP_OIDS.sysDescr, SNMP_OIDS.sysObjectId],
    });
    expect(req[0]).toBe(0x30);

    // Construct a GetResponse PDU (0xa2) with sysDescr string + sysObjectID OID + sysServices int
    const vb1 = wrapBer(0x30, [
      ...encodeOid(SNMP_OIDS.sysDescr),
      ...encodeOctetString("HP ETHERNET MULTI-ENVIRONMENT,ROM none,JETDIRECT,JD153,EEPROM V.41.09"),
    ]);
    const vb2 = wrapBer(0x30, [
      ...encodeOid(SNMP_OIDS.sysObjectId),
      ...encodeOid("1.3.6.1.4.1.11.2.3.9.1"),
    ]);
    const vb3 = wrapBer(0x30, [...encodeOid(SNMP_OIDS.sysServices), ...encodeInteger(72)]);
    const pdu = wrapBer(0xa2, [
      ...encodeInteger(4242),
      ...encodeInteger(0),
      ...encodeInteger(0),
      ...wrapBer(0x30, [...vb1, ...vb2, ...vb3]),
    ]);
    const packet = new Uint8Array(
      wrapBer(0x30, [...encodeInteger(1), ...encodeOctetString("public"), ...pdu]),
    );

    const parsed = parseSnmpResponse(packet);
    expect(parsed).not.toBeNull();
    expect(parsed?.requestId).toBe(4242);
    expect(parsed?.errorStatus).toBe(0);
    expect(parsed?.varBinds).toHaveLength(3);
    expect(parsed?.varBinds[0]).toMatchObject({
      oid: SNMP_OIDS.sysDescr,
      value: { type: "string", value: "HP ETHERNET MULTI-ENVIRONMENT,ROM none,JETDIRECT,JD153,EEPROM V.41.09" },
    });
    expect(parsed?.varBinds[1]).toMatchObject({
      oid: SNMP_OIDS.sysObjectId,
      value: { type: "oid", value: "1.3.6.1.4.1.11.2.3.9.1" },
    });
    expect(parsed?.varBinds[2]).toMatchObject({
      oid: SNMP_OIDS.sysServices,
      value: { type: "integer", value: 72 },
    });

    expect(vendorFromSysObjectId("1.3.6.1.4.1.11.2.3.9.1")).toBe("HP");
    expect(vendorFromSysObjectId("1.3.6.1.4.1.41112.1.4")).toBe("Ubiquiti");
    expect(parseSysDescr("HP LaserJet Pro M404dn; MODEL:LaserJet Pro M404dn")).toEqual({
      manufacturer: "HP",
      model: "LaserJet Pro M404dn",
    });
  });
});

describe("ARP parsers and CIDR expansion", () => {
  test("expands /30 and /24 subnets safely and matches ipInCidr", () => {
    expect(expandCidrHosts("10.0.10.0/30")).toEqual(["10.0.10.1", "10.0.10.2"]);
    expect(expandCidrHosts("10.0.10.5/32")).toEqual(["10.0.10.5"]);
    expect(expandCidrHosts("10.0.0.0/8")).toEqual([]); // wider than /16 rejected
    expect(ipInCidr("10.0.10.42", "10.0.10.0/24")).toBe(true);
    expect(ipInCidr("10.0.11.42", "10.0.10.0/24")).toBe(false);
  });

  test("parses Linux /proc/net/arp, ip neigh, macOS arp -an, and Windows arp -a", () => {
    const procArp = [
      "IP address       HW type     Flags       HW address            Mask     Device",
      "10.0.10.42       0x1         0x2         10:60:4b:11:22:33     *        eth0",
      "10.0.10.99       0x1         0x0         00:00:00:00:00:00     *        eth0",
      "224.0.0.251      0x1         0x2         01:00:5e:00:00:fb     *        eth0",
    ].join("\n");
    expect(parseProcNetArp(procArp)).toEqual([
      { ipAddress: "10.0.10.42", macAddress: "10:60:4B:11:22:33" },
    ]);

    const ipNeigh = [
      "10.0.10.2 dev eth0 lladdr 74:83:c2:44:55:66 REACHABLE",
      "10.0.10.9 dev eth0 FAILED",
    ].join("\n");
    expect(parseIpNeigh(ipNeigh)).toEqual([
      { ipAddress: "10.0.10.2", macAddress: "74:83:C2:44:55:66" },
    ]);

    // macOS omits leading zeroes in MAC octets
    const macArp = [
      "? (10.0.10.42) at 0:1b:a9:5:a:f on en0 ifscope [ethernet]",
      "? (10.0.10.255) at ff:ff:ff:ff:ff:ff on en0 ifscope [ethernet]",
    ].join("\n");
    expect(parseArpOutput(macArp)).toEqual([
      { ipAddress: "10.0.10.42", macAddress: "00:1B:A9:05:0A:0F" },
    ]);

    const winArp = [
      "Interface: 10.0.10.5 --- 0x6",
      "  Internet Address      Physical Address      Type",
      "  10.0.10.20            00-40-8c-aa-bb-cc     dynamic",
    ].join("\n");
    expect(parseArpOutput(winArp)).toEqual([
      { ipAddress: "10.0.10.20", macAddress: "00:40:8C:AA:BB:CC" },
    ]);
  });
});

describe("mDNS packet codec and record correlation", () => {
  test("builds PTR query and correlates PTR/SRV/TXT/A records for a printer", () => {
    const query = buildMdnsQuery(["_ipp._tcp.local"]);
    expect(query.length).toBeGreaterThan(16);
    expect((query[4]! << 8) | query[5]!).toBe(1); // 1 question

    // Build a minimal DNS response packet containing an A record for printer.local -> 10.0.10.42
    const label = (s: string) => [s.length, ...new TextEncoder().encode(s)];
    const nameBytes = [...label("printer"), ...label("local"), 0];
    const response = new Uint8Array([
      0, 0, 0x84, 0, // header response flags
      0, 0, 0, 1, 0, 0, 0, 0, // 1 answer
      ...nameBytes,
      0, 1, // TYPE A
      0, 1, // CLASS IN
      0, 0, 0, 120, // TTL
      0, 4, // RDLENGTH
      10, 0, 10, 42,
    ]);
    expect(parseMdnsPacket(response)).toEqual([{ name: "printer.local", type: "A", ip: "10.0.10.42" }]);

    const records: DnsRecord[] = [
      { name: "_ipp._tcp.local", type: "PTR", target: "Copy Room HP._ipp._tcp.local" },
      { name: "Copy Room HP._ipp._tcp.local", type: "SRV", target: "npi112233.local", port: 631 },
      {
        name: "Copy Room HP._ipp._tcp.local",
        type: "TXT",
        entries: { usb_mfg: "HP", ty: "HP LaserJet Pro M404dn", sn: "VNB3R12345" },
      },
      { name: "npi112233.local", type: "A", ip: "10.0.10.42" },
    ];
    expect(correlateMdnsRecords(records)).toEqual([
      {
        ipAddress: "10.0.10.42",
        hostname: "npi112233",
        instanceName: "copy room hp",
        manufacturer: "HP",
        model: "HP LaserJet Pro M404dn",
        serial: "VNB3R12345",
        services: ["_ipp._tcp"],
      },
    ]);
  });
});

describe("mergeScanResults, reporter, and CLI", () => {
  test("merges ARP, mDNS, and SNMP, classifies unmanaged devices, and respects exclusions", () => {
    const merged = mergeScanResults({
      arpEntries: [
        { ipAddress: "10.0.10.42", macAddress: "10:60:4B:11:22:33" },
        { ipAddress: "10.0.10.2", macAddress: "74:83:C2:44:55:66" },
        { ipAddress: "10.0.10.99", macAddress: "00:40:8C:AA:BB:CC" },
      ],
      mdnsDevices: [
        {
          ipAddress: "10.0.10.42",
          hostname: "npi112233",
          instanceName: "Copy Room HP",
          manufacturer: "HP",
          model: "LaserJet Pro M404dn",
          serial: null,
          services: ["_ipp._tcp"],
        },
      ],
      snmpByIp: new Map([
        [
          "10.0.10.42",
          {
            sysDescr: "HP ETHERNET MULTI-ENVIRONMENT",
            sysObjectId: "1.3.6.1.4.1.11.2.3.9.1",
            sysName: "NPI112233",
            sysLocation: "2nd Floor Copy Room",
            sysServices: 72,
            manufacturer: "HP",
            model: "LaserJet Pro M404dn",
            serial: "VNB3R12345",
            macAddress: "10:60:4B:11:22:33",
          },
        ],
        [
          "10.0.10.2",
          {
            sysDescr: "USW-Pro-24-PoE 7.0.50",
            sysObjectId: "1.3.6.1.4.1.41112.1.4",
            sysName: "USW-MDF-1",
            sysLocation: "MDF Rack 1",
            sysServices: 2,
            manufacturer: "Ubiquiti",
            model: "USW-Pro-24-PoE",
            serial: "7483C2445566",
            macAddress: "74:83:C2:44:55:66",
          },
        ],
      ]),
      exclude: ["10.0.10.99"],
    });

    expect(merged).toHaveLength(2);
    expect(merged.find((d) => d.ipAddress === "10.0.10.42")).toMatchObject({
      name: "Copy Room HP",
      hostname: "NPI112233",
      manufacturer: "HP",
      model: "LaserJet Pro M404dn",
      serial: "VNB3R12345",
      deviceType: "printer",
      discoveryMethods: ["arp", "snmp", "mdns"],
      locationHint: "2nd Floor Copy Room",
    });
    expect(merged.find((d) => d.ipAddress === "10.0.10.2")).toMatchObject({
      name: "USW-MDF-1",
      manufacturer: "Ubiquiti",
      deviceType: "switch",
      discoveryMethods: ["arp", "snmp"],
    });
  });

  test("reportScanToNidus batches >200 devices and retries transient 503 responses", async () => {
    const calls: Array<{ url: string; auth: string; count: number; complete: boolean }> = [];
    let attempt = 0;
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      attempt += 1;
      if (attempt === 1) return new Response("busy", { status: 503 });
      const parsed = JSON.parse(String(init?.body)) as { devices: unknown[]; complete: boolean };
      const headers = init?.headers as Record<string, string>;
      calls.push({
        url: String(url),
        auth: headers.authorization!,
        count: parsed.devices.length,
        complete: parsed.complete,
      });
      return new Response(
        JSON.stringify({
          ok: true,
          stats: { seen: parsed.devices.length, upserted: parsed.devices.length, flaggedAbsent: 0, assetsLinked: 0, assetsCreated: 0, skipped: 0 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const devices = Array.from({ length: 205 }, (_, i) => ({
      ipAddress: `10.0.${Math.floor(i / 250)}.${(i % 250) + 1}`,
      deviceType: "other" as const,
      discoveryMethods: ["arp" as const],
    }));

    const totals = await reportScanToNidus({
      baseUrl: "https://acme.nidus.sh/",
      token: "nscan_testtoken",
      devices,
      fetchImpl: mockFetch,
    });

    expect(totals.batches).toBe(2);
    expect(totals.upserted).toBe(205);
    expect(calls).toEqual([
      { url: "https://acme.nidus.sh/api/v1/discovery/network", auth: "Bearer nscan_testtoken", count: 200, complete: false },
      { url: "https://acme.nidus.sh/api/v1/discovery/network", auth: "Bearer nscan_testtoken", count: 5, complete: false },
    ]);
  });

  test("parseCliArgs reads flags and environment defaults", () => {
    const cfg = parseCliArgs(
      ["--subnet", "10.0.10.0/24", "--subnet", "192.168.1.0/24", "--community", "private", "--dry-run", "--interval", "30"],
      { NIDUS_URL: "https://acme.nidus.sh", NIDUS_SCANNER_TOKEN: "nscan_abc" },
    );
    expect(cfg).toMatchObject({
      url: "https://acme.nidus.sh",
      token: "nscan_abc",
      subnets: ["10.0.10.0/24", "192.168.1.0/24"],
      community: "private",
      dryRun: true,
      intervalMinutes: 30,
    });
  });

  test("runNetworkScan emits progress events and honors AbortSignal", async () => {
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      runNetworkScan({
        subnets: ["192.0.2.1/32"],
        enableArp: false,
        enableMdns: false,
        enableSnmp: false,
        enableReverseDns: false,
        signal: aborted.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });

    const stages: ScanProgress["stage"][] = [];
    const res = await runNetworkScan({
      subnets: ["192.0.2.1/32"],
      enableArp: false,
      enableMdns: false,
      enableSnmp: false,
      enableReverseDns: false,
      onProgress: (event) => stages.push(event.stage),
    });
    expect(res.subnets).toEqual(["192.0.2.1/32"]);
    expect(res.devices).toEqual([]);
    expect(stages).toEqual(["init", "done"]);
  });
});
