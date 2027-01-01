import { describe, expect, it } from "vitest";
import { chunkScanDevices, normalizeMobileScanResult } from "../../modules/network-scanner/src/normalize";

describe("mobile network scan normalization", () => {
  it("normalizes raw mDNS + SNMP records, infers vendors via PEN/OUI/sysDescr, classifies devices, and applies exclusions", () => {
    const result = normalizeMobileScanResult(
      [
        {
          ipAddress: "10.0.10.42",
          macAddress: "10:60:4b:11:22:33",
          instanceName: "Copy Room HP",
          hostname: "NPI112233",
          sysDescr: "HP ETHERNET MULTI-ENVIRONMENT; MODEL:LaserJet Pro M404dn",
          sysObjectId: "1.3.6.1.4.1.11.2.3.9.1",
          sysLocation: "2nd Floor Copy Room",
          sysServices: 72,
          serial: "VNB3R12345",
          mdnsServices: ["_ipp._tcp", "_http._tcp"],
          methods: ["snmp", "mdns"],
        },
        {
          // No SNMP manufacturer or sysObjectId, falls back to Ubiquiti OUI
          ipAddress: "10.0.10.2",
          macAddress: "74:83:c2:44:55:66",
          hostname: "USW-MDF-1",
          model: "USW-Pro-24-PoE",
          sysServices: 2,
          methods: ["snmp"],
        },
        {
          // Non-SNMP TCP-only device (no MAC because mobile cannot read ARP table)
          ipAddress: "10.0.10.88",
          hostname: "nas-office",
          mdnsServices: ["_smb._tcp"],
          methods: ["mdns"],
        },
        {
          // Excluded by IP
          ipAddress: "10.0.10.1",
          hostname: "gateway",
          methods: ["ping"],
        },
        {
          // Excluded by CIDR
          ipAddress: "10.0.10.250",
          methods: ["ping"],
        },
      ],
      ["10.0.10.1", "10.0.10.248/29"],
    );

    expect(result).toHaveLength(3);
    expect(result[0]).toMatchObject({
      name: "Copy Room HP",
      hostname: "NPI112233",
      ipAddress: "10.0.10.42",
      macAddress: "10:60:4B:11:22:33",
      manufacturer: "HP",
      model: "LaserJet Pro M404dn",
      serial: "VNB3R12345",
      deviceType: "printer",
      discoveryMethods: ["snmp", "mdns"],
      locationHint: "2nd Floor Copy Room",
    });
    expect(result[1]).toMatchObject({
      name: "USW-MDF-1",
      manufacturer: "Ubiquiti",
      deviceType: "switch",
    });
    expect(result[2]).toMatchObject({
      name: "nas-office",
      ipAddress: "10.0.10.88",
      deviceType: "nas",
      discoveryMethods: ["mdns"],
    });
    expect(result[2]?.macAddress).toBeUndefined();
  });

  it("chunks large device lists into <=200 item batches", () => {
    const items = Array.from({ length: 405 }, (_, i) => i);
    const batches = chunkScanDevices(items);
    expect(batches.map((b) => b.length)).toEqual([200, 200, 5]);
    expect(chunkScanDevices([])).toEqual([]);
  });
});
