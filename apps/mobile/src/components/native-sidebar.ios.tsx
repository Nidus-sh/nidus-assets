import { HStack, Host, Image, RNHostView } from "@expo/ui/swift-ui";
import { frame, glassEffect, padding } from "@expo/ui/swift-ui/modifiers";
import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "~/lib/theme";

export type NativeSidebarItem = { id: string; title: string; badge?: string };
export type NativeSidebarGroup = { title?: string; items: NativeSidebarItem[] };

/** SF Symbols for each section, the same as the Swift app's `SidebarItem.systemImage`. */
const SYMBOLS: Record<string, string> = {
  home: "house",
  "my-equipment": "person.crop.square",
  ask: "sparkles",
  search: "magnifyingglass",
  inbox: "tray",
  assets: "laptopcomputer",
  components: "cpu",
  inventory: "shippingbox",
  people: "person.2",
  receipts: "signature",
  approvals: "checkmark.circle",
  loaners: "hand.raised",
  repairs: "wrench.and.screwdriver",
  shipments: "truck.box",
  lifecycle: "person.badge.clock",
  counts: "number.square",
  audits: "checkmark.shield",
  aiGovernance: "lock.shield",
  discovery: "antenna.radiowaves.left.and.right",
  support: "lifepreserver",
  projects: "folder",
  mileage: "car",
  vehicles: "car.2",
  time: "clock",
  vendors: "building.2",
  locations: "mappin.and.ellipse",
  categories: "square.grid.2x2",
  licenses: "key",
  invoices: "doc.text",
  contracts: "doc.text.magnifyingglass",
  inventoryActivity: "checklist",
  reports: "chart.bar.doc.horizontal",
  exports: "square.and.arrow.down.on.square",
  imports: "square.and.arrow.up.on.square",
  admin: "gearshape.2",
};

/**
 * A round Liquid Glass toolbar button, like the Swift sidebar's toolbar items. The glass is a
 * SwiftUI view that ignores touches; React Native handles the press, which is reliable inside
 * React Native layouts.
 */
export function GlassButton({ label, onPress, children }: { label: string; onPress: () => void; children: ReactNode }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      onPress={onPress}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <View pointerEvents="none">
        <Host matchContents colorScheme={theme.dark ? "dark" : "light"}>
          <HStack modifiers={[frame({ width: 48, height: 48 }), glassEffect({ shape: "circle" })]}>{children as never}</HStack>
        </Host>
      </View>
    </Pressable>
  );
}

/**
 * The wide layout's sidebar on iOS, drawn to match the Swift app's `WideShell` sidebar:
 * Liquid Glass account, Scan and sidebar buttons, then the sections with brand-tinted SF
 * Symbols and a rounded highlight on the chosen one. (A SwiftUI sidebar list outside a real
 * split view draws as grouped cards, so the rows are drawn here.)
 */
export function NativeSidebar({
  groups,
  selectedId,
  onSelect,
  onAccount,
  onScan,
  onHide,
  brandMark,
  footer,
}: {
  groups: NativeSidebarGroup[];
  selectedId: string;
  onSelect: (id: string) => void;
  onAccount: () => void;
  onScan: () => void;
  onHide: () => void;
  brandMark: ReactNode;
  footer?: string;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={styles.root}>
      <View style={[styles.toolbar, { paddingTop: insets.top + 6 }]}>
        <GlassButton label="Account" onPress={onAccount}>
          <RNHostView matchContents>
            <View>{brandMark}</View>
          </RNHostView>
        </GlassButton>
        <View style={styles.spacer} />
        <GlassButton label="Scan" onPress={onScan}>
          <Image systemName="barcode.viewfinder" size={20} color={theme.tint} />
        </GlassButton>
        <GlassButton label="Hide sidebar" onPress={onHide}>
          <Image systemName="sidebar.left" size={20} color={theme.tint} />
        </GlassButton>
      </View>
      <ScrollView style={styles.list} contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 16 }]}>
        {groups.map((group, index) => (
          <View key={group.title ?? `group-${index}`} style={styles.group}>
            {group.title ? (
              <Text style={[styles.groupTitle, { color: theme.secondaryText }]} accessibilityRole="header">
                {group.title}
              </Text>
            ) : null}
            {group.items.map((item) => {
              const selected = item.id === selectedId;
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={item.badge ? `${item.title}, ${item.badge}` : item.title}
                  onPress={() => onSelect(item.id)}
                  style={({ pressed }) => [
                    styles.row,
                    selected || pressed ? { backgroundColor: theme.dark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.07)" } : null,
                  ]}
                >
                  <View style={styles.icon}>
                    <Host matchContents>
                      <Image systemName={(SYMBOLS[item.id] ?? "circle") as never} size={22} color={theme.tint} />
                    </Host>
                  </View>
                  <Text style={[styles.rowLabel, { color: theme.text }]} numberOfLines={1}>
                    {item.title}
                  </Text>
                  {item.badge ? <Text style={[styles.count, { color: theme.secondaryText }]}>{item.badge}</Text> : null}
                </Pressable>
              );
            })}
          </View>
        ))}
        {footer ? (
          <View style={[styles.row, { opacity: 0.9 }]}>
            <Host matchContents>
              <Image systemName="hammer" size={16} color={theme.warning} />
            </Host>
            <Text style={{ color: theme.warning, fontSize: 13, fontWeight: "700" }}>{footer}</Text>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

/** React Native toolbar buttons grouped in one Liquid Glass capsule, like a SwiftUI toolbar group. */
export function GlassGroup({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return (
    <Host matchContents colorScheme={theme.dark ? "dark" : "light"}>
      <HStack modifiers={[padding({ horizontal: 16, vertical: 12 }), glassEffect({ shape: "capsule" })]}>
        <RNHostView matchContents>
          <View>{children}</View>
        </RNHostView>
      </HStack>
    </Host>
  );
}

export const hasNativeSidebar = true;

const styles = StyleSheet.create({
  root: { flex: 1 },
  toolbar: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingBottom: 4 },
  spacer: { flex: 1 },
  list: { flex: 1 },
  content: { paddingHorizontal: 12, paddingTop: 8, gap: 18 },
  group: { gap: 2 },
  groupTitle: { fontSize: 20, fontWeight: "600", paddingHorizontal: 14, paddingBottom: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 50, paddingHorizontal: 14, borderRadius: 25 },
  icon: { width: 30, alignItems: "center" },
  rowLabel: { flex: 1, fontSize: 17 },
  count: { fontSize: 17 },
});
