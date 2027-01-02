import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  COMPLIANCE_STATES,
  COMPLIANCE_STATE_LABELS,
  DEPRECIATION_METHOD_LABELS,
  ENCRYPTION_STATES,
  ENCRYPTION_STATE_LABELS,
  OS_EOL_STATUS_LABELS,
  formatMinor,
  readConvexError,
  type ComplianceState,
  type EncryptionState,
  type OsEolStatus,
} from "@itam/shared";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { Plus, Shield, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { BlockSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { DetailList, Section, TableFrame, TableMessage, formatDate } from "~/components/page-kit";
import { ToneBadge, type Tone } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";

function encTone(s: EncryptionState): Tone {
  if (s === "encrypted") return "good";
  if (s === "not_encrypted") return "bad";
  return "muted";
}

function compTone(s: ComplianceState): Tone {
  if (s === "compliant") return "good";
  if (s === "noncompliant") return "bad";
  if (s === "in_grace_period") return "warn";
  return "muted";
}

function eolTone(s: OsEolStatus): Tone {
  if (s === "supported") return "good";
  if (s === "approaching_eol") return "warn";
  if (s === "eol") return "bad";
  return "muted";
}

export function AssetTcoSection({ assetId }: { assetId: Id<"assets"> }) {
  const tco = useQuery(api.fiscal.assetTco, { assetId });

  if (tco === undefined) {
    return (
      <Section title="Total cost of ownership">
        <BlockSkeleton lines={3} label="Loading TCO…" />
      </Section>
    );
  }
  if (!tco || (tco.currencies.length === 0 && !tco.bookValue)) {
    return null;
  }

  return (
    <Section title="Total cost of ownership">
      <div className="flex flex-col gap-4 rounded-lg border bg-card p-4 text-sm">
        {tco.bookValue ? (
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b pb-3">
            <div>
              <div className="text-xs text-muted-foreground">Current book value</div>
              <div className="text-lg font-semibold tabular-nums">
                {formatMinor(tco.bookValue.minor, tco.bookValue.currency)}
              </div>
            </div>
            <div className="text-right text-xs text-muted-foreground">
              {DEPRECIATION_METHOD_LABELS[tco.bookValue.method]} · {tco.bookValue.months} months
              {tco.bookValue.salvagePct > 0 ? ` · ${tco.bookValue.salvagePct}% salvage floor` : ""}
            </div>
          </div>
        ) : null}

        {tco.currencies.map((bucket) => (
          <div key={bucket.currency} className="flex flex-col gap-2">
            {tco.currencies.length > 1 ? (
              <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {bucket.currency}
              </div>
            ) : null}
            <DetailList
              bare
              items={[
                ["Purchase cost", formatMinor(bucket.purchaseCostMinor, bucket.currency)],
                ["Repairs & maintenance", formatMinor(bucket.repairMinor, bucket.currency)],
                ["Allocated contracts", formatMinor(bucket.contractAllocatedMinor, bucket.currency)],
                ["Assigned licenses", formatMinor(bucket.licenseMinor, bucket.currency)],
                ...(bucket.buyoutProceedsMinor > 0
                  ? [["Resale / buyout proceeds", `-${formatMinor(bucket.buyoutProceedsMinor, bucket.currency)}`] as [string, string]]
                  : []),
                [
                  "Net TCO",
                  <span className="font-semibold tabular-nums">
                    {formatMinor(bucket.netTcoMinor, bucket.currency)}
                  </span>,
                ],
              ]}
            />
          </div>
        ))}
        <p className="text-xs text-muted-foreground">
          Combines purchase price, {tco.counts.repairs} repair{tco.counts.repairs === 1 ? "" : "s"}, prorated shares of{" "}
          {tco.counts.contracts} contract{tco.counts.contracts === 1 ? "" : "s"} and {tco.counts.licenses} software
          license{tco.counts.licenses === 1 ? "" : "s"}. Currencies are never mixed.
        </p>
      </div>
    </Section>
  );
}

export function AssetPostureTab({
  assetId,
  assetTag,
  archived,
}: {
  assetId: Id<"assets">;
  assetTag: string;
  archived: boolean;
}) {
  const data = useQuery(api.endpointPosture.forAsset, { assetId });
  const recordTelemetry = useMutation(api.endpointPosture.recordTelemetry);
  const addSoftware = useMutation(api.endpointPosture.addInstalledSoftware);
  const removeSoftware = useMutation(api.endpointPosture.removeInstalledSoftware);

  const [telOpen, setTelOpen] = useState(false);
  const [swOpen, setSwOpen] = useState(false);
  const [savingTel, setSavingTel] = useState(false);
  const [savingSw, setSavingSw] = useState(false);

  const [encState, setEncState] = useState<EncryptionState>("unknown");
  const [compState, setCompState] = useState<ComplianceState>("unknown");
  const [osName, setOsName] = useState("");
  const [osVersion, setOsVersion] = useState("");
  const [cpuModel, setCpuModel] = useState("");
  const [ramGb, setRamGb] = useState("");
  const [storageTotalGb, setStorageTotalGb] = useState("");
  const [storageFreeGb, setStorageFreeGb] = useState("");
  const [batteryHealthPct, setBatteryHealthPct] = useState("");
  const [ipAddress, setIpAddress] = useState("");

  const [swName, setSwName] = useState("");
  const [swVersion, setSwVersion] = useState("");
  const [swPublisher, setSwPublisher] = useState("");

  if (data === undefined) {
    return <BlockSkeleton lines={5} label="Loading security posture…" />;
  }
  if (!data) {
    return <p className="text-sm text-muted-foreground">Posture information is unavailable for this asset.</p>;
  }

  const tel = data.telemetry;
  const enc: EncryptionState = tel?.encryptionState ?? "unknown";
  const comp: ComplianceState = tel?.complianceState ?? "unknown";

  function openTelDialog() {
    setEncState(tel?.encryptionState ?? "unknown");
    setCompState(tel?.complianceState ?? "unknown");
    setOsName(tel?.osName ?? data?.effectiveOs ?? "");
    setOsVersion(tel?.osVersion ?? "");
    setCpuModel(tel?.cpuModel ?? "");
    setRamGb(tel?.ramGb !== undefined ? String(tel.ramGb) : "");
    setStorageTotalGb(tel?.storageTotalGb !== undefined ? String(tel.storageTotalGb) : "");
    setStorageFreeGb(tel?.storageFreeGb !== undefined ? String(tel.storageFreeGb) : "");
    setBatteryHealthPct(tel?.batteryHealthPct !== undefined ? String(tel.batteryHealthPct) : "");
    setIpAddress(tel?.ipAddress ?? data?.fallback?.ipAddress ?? "");
    setTelOpen(true);
  }

  function optionalNum(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : undefined;
  }

  return (
    <div className="flex flex-col gap-6">
      <Section
        title="Security posture & OS lifecycle"
        actions={
          data.canManage && !archived ? (
            <Button type="button" size="sm" variant="outline" onClick={openTelDialog}>
              <Shield />
              {tel ? "Update telemetry" : "Record telemetry"}
            </Button>
          ) : null
        }
      >
        <div className="rounded-lg border bg-card p-4">
          <DetailList
            bare
            items={[
              ["Encryption", <ToneBadge tone={encTone(enc)}>{ENCRYPTION_STATE_LABELS[enc]}</ToneBadge>],
              ["Compliance", <ToneBadge tone={compTone(comp)}>{COMPLIANCE_STATE_LABELS[comp]}</ToneBadge>],
              ["Operating system", data.effectiveOs ?? "Not reported"],
              [
                "OS lifecycle",
                <span className="inline-flex flex-wrap items-center gap-2">
                  <ToneBadge tone={eolTone(data.osLifecycle.status)}>
                    {OS_EOL_STATUS_LABELS[data.osLifecycle.status]}
                  </ToneBadge>
                  {data.osLifecycle.eolDay ? (
                    <span className="text-xs text-muted-foreground">
                      EOL {data.osLifecycle.eolDay}
                      {data.osLifecycle.daysRemaining !== null
                        ? data.osLifecycle.daysRemaining < 0
                          ? ` (${Math.abs(data.osLifecycle.daysRemaining)} days ago)`
                          : ` (${data.osLifecycle.daysRemaining} days left)`
                        : ""}
                    </span>
                  ) : null}
                </span>,
              ],
              ["CPU", tel?.cpuModel ?? null],
              ["RAM", tel?.ramGb !== undefined ? `${tel.ramGb} GB` : null],
              [
                "Storage",
                tel?.storageTotalGb !== undefined
                  ? tel.storageFreeGb !== undefined
                    ? `${tel.storageFreeGb} GB free of ${tel.storageTotalGb} GB`
                    : `${tel.storageTotalGb} GB`
                  : null,
              ],
              ["Battery health", tel?.batteryHealthPct !== undefined ? `${tel.batteryHealthPct}%` : null],
              ["IP address", tel?.ipAddress ?? data.fallback?.ipAddress ?? null],
              [
                "Last check-in",
                tel?.lastCheckInAt
                  ? formatDate(tel.lastCheckInAt)
                  : data.fallback?.lastCheckInAt
                    ? formatDate(data.fallback.lastCheckInAt)
                    : null,
              ],
              ["Source", tel?.source ?? data.fallback?.source ?? null],
            ]}
          />
        </div>
      </Section>

      <Section
        title="Installed software (SAM)"
        actions={
          data.canManage && !archived ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setSwName("");
                setSwVersion("");
                setSwPublisher("");
                setSwOpen(true);
              }}
            >
              <Plus />
              Add software
            </Button>
          ) : null
        }
      >
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Software</TableHead>
                <TableHead>Version</TableHead>
                <TableHead>Publisher</TableHead>
                <TableHead>License match</TableHead>
                {data.canManage && !archived ? <TableHead className="w-12" /> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.installedSoftware.length === 0 ? (
                <TableMessage colSpan={data.canManage && !archived ? 5 : 4}>
                  No installed software recorded for {assetTag} yet.
                </TableMessage>
              ) : (
                data.installedSoftware.map((sw) => (
                  <TableRow key={sw._id}>
                    <TableCell className="font-medium">{sw.name}</TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">{sw.version ?? "—"}</TableCell>
                    <TableCell className="text-muted-foreground">{sw.publisher ?? "—"}</TableCell>
                    <TableCell>
                      {sw.matchedLicenseName ? (
                        <Link to="/licenses" className="text-primary hover:underline">
                          <ToneBadge tone="good">{sw.matchedLicenseName}</ToneBadge>
                        </Link>
                      ) : (
                        <ToneBadge tone="warn">Unlicensed</ToneBadge>
                      )}
                    </TableCell>
                    {data.canManage && !archived ? (
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Remove ${sw.name}`}
                          onClick={() => {
                            void removeSoftware({ id: sw._id })
                              .then(() => toast.success(`Removed ${sw.name}`))
                              .catch((err: unknown) => toast.error(readConvexError(err, "Could not remove software.")));
                          }}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </Section>

      <Dialog open={telOpen} onOpenChange={setTelOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Record endpoint telemetry</DialogTitle>
            <DialogDescription>
              Update disk encryption, compliance posture, OS version, and hardware health for {assetTag}.
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              setSavingTel(true);
              void recordTelemetry({
                assetId,
                encryptionState: encState,
                complianceState: compState,
                osName: osName.trim() || undefined,
                osVersion: osVersion.trim() || undefined,
                cpuModel: cpuModel.trim() || undefined,
                ramGb: optionalNum(ramGb),
                storageTotalGb: optionalNum(storageTotalGb),
                storageFreeGb: optionalNum(storageFreeGb),
                batteryHealthPct: optionalNum(batteryHealthPct),
                ipAddress: ipAddress.trim() || undefined,
              })
                .then(() => {
                  toast.success("Endpoint telemetry updated.");
                  setTelOpen(false);
                })
                .catch((err: unknown) => toast.error(readConvexError(err, "Could not update telemetry.")))
                .finally(() => setSavingTel(false));
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="tel-enc">Disk encryption</FieldLabel>
                <OptionSelect
                  id="tel-enc"
                  value={encState}
                  onValueChange={(v) => setEncState(v as EncryptionState)}
                  options={ENCRYPTION_STATES.map((s) => ({ value: s, label: ENCRYPTION_STATE_LABELS[s] }))}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="tel-comp">Compliance</FieldLabel>
                <OptionSelect
                  id="tel-comp"
                  value={compState}
                  onValueChange={(v) => setCompState(v as ComplianceState)}
                  options={COMPLIANCE_STATES.map((s) => ({ value: s, label: COMPLIANCE_STATE_LABELS[s] }))}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="tel-os">Operating system</FieldLabel>
                <Input
                  id="tel-os"
                  value={osName}
                  placeholder="e.g. macOS 15 or Windows 11 24H2"
                  onChange={(e) => setOsName(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="tel-os-ver">OS version / build</FieldLabel>
                <Input
                  id="tel-os-ver"
                  value={osVersion}
                  placeholder="e.g. 15.2 or 10.0.26100"
                  onChange={(e) => setOsVersion(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="tel-cpu">CPU</FieldLabel>
                <Input id="tel-cpu" value={cpuModel} placeholder="Apple M3 Pro" onChange={(e) => setCpuModel(e.target.value)} />
              </Field>
              <Field>
                <FieldLabel htmlFor="tel-ip">IP address</FieldLabel>
                <Input id="tel-ip" value={ipAddress} placeholder="10.0.10.25" onChange={(e) => setIpAddress(e.target.value)} />
              </Field>
              <Field>
                <FieldLabel htmlFor="tel-ram">RAM (GB)</FieldLabel>
                <Input id="tel-ram" inputMode="decimal" value={ramGb} onChange={(e) => setRamGb(e.target.value)} />
              </Field>
              <Field>
                <FieldLabel htmlFor="tel-battery">Battery health (%)</FieldLabel>
                <Input
                  id="tel-battery"
                  inputMode="numeric"
                  value={batteryHealthPct}
                  onChange={(e) => setBatteryHealthPct(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="tel-st-total">Storage total (GB)</FieldLabel>
                <Input
                  id="tel-st-total"
                  inputMode="decimal"
                  value={storageTotalGb}
                  onChange={(e) => setStorageTotalGb(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="tel-st-free">Storage free (GB)</FieldLabel>
                <Input
                  id="tel-st-free"
                  inputMode="decimal"
                  value={storageFreeGb}
                  onChange={(e) => setStorageFreeGb(e.target.value)}
                />
              </Field>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setTelOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={savingTel}>
                {savingTel ? "Saving…" : "Save telemetry"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={swOpen} onOpenChange={setSwOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add installed software</DialogTitle>
            <DialogDescription>
              Titles are automatically matched against your active Software Licenses for SAM compliance.
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!swName.trim()) return;
              setSavingSw(true);
              void addSoftware({
                assetId,
                name: swName.trim(),
                version: swVersion.trim() || undefined,
                publisher: swPublisher.trim() || undefined,
              })
                .then((res) => {
                  toast.success(res.matchedLicenseId ? "Software added and matched to a license." : "Software added.");
                  setSwOpen(false);
                })
                .catch((err: unknown) => toast.error(readConvexError(err, "Could not add software.")))
                .finally(() => setSavingSw(false));
            }}
          >
            <Field>
              <FieldLabel htmlFor="sw-name">Software title</FieldLabel>
              <Input
                id="sw-name"
                required
                value={swName}
                placeholder="e.g. Adobe Acrobat Pro"
                onChange={(e) => setSwName(e.target.value)}
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="sw-version">Version (optional)</FieldLabel>
                <Input id="sw-version" value={swVersion} placeholder="2024.005" onChange={(e) => setSwVersion(e.target.value)} />
              </Field>
              <Field>
                <FieldLabel htmlFor="sw-pub">Publisher (optional)</FieldLabel>
                <Input id="sw-pub" value={swPublisher} placeholder="Adobe" onChange={(e) => setSwPublisher(e.target.value)} />
              </Field>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setSwOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={savingSw || !swName.trim()}>
                {savingSw ? "Saving…" : "Add"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
