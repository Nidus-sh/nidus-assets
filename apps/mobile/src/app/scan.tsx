import { api } from "@itam/convex/api";
import { INITIAL_SCAN_GATE, SCAN_BARCODE_TYPES, type ScanGateState, gateScan, normalizeScanCode } from "@itam/shared";
import { Host } from "@expo/ui";
import { useConvex } from "convex/react";
import { type BarcodeScanningResult, CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Glyph } from "~/components/ui";
import { errorMessage } from "~/lib/data";
import { routes } from "~/lib/routes";
import { deliverMultiCode, deliverPickedCode, endMultiScan, isPicking } from "~/lib/scan-bus";

type Hit =
  | { kind: "asset"; assetId: string; assetTag: string; name: string }
  | { kind: "stock"; stockItemId: string; sku: string; name: string }
  | { kind: "location"; locationId: string; code: string; name: string };

const hrefFor = (hit: Hit) =>
  hit.kind === "asset" ? routes.asset(hit.assetId) : hit.kind === "stock" ? routes.stock(hit.stockItemId) : routes.location(hit.locationId);

/**
 * Scan any Nidus label (asset tag, serial, `SKU:`, `LOC:`) and open it; one match
 * opens straight away, several are listed. With `?mode=pick` it hands the code
 * back to the form that opened it instead.
 */
export default function ScanScreen() {
  const params = useLocalSearchParams<{ mode?: string; title?: string }>();
  const picking = params.mode === "pick";
  const multi = params.mode === "multi";
  const router = useRouter();
  const convex = useConvex();
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [matches, setMatches] = useState<Hit[]>([]);
  const gate = useRef<ScanGateState>(INITIAL_SCAN_GATE);
  const delivered = useRef(false);

  useEffect(() => {
    if (permission && !permission.granted && permission.canAskAgain) void requestPermission();
  }, [permission, requestPermission]);

  // Closing a pick without a code tells the form nothing was scanned.
  useEffect(
    () => () => {
      if (picking && !delivered.current && isPicking()) deliverPickedCode(null);
      if (multi) endMultiScan();
    },
    [picking, multi],
  );

  async function handle(raw: string) {
    const scanned = normalizeScanCode(raw);
    if (!scanned) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    if (multi) {
      setMessage(deliverMultiCode(scanned) ?? `Scanned ${scanned}`);
      setTyped("");
      return;
    }
    if (picking) {
      delivered.current = true;
      deliverPickedCode(scanned);
      router.back();
      return;
    }
    if (looking) return;
    setCode(scanned);
    setLooking(true);
    setMessage(null);
    setMatches([]);
    try {
      const result = await convex.query(api.scan.identify, { code: scanned });
      const hits = result.matches as Hit[];
      if (hits.length === 1) {
        router.back();
        router.push(hrefFor(hits[0]));
      } else if (hits.length === 0) {
        setMessage(`Nothing in Nidus matches ${scanned}.`);
      } else {
        setMatches(hits);
      }
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setLooking(false);
    }
  }

  function onBarcode(result: BarcodeScanningResult) {
    if (looking || matches.length > 0) return;
    const now = Date.now();
    const next = gateScan(gate.current, result.data, now);
    gate.current = next.state;
    if (next.accept) void handle(result.data);
  }

  const title = params.title ?? "Scan";
  const denied = permission && !permission.granted;

  return (
    <View style={styles.root}>
      {permission?.granted ? (
        <CameraView
          style={StyleSheet.absoluteFill}
          facing="back"
          // The light only goes on once the camera is running; a busy camera reports an error instead of throwing.
          enableTorch={torch && cameraReady}
          onCameraReady={() => setCameraReady(true)}
          onMountError={(event) => {
            setCameraReady(false);
            setTorch(false);
            setMessage(event.message ? `The camera could not start: ${event.message}` : "The camera could not start. Close other apps using it and try again.");
          }}
          barcodeScannerSettings={{ barcodeTypes: [...SCAN_BARCODE_TYPES] }}
          onBarcodeScanned={onBarcode}
        />
      ) : null}

      <View style={[styles.top, { paddingTop: insets.top + 8 }]}>
        <RoundButton label={multi ? "Done" : "Close"} icon={multi ? "check" : "close"} onPress={() => router.back()} />
        <View style={{ flex: 1, alignItems: "center" }}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.hint}>{picking || multi ? "Point at the label" : "Asset tags, serials, SKU and location labels"}</Text>
        </View>
        <RoundButton label={torch ? "Light off" : "Light on"} icon="bolt" active={torch} onPress={() => setTorch((on) => !on)} />
      </View>

      {!denied ? <View pointerEvents="none" style={styles.frame} /> : null}

      {denied ? (
        <View style={styles.center}>
          <Text style={styles.title}>Camera access is off</Text>
          <Text style={[styles.hint, { textAlign: "center", marginTop: 8 }]}>Turn on Camera for Nidus in Settings, or type the code instead.</Text>
          <Pressable style={styles.pill} onPress={() => void Linking.openSettings()}>
            <Text style={styles.pillText}>Open Settings</Text>
          </Pressable>
        </View>
      ) : null}

      <KeyboardAvoidingView behavior="padding" style={[styles.bottom, { bottom: Math.max(insets.bottom, 16) + 24 }]} pointerEvents="box-none">
        {looking ? (
          <View style={styles.panel}>
            <ActivityIndicator color="#fff" />
            <Text style={styles.panelText}>{`Looking up ${code ?? ""}…`}</Text>
          </View>
        ) : message ? (
          <View style={styles.panel}>
            <Text style={styles.panelText}>{message}</Text>
          </View>
        ) : matches.length > 0 ? (
          <View style={{ gap: 8 }}>
            <Text style={styles.hint}>{`${matches.length} matches for ${code ?? ""}`}</Text>
            {matches.map((hit) => (
              <Pressable
                key={hit.kind === "asset" ? hit.assetId : hit.kind === "stock" ? hit.stockItemId : hit.locationId}
                style={styles.panel}
                onPress={() => {
                  router.back();
                  router.push(hrefFor(hit));
                }}
              >
                <Host matchContents>
                  <Glyph name={hit.kind === "asset" ? "assets" : hit.kind === "stock" ? "inventory" : "location"} color="#fff" />
                </Host>
                <View style={{ flex: 1 }}>
                  <Text style={styles.panelText}>{hit.name}</Text>
                  <Text style={styles.hint}>{hit.kind === "asset" ? hit.assetTag : hit.kind === "stock" ? hit.sku : hit.code}</Text>
                </View>
              </Pressable>
            ))}
            <Pressable
              style={[styles.pill, { alignSelf: "center" }]}
              onPress={() => {
                setMatches([]);
                setCode(null);
              }}
              accessibilityRole="button"
            >
              <Text style={styles.pillText}>Scan again</Text>
            </Pressable>
          </View>
        ) : null}

        {typing ? (
          <View style={styles.panel}>
            <TextInput
              style={styles.input}
              placeholder="Type a tag, serial, SKU or LOC:"
              placeholderTextColor="rgba(255,255,255,0.5)"
              autoCapitalize="characters"
              autoCorrect={false}
              autoFocus
              returnKeyType="search"
              value={typed}
              onChangeText={setTyped}
              onSubmitEditing={() => {
                if (typed.trim()) void handle(typed);
              }}
            />
          </View>
        ) : (
          <Pressable style={[styles.pill, { alignSelf: "center" }]} onPress={() => setTyping(true)} accessibilityRole="button">
            <Text style={styles.pillText}>Type a code</Text>
          </Pressable>
        )}
      </KeyboardAvoidingView>
    </View>
  );
}

function RoundButton({ label, icon, onPress, active }: { label: string; icon: "close" | "bolt" | "check"; onPress: () => void; active?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={8}
      style={[styles.round, active ? { backgroundColor: "#facc15" } : null]}
    >
      <Host matchContents>
        <Glyph name={icon} color={active ? "#18181b" : "#fff"} size={20} />
      </Host>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000" },
  top: { position: "absolute", left: 0, right: 0, top: 0, flexDirection: "row", alignItems: "center", paddingHorizontal: 16, gap: 12 },
  title: { color: "#fff", fontSize: 17, fontWeight: "600" },
  hint: { color: "rgba(255,255,255,0.7)", fontSize: 13 },
  frame: {
    position: "absolute",
    alignSelf: "center",
    top: "30%",
    width: 260,
    height: 200,
    borderRadius: 24,
    borderWidth: 3,
    borderColor: "rgba(255,255,255,0.9)",
  },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  bottom: { position: "absolute", left: 16, right: 16, bottom: 0, gap: 10 },
  panel: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 18,
    backgroundColor: "rgba(28,28,30,0.85)",
  },
  panelText: { color: "#fff", fontSize: 15, fontWeight: "500", flexShrink: 1 },
  input: { flex: 1, color: "#fff", fontSize: 17, paddingVertical: 4 },
  pill: { marginTop: 12, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 999, backgroundColor: "rgba(28,28,30,0.85)" },
  pillText: { color: "#fff", fontSize: 15, fontWeight: "600" },
  round: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(28,28,30,0.7)" },
});
