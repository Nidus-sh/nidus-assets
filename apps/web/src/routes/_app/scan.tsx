import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import { INITIAL_SCAN_GATE, gateScan, normalizeScanCode, type ScanGateState } from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { Boxes, Camera, CameraOff, Flashlight, MapPin, ScanLine, Search, Warehouse } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { PageSkeleton } from "~/components/loading";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { cameraErrorMessage, createFrameDecoder, type FrameDecoder } from "~/lib/barcode-scanner";
import { isPhoneCamera, preferredCamera, saveCamera, savedCamera, type CameraOption } from "~/lib/camera-choice";
import { OptionSelect } from "~/components/option-select";
import { PageHeader } from "~/components/page-kit";

export const Route = createFileRoute("/_app/scan")({
  head: () => ({ meta: [{ title: "Scan · Nidus" }] }),
  component: ScanPage,
});

/** Time between decode attempts. Native detection is cheap; zxing is not. */
const DECODE_INTERVAL_MS = { native: 120, zxing: 260 } as const;

type CameraState = "idle" | "starting" | "running" | "error" | "unsupported";

function ScanPage() {
  const access = useMyAccess();
  const allowed = (access?.permissions ?? []).some((permission) => permission === "assets.read" || permission === "inventory.read");
  const [code, setCode] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [recent, setRecent] = useState<string[]>([]);
  const result = useQuery(api.scan.identify, allowed && code ? { code } : "skip");

  const accept = useCallback((next: string) => {
    setCode(next);
    setRecent((list) => [next, ...list.filter((entry) => entry !== next)].slice(0, 6));
    navigator.vibrate?.(30);
  }, []);

  if (access === undefined) {
    return <PageSkeleton variant="settings" label="Loading…" />;
  }
  if (!allowed) {
    return (
      <Alert>
        <AlertTitle>Scanning is closed</AlertTitle>
        <AlertDescription>This role cannot read assets or inventory.</AlertDescription>
      </Alert>
    );
  }

  const submitTyped = (event: FormEvent) => {
    event.preventDefault();
    const normalized = normalizeScanCode(typed);
    if (normalized) {
      accept(normalized);
      setTyped("");
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
      <PageHeader
        title="Scan"
        description={<>Point the camera at an asset tag, a SKU label, or a location label. A USB or Bluetooth scanner works in the box below.</>}
      />

      <CameraScanner onCode={accept} />

      <form onSubmit={submitTyped} className="flex gap-2" role="search" aria-label="Look up a code">
        <Input
          aria-label="Code"
          name="code"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder="LAP-100, SKU:CABLE-C, LOC:HQ-2"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="characters"
          spellCheck={false}
          inputMode="text"
          enterKeyHint="search"
          className="font-mono"
        />
        <Button type="submit" disabled={!normalizeScanCode(typed)}>
          <Search />
          Look up
        </Button>
      </form>

      {code ? <ScanResult code={code} matches={result?.matches} /> : null}

      {recent.length > 1 ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Recent:</span>
          {recent.slice(1).map((entry) => (
            <Button key={entry} type="button" size="sm" variant="outline" className="font-mono" onClick={() => setCode(entry)}>
              {entry}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

type Match =
  | { kind: "asset"; assetId: string; assetTag: string; name: string }
  | { kind: "stock"; stockItemId: string; sku: string; name: string }
  | { kind: "location"; locationId: string; code: string; name: string };

function ScanResult({ code, matches }: { code: string; matches: Match[] | undefined }) {
  return (
    <Card aria-live="polite">
      <CardContent className="grid gap-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">Scanned</span>
          <span className="truncate font-mono text-sm font-medium">{code}</span>
        </div>
        {matches === undefined ? (
          <p className="text-sm text-muted-foreground">Looking it up…</p>
        ) : matches.length === 0 ? (
          <p className="text-sm">
            Nothing in this company matches <span className="font-mono">{code}</span>. Check the label, or search on{" "}
            <Link to="/assets" className="underline underline-offset-4">
              Assets
            </Link>
            .
          </p>
        ) : (
          <ul className="grid gap-2">
            {matches.map((match) => (
              <li key={`${match.kind}-${"assetId" in match ? match.assetId : "stockItemId" in match ? match.stockItemId : match.locationId}`}>
                <MatchLink match={match} />
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function MatchLink({ match }: { match: Match }) {
  const body = (Icon: typeof Boxes, label: string, id: string, name: string) => (
    <span className="flex min-h-14 items-center gap-3 rounded-md border px-3 py-2 transition-colors hover:bg-accent">
      <Icon className="size-5 shrink-0 text-brand" aria-hidden />
      <span className="grid min-w-0 flex-1">
        <span className="truncate font-medium">{name}</span>
        <span className="truncate font-mono text-xs text-muted-foreground">{id}</span>
      </span>
      <Badge variant="secondary">{label}</Badge>
    </span>
  );
  if (match.kind === "asset") {
    return (
      <Link to="/assets/$assetId" params={{ assetId: match.assetId }}>
        {body(Boxes, "Asset", match.assetTag, match.name)}
      </Link>
    );
  }
  if (match.kind === "stock") {
    return (
      <Link to="/inventory/$itemId" params={{ itemId: match.stockItemId }}>
        {body(Warehouse, "Stock", match.sku, match.name)}
      </Link>
    );
  }
  return (
    <Link to="/locations/$locationId" params={{ locationId: match.locationId }}>
      {body(MapPin, "Location", match.code, match.name)}
    </Link>
  );
}

/**
 * Live camera preview with a decode loop. The camera only starts on a tap
 * (or right away when permission was already granted), stops when the page
 * is hidden or left, and never records or uploads frames.
 */
export function CameraScanner({ onCode }: { onCode: (code: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const decoderRef = useRef<FrameDecoder | null>(null);
  const gateRef = useRef<ScanGateState>(INITIAL_SCAN_GATE);
  const timerRef = useRef<number | null>(null);
  const runningRef = useRef(false);
  const [state, setState] = useState<CameraState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [torch, setTorch] = useState<{ supported: boolean; on: boolean }>({ supported: false, on: false });
  const [engine, setEngine] = useState<FrameDecoder["engine"] | null>(null);
  const [cameras, setCameras] = useState<CameraOption[]>([]);
  const [cameraId, setCameraId] = useState<string | null>(null);
  // Known only in the browser, so the first render matches the server's.
  const [isMac, setIsMac] = useState(false);
  useEffect(() => setIsMac(/Macintosh/.test(navigator.userAgent) && !("ontouchend" in document)), []);

  const stop = useCallback(() => {
    runningRef.current = false;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setTorch({ supported: false, on: false });
    setState((current) => (current === "running" || current === "starting" ? "idle" : current));
  }, []);

  const loop = useCallback(() => {
    const decoder = decoderRef.current;
    const video = videoRef.current;
    if (!runningRef.current || !decoder || !video) return;
    const next = () => {
      if (runningRef.current) timerRef.current = window.setTimeout(loop, DECODE_INTERVAL_MS[decoder.engine]);
    };
    if (video.readyState < 2) {
      next();
      return;
    }
    decoder
      .decode(video)
      .then((text) => {
        if (text) {
          const gated = gateScan(gateRef.current, text, Date.now());
          gateRef.current = gated.state;
          if (gated.accept) onCode(gated.code);
        }
      })
      .catch(() => undefined)
      .finally(next);
  }, [onCode]);

  const start = useCallback(async (chosen?: string) => {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setState("unsupported");
      setError("This browser cannot open the camera here. Type the code below or use a scanner.");
      return;
    }
    setError(null);
    setState("starting");
    try {
      const size = { width: { ideal: 1280 }, height: { ideal: 720 } };
      const open = (deviceId: string | null) =>
        navigator.mediaDevices.getUserMedia({
          audio: false,
          video: deviceId ? { deviceId: { exact: deviceId }, ...size } : { facingMode: { ideal: "environment" }, ...size },
        });
      const wanted = chosen ?? savedCamera();
      const [opened, decoder] = await Promise.all([
        open(wanted).catch(() => open(null)),
        decoderRef.current ? Promise.resolve(decoderRef.current) : createFrameDecoder(),
      ]);
      let stream = opened;
      // Camera names show only once one is open. A computer with an iPhone
      // nearby (Continuity Camera) switches to it unless another was picked.
      const listed = (await navigator.mediaDevices.enumerateDevices().catch(() => []))
        .filter((device) => device.kind === "videoinput" && device.deviceId)
        .map((device, index) => ({ deviceId: device.deviceId, label: device.label || `Camera ${index + 1}` }));
      setCameras(listed);
      const current = stream.getVideoTracks()[0]?.getSettings().deviceId ?? null;
      const best = chosen ?? preferredCamera(listed, savedCamera());
      if (best && best !== current) {
        const better = await open(best).catch(() => null);
        if (better) {
          for (const track of stream.getTracks()) track.stop();
          stream = better;
        }
      }
      setCameraId(stream.getVideoTracks()[0]?.getSettings().deviceId ?? best ?? current);
      decoderRef.current = decoder;
      setEngine(decoder.engine);
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      video.srcObject = stream;
      await video.play().catch(() => undefined);
      const [track] = stream.getVideoTracks();
      const capabilities = (track?.getCapabilities?.() ?? {}) as { torch?: boolean };
      setTorch({ supported: capabilities.torch === true, on: false });
      gateRef.current = INITIAL_SCAN_GATE;
      runningRef.current = true;
      setState("running");
      loop();
    } catch (cause) {
      stop();
      setState("error");
      setError(cameraErrorMessage(cause));
    }
  }, [loop, stop]);

  // Start straight away when the camera was already allowed for this site.
  useEffect(() => {
    let cancelled = false;
    void navigator.permissions
      ?.query({ name: "camera" as PermissionName })
      .then((status) => {
        if (!cancelled && status.state === "granted") void start();
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [start]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") stop();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      stop();
    };
  }, [stop]);

  const toggleTorch = async () => {
    const [track] = streamRef.current?.getVideoTracks() ?? [];
    if (!track) return;
    const on = !torch.on;
    try {
      await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
      setTorch({ supported: true, on });
    } catch {
      setTorch({ supported: false, on: false });
    }
  };

  const running = state === "running";
  return (
    <div className="grid gap-2">
      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-xl border bg-black max-md:aspect-[3/4] max-md:max-h-[55dvh]">
        <video
          ref={videoRef}
          className={`size-full object-cover ${running ? "" : "invisible"}`}
          playsInline
          muted
          autoPlay
          aria-label="Camera preview"
        />
        {running ? (
          <div aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center">
            <div className="h-[46%] w-[72%] rounded-2xl border-2 border-white/85 shadow-[0_0_0_9999px_rgb(0_0_0/0.35)]" />
          </div>
        ) : (
          <div className="absolute inset-0 grid place-items-center p-6 text-center text-white">
            <div className="grid justify-items-center gap-3">
              <ScanLine className="size-10 opacity-80" aria-hidden />
              {error ? <p className="max-w-xs text-sm text-white/90">{error}</p> : null}
              {state !== "unsupported" ? (
                <Button type="button" size="lg" onClick={() => void start(cameraId ?? undefined)} disabled={state === "starting"}>
                  <Camera />
                  {state === "starting" ? "Starting camera…" : error ? "Try again" : "Start camera"}
                </Button>
              ) : null}
            </div>
          </div>
        )}
      </div>
      {running ? (
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" onClick={stop}>
            <CameraOff />
            Stop camera
          </Button>
          {cameras.length > 1 ? (
            <OptionSelect
              ariaLabel="Camera"
              className="w-auto max-w-56"
              value={cameraId ?? ""}
              onValueChange={(deviceId) => {
                if (!deviceId || deviceId === cameraId) return;
                saveCamera(deviceId);
                stop();
                void start(deviceId);
              }}
              options={cameras.map((camera) => ({ value: camera.deviceId, label: camera.label }))}
            />
          ) : null}
          {torch.supported ? (
            <Button type="button" variant="outline" aria-pressed={torch.on} onClick={() => void toggleTorch()}>
              <Flashlight />
              {torch.on ? "Light off" : "Light on"}
            </Button>
          ) : null}
          <span className="ml-auto text-xs text-muted-foreground">
            {engine === "zxing" ? "Reading on this device" : "Reading with the browser"}
          </span>
        </div>
      ) : null}
      {isMac && !cameras.some((camera) => isPhoneCamera(camera.label)) ? (
        <p className="text-xs text-muted-foreground">
          Use your iPhone as the camera: keep it near this Mac, locked and signed in to the same Apple Account, with Wi-Fi and Bluetooth on (Continuity Camera). Then start the camera again.
        </p>
      ) : null}
    </div>
  );
}
