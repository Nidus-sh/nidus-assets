# Nidus Network Scanner

A lightweight, zero-dependency LAN scanner you run on your own network to discover unmanaged devices — printers, switches, access points, firewalls, IP cameras, UPS units, NAS appliances, VoIP phones, and IoT gear — and send them into **Nidus Discovery** for review.

## How it works

1. **ARP sweep** — probes your local IPv4 subnets without requiring root privileges and reads the OS ARP/neighbor table (`ip`, `mac`, IEEE OUI vendor).
2. **mDNS / Bonjour** — queries multicast `224.0.0.251:5353` for printers (`_ipp._tcp`, `_printer._tcp`), web UIs (`_http._tcp`), SMB/NAS, SSH, AirPlay, Cast, HomeKit, and IP cameras.
3. **SNMP v1 / v2c** — queries MIB-2 system (`sysDescr`, `sysObjectID`, `sysName`, `sysLocation`, `sysServices`), Printer-MIB (`prtGeneralSerialNumber`), Entity-MIB (`entPhysicalSerialNum`, manufacturer, model), and `ifPhysAddress` (for MAC addresses across routed VLANs).
4. **Push to Nidus** — sends deduplicated batches to `POST https://<company>.nidus.sh/api/v1/discovery/network`. Nothing becomes an official asset until a person approves it in **Discovery** (or a serial uniquely matches an existing asset).

## Setup

1. In Nidus, open **Administration → Integrations → Device discovery → Network scanner**.
2. Turn on **Network scanner** and click **Add scanner** (give it a name like `HQ Office` and optionally assign its site location and subnets).
3. Copy the one-time scanner token (`nscan_…`).

## Quick start (Node 22+)

```bash
# Dry run first — see what is on your LAN without uploading anything
pnpm --filter @itam/network-scanner build
node packages/network-scanner/dist/cli.mjs --dry-run

# Single scan and upload
NIDUS_URL="https://<company>.nidus.sh" \
NIDUS_SCANNER_TOKEN="nscan_..." \
node packages/network-scanner/dist/cli.mjs --subnet 10.0.10.0/24 --community public

# Continuous mode (runs every 60 minutes)
NIDUS_URL="https://<company>.nidus.sh" \
NIDUS_SCANNER_TOKEN="nscan_..." \
node packages/network-scanner/dist/cli.mjs --subnet 10.0.10.0/24 --interval 60
```

## Docker

Use `--network host` on Linux so the container can read local ARP neighbors and receive mDNS multicast responses:

```bash
docker build -f packages/network-scanner/Dockerfile -t nidus-scanner .
docker run --rm --network host \
  -e NIDUS_URL="https://<company>.nidus.sh" \
  -e NIDUS_SCANNER_TOKEN="nscan_..." \
  -e NIDUS_SUBNETS="10.0.10.0/24" \
  -e NIDUS_SNMP_COMMUNITY="public" \
  -e NIDUS_INTERVAL_MINUTES="60" \
  nidus-scanner
```

## Push API format

Custom scripts or existing monitoring tools can also push directly to `POST https://<company>.nidus.sh/api/v1/discovery/network` with either a scanner token (`Authorization: Bearer nscan_…`) or a company API key (`Authorization: Bearer nds_…`) granted the `discovery.write` scope:

```json
{
  "complete": true,
  "devices": [
    {
      "name": "NPI-COPYROOM",
      "ipAddress": "10.0.10.42",
      "macAddress": "10:60:4B:11:22:33",
      "serial": "VNB3R12345",
      "manufacturer": "HP",
      "model": "LaserJet Pro M404dn",
      "deviceType": "printer",
      "discoveryMethods": ["arp", "snmp", "mdns"],
      "locationHint": "2nd Floor Copy Room"
    }
  ]
}
```
