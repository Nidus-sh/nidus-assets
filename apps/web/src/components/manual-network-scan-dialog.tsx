import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  NETWORK_DEVICE_TYPE_LABELS,
  NETWORK_DISCOVERY_METHOD_LABELS,
  NETWORK_SCAN_BATCH_MAX,
  isNetworkDeviceType,
  isNetworkDiscoveryMethod,
  readConvexError,
} from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import { Radar, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { OptionSelect } from "~/components/option-select";
import { TableFrame } from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { SwitchField } from "~/components/switch-field";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import {
  desktop,
  type DesktopBridge,
  type DesktopNetworkScanProgress,
  type DesktopScannedDevice,
} from "~/lib/desktop";

type Phase = "configure" | "scanning" | "review";

function splitList(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function deviceKey(device: DesktopScannedDevice, index: number): string {
  return `${device.ipAddress}:${device.macAddress ?? ""}:${index}`;
}

export function ManualNetworkScanButton({
  variant = "outline",
  size = "default",
  disabled = false,
}: {
  variant?: "default" | "outline" | "secondary" | "ghost";
  size?: "default" | "sm";
  disabled?: boolean;
}) {
  const [bridge, setBridge] = useState<DesktopBridge | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setBridge(desktop());
  }, []);

  if (!bridge?.networkScanner) return null;

  return (
    <>
      <Button type="button" variant={variant} size={size} disabled={disabled} onClick={() => setOpen(true)}>
        <Radar />
        Scan this network
      </Button>
      <ManualNetworkScanDialog bridge={bridge} open={open} onOpenChange={setOpen} />
    </>
  );
}

function ManualNetworkScanDialog({
  bridge,
  open,
  onOpenChange,
}: {
  bridge: DesktopBridge;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const scanner = bridge.networkScanner!;
  const submitManualScan = useMutation(api.networkScanners.submitManualScan);
  const locations = useQuery(api.locations.list, open ? {} : "skip");

  const [phase, setPhase] = useState<Phase>("configure");
  const [statusLoading, setStatusLoading] = useState(false);
  const [available, setAvailable] = useState(true);
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);
  const [hostName, setHostName] = useState("");
  const [subnetsText, setSubnetsText] = useState("");
  const [locationId, setLocationId] = useState("");
  const [snmpCommunity, setSnmpCommunity] = useState("public");
  const [excludeText, setExcludeText] = useState("");
  const [enableArp, setEnableArp] = useState(true);
  const [enableMdns, setEnableMdns] = useState(true);
  const [enableSnmp, setEnableSnmp] = useState(true);

  const [progress, setProgress] = useState<DesktopNetworkScanProgress | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanSummary, setScanSummary] = useState<{ subnets: string[]; durationMs: number } | null>(null);
  const [devices, setDevices] = useState<DesktopScannedDevice[]>([]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setPhase("configure");
    setScanError(null);
    setProgress(null);
    setStatusLoading(true);
    void scanner
      .status()
      .then((info) => {
        if (!active) return;
        setAvailable(info.available);
        setUnavailableReason(info.reason ?? null);
        setHostName(info.hostName);
        if (info.detectedSubnets.length > 0) {
          setSubnetsText((prev) => (prev.trim() ? prev : info.detectedSubnets.join(", ")));
        }
      })
      .catch(() => {
        if (!active) return;
        setAvailable(false);
        setUnavailableReason("Could not check the local network scanner.");
      })
      .finally(() => {
        if (active) setStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, scanner]);

  const locationOptions = [
    { value: "", label: "No default location" },
    ...(locations?.locations ?? [])
      .filter((loc) => !loc.isArchived)
      .map((loc) => ({ value: loc.id, label: loc.path || loc.name })),
  ];

  const handleOpenChange = (next: boolean) => {
    if (!next && phase === "scanning") {
      void scanner.cancel();
    }
    onOpenChange(next);
  };

  const startScan = async () => {
    setScanError(null);
    setProgress({ stage: "init", message: "Starting local network scan…" });
    setPhase("scanning");
    const unsubscribe = scanner.onProgress((event) => setProgress(event));
    try {
      const subnets = splitList(subnetsText);
      const exclude = splitList(excludeText);
      const result = await scanner.scan({
        ...(subnets.length > 0 ? { subnets } : {}),
        snmpCommunity: snmpCommunity.trim() || "public",
        enableArp,
        enableMdns,
        enableSnmp,
        enableReverseDns: true,
        ...(exclude.length > 0 ? { exclude } : {}),
      });
      if (!result.ok) {
        if (!result.cancelled) {
          setScanError(result.message);
        }
        setPhase("configure");
        return;
      }
      if (result.hostName) setHostName(result.hostName);
      setScanSummary({ subnets: result.subnets, durationMs: result.durationMs });
      setDevices(result.devices);
      setSelected(new Set(result.devices.map((d, i) => deviceKey(d, i))));
      setPhase("review");
    } catch (caught) {
      setScanError(readConvexError(caught, "Network scan failed."));
      setPhase("configure");
    } finally {
      unsubscribe();
    }
  };

  const handleCancelScan = () => {
    void scanner.cancel();
  };

  const selectedDevices = devices.filter((d, i) => selected.has(deviceKey(d, i)));
  const allSelected = devices.length > 0 && selectedDevices.length === devices.length;

  const toggleAll = (checked: boolean) => {
    setSelected(checked ? new Set(devices.map((d, i) => deviceKey(d, i))) : new Set());
  };

  const toggleOne = (key: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const handleSubmit = async () => {
    if (selectedDevices.length === 0) return;
    setSubmitting(true);
    try {
      let upserted = 0;
      let assetsLinked = 0;
      let assetsCreated = 0;
      const scannerLabel = hostName ? `${hostName} (Manual)` : "Desktop (Manual)";
      for (let i = 0; i < selectedDevices.length; i += NETWORK_SCAN_BATCH_MAX) {
        const chunk = selectedDevices.slice(i, i + NETWORK_SCAN_BATCH_MAX);
        const res = await submitManualScan({
          devices: chunk,
          ...(locationId ? { locationId: locationId as Id<"locations"> } : {}),
          scannerLabel,
          ...(bridge.version ? { scannerVersion: bridge.version } : {}),
          platform: "desktop",
        });
        upserted += res.stats.upserted;
        assetsLinked += res.stats.assetsLinked;
        assetsCreated += res.stats.assetsCreated;
      }
      const details = [
        assetsLinked > 0 ? `${assetsLinked} auto-linked` : null,
        assetsCreated > 0 ? `${assetsCreated} created` : null,
      ]
        .filter(Boolean)
        .join(", ");
      toast.success(
        `Sent ${upserted} ${upserted === 1 ? "device" : "devices"} to Discovery${details ? ` (${details})` : ""}.`,
      );
      onOpenChange(false);
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not send scanned devices to Discovery."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className={phase === "review" ? "max-w-3xl" : "max-w-lg"}>
        <DialogHeader>
          <DialogTitle>Scan local network</DialogTitle>
          <DialogDescription>
            {phase === "configure"
              ? "Discover unmanaged devices on this computer’s LAN via ARP, mDNS, and SNMP, then review before sending to Discovery."
              : phase === "scanning"
                ? "Scanning your local network. Nothing is sent to Nidus until you review the results."
                : `Found ${devices.length} ${devices.length === 1 ? "device" : "devices"}${
                    scanSummary ? ` across ${scanSummary.subnets.join(", ")} in ${(scanSummary.durationMs / 1000).toFixed(1)}s` : ""
                  }.`}
          </DialogDescription>
        </DialogHeader>

        {phase === "configure" ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void startScan();
            }}
          >
            <FieldGroup>
              {!available && !statusLoading ? (
                <Alert variant="destructive">
                  <AlertTitle>Scanner unavailable</AlertTitle>
                  <AlertDescription>{unavailableReason ?? "The built-in network scanner is unavailable."}</AlertDescription>
                </Alert>
              ) : null}
              {scanError ? (
                <Alert variant="destructive">
                  <AlertTitle>Scan failed</AlertTitle>
                  <AlertDescription>{scanError}</AlertDescription>
                </Alert>
              ) : null}
              <Field>
                <FieldLabel htmlFor="manual-scan-subnets">Subnets to scan</FieldLabel>
                <Input
                  id="manual-scan-subnets"
                  value={subnetsText}
                  onChange={(event) => setSubnetsText(event.target.value)}
                  placeholder="10.0.10.0/24, 192.168.1.0/24"
                  className="font-mono"
                />
                <FieldDescription>
                  Comma-separated IPv4 CIDRs (/16 to /32). Leave blank to auto-detect this computer’s local interfaces
                  {hostName ? ` (${hostName})` : ""}.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="manual-scan-location">Site location (optional)</FieldLabel>
                <OptionSelect
                  id="manual-scan-location"
                  ariaLabel="Site location"
                  value={locationId}
                  onValueChange={setLocationId}
                  options={locationOptions}
                />
                <FieldDescription>Assets approved from this scan start in this location.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="manual-scan-community">SNMP v1/v2c read community</FieldLabel>
                <Input
                  id="manual-scan-community"
                  value={snmpCommunity}
                  onChange={(event) => setSnmpCommunity(event.target.value)}
                  placeholder="public"
                  disabled={!enableSnmp}
                />
              </Field>
              <div className="flex flex-col gap-2">
                <SwitchField
                  id="manual-scan-arp"
                  label="ARP neighbor sweep (IP + MAC + vendor)"
                  checked={enableArp}
                  onCheckedChange={setEnableArp}
                />
                <SwitchField
                  id="manual-scan-mdns"
                  label="mDNS / Bonjour discovery (printers, cameras, NAS, IoT)"
                  checked={enableMdns}
                  onCheckedChange={setEnableMdns}
                />
                <SwitchField
                  id="manual-scan-snmp"
                  label="SNMP v1/v2c queries (serial, model, location)"
                  checked={enableSnmp}
                  onCheckedChange={setEnableSnmp}
                />
              </div>
              <Field>
                <FieldLabel htmlFor="manual-scan-exclude">Exclude (optional)</FieldLabel>
                <Input
                  id="manual-scan-exclude"
                  value={excludeText}
                  onChange={(event) => setExcludeText(event.target.value)}
                  placeholder="10.0.10.1, 10.0.10.200/29"
                  className="font-mono"
                />
                <FieldDescription>Comma-separated IPs, CIDRs, or MAC addresses to skip.</FieldDescription>
              </Field>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={!available || statusLoading || (!enableArp && !enableMdns && !enableSnmp)}
                >
                  <Radar />
                  Start scan
                </Button>
              </DialogFooter>
            </FieldGroup>
          </form>
        ) : phase === "scanning" ? (
          <div className="flex flex-col gap-4 py-4">
            <div className="flex items-center gap-3 rounded-lg border p-4">
              <Spinner className="size-5" />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">{progress?.message ?? "Scanning local network…"}</div>
                <div className="text-xs text-muted-foreground">
                  Probing local subnets without root access. This usually takes 5–15 seconds.
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={handleCancelScan}>
                Cancel scan
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {devices.length === 0 ? (
              <Alert>
                <AlertTitle>No devices found</AlertTitle>
                <AlertDescription>
                  Check that this computer is connected to the target LAN/VLAN and that macOS/Windows allows local
                  network access for Nidus, then try again.
                </AlertDescription>
              </Alert>
            ) : (
              <>
                <div className="max-h-96 overflow-y-auto">
                  <TableFrame>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-10">
                            <Checkbox
                              aria-label="Select all devices"
                              checked={allSelected}
                              onCheckedChange={(checked) => toggleAll(checked === true)}
                            />
                          </TableHead>
                          <TableHead>Device</TableHead>
                          <TableHead>Network</TableHead>
                          <TableHead className="hidden sm:table-cell">Methods</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {devices.map((device, index) => {
                          const key = deviceKey(device, index);
                          const isChecked = selected.has(key);
                          const typeLabel = isNetworkDeviceType(device.deviceType)
                            ? NETWORK_DEVICE_TYPE_LABELS[device.deviceType]
                            : "Network device";
                          return (
                            <TableRow key={key}>
                              <TableCell>
                                <Checkbox
                                  aria-label={`Select ${device.name ?? device.ipAddress}`}
                                  checked={isChecked}
                                  onCheckedChange={(checked) => toggleOne(key, checked === true)}
                                />
                              </TableCell>
                              <TableCell>
                                <div className="flex flex-wrap items-center gap-1.5 font-medium">
                                  <span>{device.name ?? device.hostname ?? device.ipAddress}</span>
                                  <ToneBadge tone="neutral">{typeLabel}</ToneBadge>
                                </div>
                                <div className="mt-0.5 text-xs text-muted-foreground">
                                  {[device.manufacturer, device.model, device.serial ? `S/N ${device.serial}` : null]
                                    .filter(Boolean)
                                    .join(" · ") || "—"}
                                </div>
                              </TableCell>
                              <TableCell>
                                <div className="font-mono text-xs">{device.ipAddress}</div>
                                {device.macAddress ? (
                                  <div className="font-mono text-xs text-muted-foreground">{device.macAddress}</div>
                                ) : null}
                              </TableCell>
                              <TableCell className="hidden sm:table-cell">
                                <div className="flex flex-wrap gap-1">
                                  {device.discoveryMethods.map((method) => (
                                    <ToneBadge key={method} tone="info">
                                      {isNetworkDiscoveryMethod(method) ? NETWORK_DISCOVERY_METHOD_LABELS[method] : method}
                                    </ToneBadge>
                                  ))}
                                </div>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </TableFrame>
                </div>
                <p className="text-xs text-muted-foreground">
                  Selected devices enter Discovery for review (or auto-link if a serial uniquely matches an asset).
                  Existing devices from other scanners are never marked missing.
                </p>
              </>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPhase("configure")} disabled={submitting}>
                <RefreshCw />
                Scan again
              </Button>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
                Close
              </Button>
              {devices.length > 0 ? (
                <Button type="button" disabled={submitting || selectedDevices.length === 0} onClick={() => void handleSubmit()}>
                  {submitting
                    ? "Sending…"
                    : `Send ${selectedDevices.length} ${selectedDevices.length === 1 ? "device" : "devices"} to Discovery`}
                </Button>
              ) : null}
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
