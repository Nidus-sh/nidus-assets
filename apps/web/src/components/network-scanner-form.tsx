import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { readConvexError } from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import { Copy, Plus, Radar, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { ManualNetworkScanButton } from "~/components/manual-network-scan-dialog";
import { OptionSelect } from "~/components/option-select";
import { TableFrame, TableMessage, formatWhen } from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { SwitchField } from "~/components/switch-field";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";

export type NetworkScannerSettings = NonNullable<
  ReturnType<typeof useQuery<typeof api.networkScanners.getSettings>>
>;

function copyText(value: string, label: string) {
  void navigator.clipboard
    ?.writeText(value)
    .then(() => toast.success(`${label} copied`))
    .catch(() => toast.error("Copy failed. Select the text instead."));
}

export function NetworkScannerForm({ settings }: { settings: NetworkScannerSettings }) {
  const setEnabled = useMutation(api.networkScanners.setEnabled);
  const createScanner = useMutation(api.networkScanners.createScanner);
  const revokeScanner = useMutation(api.networkScanners.revokeScanner);
  const locations = useQuery(api.locations.list, {});

  const [toggling, setToggling] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [name, setName] = useState("");
  const [locationId, setLocationId] = useState("");
  const [subnetsText, setSubnetsText] = useState("");
  const [creating, setCreating] = useState(false);
  const [issued, setIssued] = useState<{ token: string; name: string; subnets: string[] } | null>(null);
  const [revoking, setRevoking] = useState<{ id: Id<"networkScanners">; name: string } | null>(null);

  const origin = typeof window === "undefined" ? "https://<company>.nidus.sh" : window.location.origin;
  const endpoint = `${origin}/api/v1/discovery/network`;

  const locationOptions = [
    { value: "", label: "No default location" },
    ...(locations?.locations ?? [])
      .filter((loc) => !loc.isArchived)
      .map((loc) => ({ value: loc.id, label: loc.path || loc.name })),
  ];

  const handleToggle = (checked: boolean) => {
    setToggling(true);
    void setEnabled({ enabled: checked })
      .then(() => toast.success(checked ? "Network scanner discovery turned on" : "Network scanner discovery turned off"))
      .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not update network scanner settings.")))
      .finally(() => setToggling(false));
  };

  const handleCreate = () => {
    setCreating(true);
    const subnets = subnetsText
      .split(/[\n,]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    void createScanner({
      name: name.trim(),
      ...(locationId ? { locationId: locationId as Id<"locations"> } : {}),
      ...(subnets.length > 0 ? { subnets } : {}),
    })
      .then((res) => {
        setIssued({ token: res.token, name: name.trim(), subnets });
        toast.success("Network scanner created");
      })
      .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not create scanner.")))
      .finally(() => setCreating(false));
  };

  const subnetFlags = issued?.subnets.length
    ? ` ${issued.subnets.map((s) => `--subnet ${s}`).join(" ")}`
    : "";
  const cliCommand = issued
    ? `NIDUS_URL="${origin}" NIDUS_SCANNER_TOKEN="${issued.token}" node packages/network-scanner/dist/cli.mjs${subnetFlags} --interval 60`
    : "";
  const dockerCommand = issued
    ? `docker run --rm --network host -e NIDUS_URL="${origin}" -e NIDUS_SCANNER_TOKEN="${issued.token}"${
        issued.subnets.length ? ` -e NIDUS_SUBNETS="${issued.subnets.join(",")}"` : ""
      } -e NIDUS_INTERVAL_MINUTES="60" nidus-scanner`
    : "";

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        Run a small scanner inside each office LAN to find printers, switches, access points, cameras, UPS units, and
        IoT devices over ARP, SNMP, and mDNS. Scanners push to{" "}
        <span className="font-mono text-xs">{endpoint}</span>, and devices appear in Discovery for approval.
      </p>

      {!settings.entitled ? (
        <Alert>
          <AlertTitle>Needs the Device management add-on</AlertTitle>
          <AlertDescription>
            Network scanning comes with the Device management add-on or the Business plan.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <ToneBadge tone={settings.enabled ? "good" : "muted"}>
          {settings.enabled ? "Accepting scan reports" : "Off"}
        </ToneBadge>
        <ToneBadge tone={settings.scanners.length > 0 ? "info" : "muted"}>
          {settings.scanners.length === 1 ? "1 active scanner" : `${settings.scanners.length} active scanners`}
        </ToneBadge>
        {settings.lastSync?.finishedAt ? (
          <span className="text-xs text-muted-foreground">
            Last report {formatWhen(settings.lastSync.finishedAt)}
          </span>
        ) : null}
      </div>

      <SwitchField
        id="network-scanner-enabled"
        label="Accept network scanner reports"
        checked={settings.enabled}
        disabled={toggling || !settings.entitled}
        onCheckedChange={handleToggle}
      />

      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="text-sm font-medium">Registered scanners</div>
          <div className="flex items-center gap-2">
            <ManualNetworkScanButton size="sm" disabled={!settings.entitled || !settings.enabled} />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!settings.entitled}
              onClick={() => {
                setName("");
                setLocationId("");
                setSubnetsText("");
                setIssued(null);
                setAddOpen(true);
              }}
            >
              <Plus />
              Add scanner
            </Button>
          </div>
        </div>

        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Scanner</TableHead>
                <TableHead className="hidden md:table-cell">Token</TableHead>
                <TableHead className="hidden sm:table-cell">Last report</TableHead>
                <TableHead className="w-12" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {settings.scanners.length === 0 ? (
                <TableMessage colSpan={4}>
                  No scanners registered yet. Add one for each office or VLAN you want to scan.
                </TableMessage>
              ) : (
                settings.scanners.map((scanner) => (
                  <TableRow key={scanner.id}>
                    <TableCell>
                      <div className="flex items-center gap-2 font-medium">
                        <Radar className="size-3.5 text-muted-foreground" aria-hidden />
                        {scanner.name}
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        {[
                          scanner.locationName,
                          scanner.subnets.length > 0 ? scanner.subnets.join(", ") : null,
                          scanner.lastScannerVersion ? `v${scanner.lastScannerVersion}` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ") || "Auto-detect subnets"}
                      </div>
                    </TableCell>
                    <TableCell className="hidden font-mono text-xs md:table-cell">
                      {scanner.tokenPrefix}…
                    </TableCell>
                    <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">
                      {scanner.lastSeenAt ? (
                        <div>
                          <div>{formatWhen(scanner.lastSeenAt)}</div>
                          {scanner.lastReportStats ? (
                            <div className="tabular-nums">
                              {scanner.lastReportStats.seen} seen
                              {scanner.lastReportStats.assetsLinked > 0
                                ? ` · ${scanner.lastReportStats.assetsLinked} linked`
                                : ""}
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        "Waiting for first scan"
                      )}
                    </TableCell>
                    <TableCell>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={`Revoke ${scanner.name}`}
                        onClick={() => setRevoking({ id: scanner.id, name: scanner.name })}
                      >
                        <Trash2 />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </div>

      <ConfirmDialog
        destructive
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={`Revoke “${revoking?.name}”?`}
        description="That scanner token stops working right away. Existing discovered devices stay in Nidus."
        confirmLabel="Revoke scanner"
        onConfirm={async () => {
          if (!revoking) return;
          try {
            await revokeScanner({ scannerId: revoking.id });
            toast.success("Scanner revoked");
          } catch (caught) {
            toast.error(readConvexError(caught, "Could not revoke scanner."));
            return false;
          }
        }}
      />

      <Dialog
        open={addOpen}
        onOpenChange={(open) => {
          setAddOpen(open);
          if (!open) setIssued(null);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{issued ? `Connect ${issued.name}` : "Add network scanner"}</DialogTitle>
            <DialogDescription>
              {issued
                ? "Copy this scanner token now. Nidus stores only a hash and cannot show it again."
                : "Create a token for a scanner running inside your local network."}
            </DialogDescription>
          </DialogHeader>

          {issued ? (
            <div className="flex flex-col gap-4">
              <Field>
                <FieldLabel htmlFor="scanner-token-once">Scanner token</FieldLabel>
                <div className="flex gap-2">
                  <Input id="scanner-token-once" readOnly value={issued.token} className="font-mono text-xs" />
                  <Button type="button" variant="outline" onClick={() => copyText(issued.token, "Scanner token")}>
                    <Copy />
                    Copy
                  </Button>
                </div>
              </Field>
              <Field>
                <FieldLabel htmlFor="scanner-cli-cmd">Node 22+ command</FieldLabel>
                <div className="flex gap-2">
                  <Input id="scanner-cli-cmd" readOnly value={cliCommand} className="font-mono text-xs" />
                  <Button type="button" variant="outline" onClick={() => copyText(cliCommand, "CLI command")}>
                    <Copy />
                    Copy
                  </Button>
                </div>
                <FieldDescription>
                  Pass <span className="font-mono">--dry-run</span> first to preview devices locally without uploading.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="scanner-docker-cmd">Docker command (Linux host network)</FieldLabel>
                <div className="flex gap-2">
                  <Input id="scanner-docker-cmd" readOnly value={dockerCommand} className="font-mono text-xs" />
                  <Button type="button" variant="outline" onClick={() => copyText(dockerCommand, "Docker command")}>
                    <Copy />
                    Copy
                  </Button>
                </div>
              </Field>
              <DialogFooter>
                <Button type="button" onClick={() => setAddOpen(false)}>
                  Done
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                handleCreate();
              }}
            >
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="scanner-name">Scanner name</FieldLabel>
                  <Input
                    id="scanner-name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="HQ Office"
                    required
                  />
                  <FieldDescription>Name it after the site or VLAN it watches.</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="scanner-location">Default site location (optional)</FieldLabel>
                  <OptionSelect
                    id="scanner-location"
                    ariaLabel="Default site location"
                    value={locationId}
                    onValueChange={setLocationId}
                    options={locationOptions}
                  />
                  <FieldDescription>
                    Assets created from this scanner’s discoveries start in this location.
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="scanner-subnets">Subnets to scan (optional)</FieldLabel>
                  <Input
                    id="scanner-subnets"
                    value={subnetsText}
                    onChange={(event) => setSubnetsText(event.target.value)}
                    placeholder="10.0.10.0/24, 192.168.1.0/24"
                    className="font-mono"
                  />
                  <FieldDescription>
                    Comma-separated IPv4 CIDRs (/16 to /32). Leave blank to auto-detect on the scanner host.
                  </FieldDescription>
                </Field>
                <DialogFooter>
                  <Button type="button" variant="outline" onClick={() => setAddOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" disabled={creating || !name.trim()}>
                    {creating ? "Creating…" : "Create scanner"}
                  </Button>
                </DialogFooter>
              </FieldGroup>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
