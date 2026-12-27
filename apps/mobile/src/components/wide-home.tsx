import type { ReactNode } from "react";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type IconKey } from "./icons";
import { RNIcon } from "./rn-icon";
import { useTheme } from "~/lib/theme";
import { SIDEBAR_WIDTH, useWide } from "~/lib/wide";

/**
 * The wide layout's Home: a dashboard that uses the whole width, like the Swift app's
 * `HomeView.dashboardGrid`. KPI tiles in one row of four, then cards that flow into as many
 * columns as fit (340 pt minimum). The modules are in the sidebar, so they are not repeated.
 */
export function WideDashboard({ kpis, children }: { kpis?: ReactNode; children: ReactNode }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const wide = useWide();
  const { width: windowWidth } = useWindowDimensions();
  const estimatedWidth = Math.max(
    0,
    windowWidth - (wide?.sidebarPinned ? SIDEBAR_WIDTH : 0) - 48 - insets.left - insets.right,
  );
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const width = measuredWidth ?? estimatedWidth;
  const gap = 16;
  const cards = (Array.isArray(children) ? children.flat() : [children]).filter(Boolean);
  const columns = Math.max(1, Math.min(cards.length || 1, Math.floor((width + gap) / (340 + gap))));
  const perColumn: ReactNode[][] = Array.from({ length: columns }, () => []);
  cards.forEach((card, index) => perColumn[index % columns].push(card));
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[styles.content, { paddingLeft: 24 + insets.left, paddingRight: 24 + insets.right }]}
    >
      {kpis ? <View style={styles.kpis}>{kpis}</View> : null}
      <View style={[styles.grid, { gap }]} onLayout={(event) => setMeasuredWidth(event.nativeEvent.layout.width)}>
        {width > 0
          ? perColumn.map((column, index) => (
              <View key={index} style={[styles.column, { gap }]}>
                {column}
              </View>
            ))
          : null}
      </View>
    </ScrollView>
  );
}

export function KpiTile({
  title,
  value,
  icon,
  tint,
  onPress,
}: {
  title: string;
  value: string;
  icon: IconKey;
  tint: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${value}`}
      accessibilityHint="Shows these assets"
      onPress={onPress}
      style={({ pressed }) => [styles.tile, { backgroundColor: theme.card, opacity: pressed ? 0.7 : 1 }]}
    >
      <View style={styles.tileTop}>
        <RNIcon name={icon} color={tint} size={22} />
        <RNIcon name="chevronRight" color={theme.tertiaryText} size={14} />
      </View>
      <Text style={[styles.tileValue, { color: theme.text }]}>{value}</Text>
      <Text style={[styles.tileTitle, { color: theme.secondaryText }]} numberOfLines={1}>
        {title}
      </Text>
    </Pressable>
  );
}

/** A titled card on the wide Home dashboard. */
export function DashboardCard({
  title,
  icon,
  count,
  tint,
  children,
}: {
  title: string;
  icon: IconKey;
  count?: number;
  tint?: string;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: theme.card }]}>
      <View style={styles.cardHeader}>
        <RNIcon name={icon} color={tint ?? theme.text} size={18} />
        <Text style={[styles.cardTitle, { color: tint ?? theme.text }]} numberOfLines={1} accessibilityRole="header">
          {title}
        </Text>
        {count != null ? <Text style={[styles.cardCount, { color: theme.secondaryText }]}>{count.toLocaleString()}</Text> : null}
      </View>
      {children}
    </View>
  );
}

/** One tappable row in a dashboard card. */
export function DashboardRow({
  title,
  subtitle,
  monospacedSubtitle,
  value,
  icon,
  onPress,
}: {
  title: string;
  subtitle?: string | null;
  monospacedSubtitle?: boolean;
  value?: string;
  icon?: IconKey;
  onPress?: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [styles.row, { opacity: pressed ? 0.6 : onPress ? 1 : 0.5 }]}
    >
      {icon ? (
        <View style={styles.rowIcon}>
          <RNIcon name={icon} color={theme.tint} size={18} />
        </View>
      ) : null}
      <View style={styles.rowText}>
        <Text style={[styles.rowTitle, { color: theme.text }]} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text
            style={[styles.rowSubtitle, { color: theme.secondaryText }, monospacedSubtitle ? styles.mono : null]}
            numberOfLines={1}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>
      {value ? <Text style={[styles.rowValue, { color: theme.secondaryText }]}>{value}</Text> : null}
      <RNIcon name="chevronRight" color={theme.tertiaryText} size={14} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 24, paddingTop: 8, paddingBottom: 32, gap: 20 },
  kpis: { flexDirection: "row", flexWrap: "wrap", gap: 16 },
  grid: { flexDirection: "row", alignItems: "flex-start" },
  column: { flex: 1 },
  tile: { flexGrow: 1, flexBasis: 150, borderRadius: 16, padding: 12, gap: 6 },
  tileTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", height: 22 },
  tileValue: { fontSize: 22, fontWeight: "700", fontVariant: ["tabular-nums"] },
  tileTitle: { fontSize: 12 },
  card: { borderRadius: 20, padding: 16, gap: 4 },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: 8, paddingBottom: 6 },
  cardTitle: { flex: 1, fontSize: 17, fontWeight: "600" },
  cardCount: { fontSize: 15 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8 },
  rowIcon: { width: 24, alignItems: "center" },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { fontSize: 17 },
  rowSubtitle: { fontSize: 12 },
  mono: { fontFamily: "Menlo" },
  rowValue: { fontSize: 17, fontVariant: ["tabular-nums"] },
});
