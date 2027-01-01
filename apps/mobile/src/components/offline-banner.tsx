import { Host } from "@expo/ui";
import NetInfo from "@react-native-community/netinfo";
import { useConvexConnectionState } from "convex/react";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Glyph } from "./ui";
import { useAppForeground } from "~/lib/data";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

const RECONNECT_GRACE_MS = 1500;

/**
 * Shown above the app when the device loses connectivity or the Convex WebSocket
 * stays disconnected past a brief grace window, so technicians know cached data
 * is displayed and local trip/count drafts remain safe on-device.
 */
export function OfflineBanner() {
  const session = useSession();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const foreground = useAppForeground();
  const connection = useConvexConnectionState();
  const [netOffline, setNetOffline] = useState(false);
  const [wsDisconnected, setWsDisconnected] = useState(false);

  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      setNetOffline(state.isConnected === false);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const shouldWarn = foreground && connection.hasEverConnected && !connection.isWebSocketConnected;
    if (!shouldWarn) {
      setWsDisconnected(false);
      return;
    }
    const timer = setTimeout(() => setWsDisconnected(true), RECONNECT_GRACE_MS);
    return () => clearTimeout(timer);
  }, [foreground, connection.hasEverConnected, connection.isWebSocketConnected]);

  if (!netOffline && !wsDisconnected) return null;

  const title = netOffline ? "Offline" : "Reconnecting…";
  const subtitle = netOffline
    ? "Showing cached data. Trip & count drafts save on this device."
    : "Showing cached data until the connection returns.";

  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[
        styles.bar,
        {
          paddingTop: session.isDemo ? 6 : insets.top + 6,
          paddingLeft: Math.max(insets.left, 16),
          paddingRight: Math.max(insets.right, 16),
          backgroundColor: theme.dark ? "#2c2416" : "#fffbeb",
          borderBottomColor: theme.separator,
        },
      ]}
    >
      <Host matchContents>
        <Glyph name="warning" color={theme.warning} size={18} />
      </Host>
      <View style={styles.text}>
        <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>
          {title}
        </Text>
        <Text style={[styles.subtitle, { color: theme.secondaryText }]} numberOfLines={2}>
          {subtitle}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  text: { flex: 1 },
  title: { fontSize: 14, fontWeight: "600" },
  subtitle: { fontSize: 12 },
});
