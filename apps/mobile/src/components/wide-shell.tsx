import AsyncStorage from "@react-native-async-storage/async-storage";
import { api } from "@itam/convex/api";
import { type Href, usePathname, useRouter } from "expo-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, StatusBar, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BrandMark } from "./header";
import { type IconKey } from "./icons";
import { RNIcon } from "./rn-icon";
import { TripAccessory } from "./trip-accessory";
import { useLive } from "~/lib/data";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme, withAlpha } from "~/lib/theme";
import { useTrips } from "~/lib/trips";
import { AUTO_COLLAPSE_WIDTH, SIDEBAR_WIDTH, type WideSection, WideProvider, wideColumns } from "~/lib/wide";
import { hasNativeSidebar, NativeSidebar } from "./native-sidebar";
import { addKeyCommandListener } from "../../modules/nidus-native/src";

type SidebarEntry = {
  id: string;
  title: string;
  icon: IconKey;
  href: Href;
  match: (pathname: string) => boolean;
  badge?: string;
  visible: boolean;
  /** The stack route of its list, shown beside the chosen record; null for full-width sections. */
  listRoute?: string;
};

type SidebarGroup = {
  title?: string;
  items: SidebarEntry[];
};

/**
 * Wide layout for iPad, the unfolded iPhone Duo, and Android tablets (`useWideLayout`).
 * Mirrors `WideShell.swift`: persistent navigation sidebar with every section beside the
 * active stack. Layout follows window width, never device idiom.
 */
const SIDEBAR_HIDDEN_KEY = "nidus.sidebarHidden";

/** A sidebar href's path as `usePathname` reports it (no route groups, no query). */
function sectionPath(href: Href) {
  const path = typeof href === "string" ? href : typeof href === "object" && href && "pathname" in href ? String(href.pathname) : "";
  return path.split("?")[0].replace(/\/\([^/]*\)/g, "") || "/";
}

export function WideShell({ badge, children }: { badge?: string; children: ReactNode }) {
  const { access, backend, can, has } = useSession();
  const theme = useTheme();
  const trip = useTrips();
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const askStatus = useLive(
    api.askData.status,
    access?.status === "allowed" && (can("assets.read") || can("inventory.read") || can("projects.read")) ? {} : "skip",
  );
  // The sidebar shows until the person hides it, and the choice is remembered.
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const locationScoped = Boolean(access && "locationScope" in access && access.locationScope);
  useEffect(() => {
    AsyncStorage.getItem(SIDEBAR_HIDDEN_KEY)
      .then((value) => setSidebarHidden(value === "1"))
      .catch(() => undefined);
  }, []);
  const showSidebar = (shown: boolean) => {
    setSidebarHidden(!shown);
    AsyncStorage.setItem(SIDEBAR_HIDDEN_KEY, shown ? "0" : "1").catch(() => undefined);
  };

  const groups: SidebarGroup[] = [
    {
      items: [
        {
          id: "home",
          title: "Home",
          icon: "home",
          href: "/(app)/(home)" as Href,
          match: (p) => p === "/" || p === "/index" || p === "/(home)",
          visible: true,
        },
        {
          id: "my-equipment",
          title: "My equipment",
          icon: "personSquare",
          href: routes.myEquipment,
          match: (p) => p.endsWith("/my-equipment"),
          visible: true,
        },
        {
          id: "ask",
          title: "GUS",
          icon: "sparkles",
          href: routes.ask,
          match: (p) => p.endsWith("/ask"),
          visible: Boolean(askStatus.data?.enabled) || can("admin.access"),
        },
        {
          id: "search",
          listRoute: "search",
          title: "Search",
          icon: "search",
          href: "/(app)/(home)/search" as Href,
          match: (p) => p.endsWith("/search"),
          visible: true,
        },
        {
          id: "inbox",
          listRoute: "inbox",
          title: "Inbox",
          icon: "inbox",
          href: routes.inbox,
          match: (p) => p.endsWith("/inbox"),
          badge,
          visible: can("notifications.read"),
        },
      ],
    },
    {
      title: "Records",
      items: [
        {
          id: "assets",
          listRoute: "assets",
          title: "Assets",
          icon: "assets",
          href: "/(app)/(home)/assets" as Href,
          match: (p) => p.includes("/asset"),
          visible: can("assets.read"),
        },
        {
          id: "components",
          listRoute: "components",
          title: "Components",
          icon: "puzzle",
          href: routes.components,
          match: (p) => p.includes("/component"),
          visible: can("assets.read"),
        },
        {
          id: "inventory",
          listRoute: "inventory",
          title: "Inventory",
          icon: "inventory",
          href: "/(app)/(home)/inventory" as Href,
          match: (p) => p.endsWith("/inventory") || p.includes("/stock/"),
          visible: can("inventory.read"),
        },
        {
          id: "people",
          listRoute: "people",
          title: "People",
          icon: "people",
          href: "/(app)/(home)/people" as Href,
          match: (p) => p.includes("/people") || p.includes("/person/") || p.includes("/directory/"),
          visible: can("people.read"),
        },
        {
          id: "receipts",
          listRoute: "receipts",
          title: "Receipts",
          icon: "signature",
          href: routes.receipts,
          match: (p) => p.includes("/receipt"),
          visible: has("receipts") && (can("people.read") || can("acknowledgments.respond")),
        },
      ],
    },
    {
      title: "Work",
      items: [
        {
          id: "approvals",
          listRoute: "approvals",
          title: "Approvals",
          icon: "checkCircleOutline",
          href: routes.approvals,
          match: (p) => p.endsWith("/approvals"),
          visible: has("approvals"),
        },
        {
          id: "loaners",
          listRoute: "loaners",
          title: "Loaners",
          icon: "hand",
          href: routes.loaners,
          match: (p) => p.includes("/loaner"),
          visible: has("loaners") && can("assets.read"),
        },
        {
          id: "repairs",
          listRoute: "repairs",
          title: "Repairs & RMAs",
          icon: "repair",
          href: routes.repairs,
          match: (p) => p.includes("/repair") || p.includes("/rma"),
          visible: has("maintenance") && can("assets.read"),
        },
        {
          id: "shipments",
          listRoute: "shipments",
          title: "Shipments",
          icon: "truck",
          href: routes.shipments,
          match: (p) => p.includes("/shipment"),
          visible: can("assets.read"),
        },
        {
          id: "lifecycle",
          listRoute: "lifecycle",
          title: "Onboarding & offboarding",
          icon: "checklist",
          href: routes.lifecycle,
          match: (p) => p.includes("/lifecycle"),
          visible: has("lifecycle") && can("people.read"),
        },
        {
          id: "counts",
          title: "Count stock",
          icon: "number",
          href: routes.counts,
          match: (p) => p.endsWith("/counts"),
          visible: can("inventory.write") || can("assets.write"),
        },
        {
          id: "audits",
          listRoute: "audits",
          title: "Self-Audits",
          icon: "verified",
          href: routes.audits,
          match: (p) => p.endsWith("/audits") || p.includes("/audit/"),
          visible: can("assets.read"),
        },
        {
          id: "aiGovernance",
          title: "AI Governance",
          icon: "shield",
          href: routes.aiGovernance,
          match: (p) => p.endsWith("/ai-governance"),
          visible: can("assets.read") || can("discovery.read"),
        },
        {
          id: "discovery",
          listRoute: "discovery",
          title: "Discovery",
          icon: "discovery",
          href: routes.discovery(),
          match: (p) => p.includes("/discovery"),
          visible: can("discovery.read"),
        },
        {
          id: "support",
          listRoute: "support",
          title: "Support tickets",
          icon: "support",
          href: routes.support,
          match: (p) => p.endsWith("/support"),
          visible: can("support.read"),
        },
      ],
    },
    {
      title: "Projects and field",
      items: [
        {
          id: "projects",
          listRoute: "projects",
          title: "Projects",
          icon: "folder",
          href: routes.projects,
          match: (p) => p.includes("/project"),
          visible: has("projects") && can("projects.read"),
        },
        {
          id: "mileage",
          listRoute: "mileage",
          title: "Mileage",
          icon: "car",
          href: routes.mileage,
          match: (p) => p.includes("/mileage") || p.includes("/trip/"),
          visible: has("mileage"),
        },
        {
          id: "vehicles",
          listRoute: "vehicles",
          title: "Vehicles",
          icon: "car",
          href: routes.vehicles,
          match: (p) => p.includes("/vehicle"),
          visible: has("vehicles"),
        },
        {
          id: "time",
          title: "Time",
          icon: "clock",
          href: routes.time,
          match: (p) => p.endsWith("/time"),
          visible: has("timeLog"),
        },
      ],
    },
    {
      title: "Catalog",
      items: [
        {
          id: "vendors",
          listRoute: "vendors",
          title: "Vendors",
          icon: "company",
          href: routes.vendors,
          match: (p) => p.includes("/vendor"),
          visible: can("assets.read") || can("inventory.read"),
        },
        {
          id: "locations",
          listRoute: "locations",
          title: "Locations",
          icon: "location",
          href: routes.locations,
          match: (p) => p.includes("/location"),
          visible: can("assets.read") || can("inventory.read"),
        },
        {
          id: "categories",
          listRoute: "categories",
          title: "Categories",
          icon: "grid",
          href: routes.categories,
          match: (p) => p.includes("/categor"),
          visible: can("assets.read") || can("inventory.read"),
        },
        {
          id: "licenses",
          listRoute: "licenses",
          title: "Licenses",
          icon: "key",
          href: routes.licenses,
          match: (p) => p.includes("/license") || p.endsWith("/saas") || p.endsWith("/saas-savings"),
          visible: has("licenses") && can("assets.read"),
        },
        {
          id: "invoices",
          listRoute: "invoices",
          title: "Invoices",
          icon: "document",
          href: routes.invoices,
          match: (p) => p.includes("/invoice"),
          visible: has("invoices") && (can("assets.read") || can("inventory.read")),
        },
        {
          id: "contracts",
          listRoute: "contracts",
          title: "Contracts",
          icon: "document",
          href: routes.contracts,
          match: (p) => p.includes("/contract"),
          visible: has("contracts") && can("assets.read"),
        },
        {
          id: "inventoryActivity",
          listRoute: "inventory-activity",
          title: "Counts and discrepancies",
          icon: "checklist",
          href: routes.inventoryActivity,
          match: (p) => p.endsWith("/inventory-activity"),
          visible: can("assets.read") || can("inventory.read"),
        },
      ],
    },
    {
      title: "Data",
      items: [
        {
          id: "reports",
          title: "Reports",
          icon: "chart",
          href: routes.reports,
          match: (p) => p.endsWith("/reports"),
          visible: can("reports.read") && !locationScoped,
        },
        {
          id: "exports",
          title: "Exports",
          icon: "download",
          href: routes.exports,
          match: (p) => p.endsWith("/exports"),
          visible: has("exports") && !locationScoped && (can("assets.read") || can("inventory.read") || can("support.read")),
        },
        {
          id: "imports",
          title: "Import CSV",
          icon: "upload",
          href: routes.imports,
          match: (p) => p.endsWith("/imports"),
          visible: has("imports") && (can("assets.write") || can("inventory.write")),
        },
      ],
    },
    {
      items: [
        {
          id: "admin",
          listRoute: "admin/index",
          title: "Admin",
          icon: "settings",
          href: routes.admin,
          match: (p) => p.includes("/admin"),
          visible: can("admin.access"),
        },
      ],
    },
  ];

  const entries = groups.flatMap((group) => group.items);
  // The chosen section, not the current path: opening a person from an asset keeps the asset list.
  const [sectionId, setSectionId] = useState(() => entries.find((item) => item.visible && item.match(pathname))?.id ?? "home");
  // Landing on a section's own page (a Home tile, a link) chooses that section, like the Swift
  // app's `router.go`. Opening a record from a list keeps the list's section.
  useEffect(() => {
    const landed = entries.find((item) => item.visible && sectionPath(item.href) === pathname);
    if (landed && landed.id !== sectionId) setSectionId(landed.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
  const chosen = entries.find((item) => item.id === sectionId) ?? entries[0];
  const section: WideSection = { id: chosen.id, title: chosen.title, href: chosen.href, listRoute: chosen.listRoute ?? null };
  // Like NavigationSplitView: a list section too narrow for sidebar, list and record together
  // hides the sidebar; its button then slides the sidebar over the list.
  const autoCollapsed = Boolean(section.listRoute) && width < AUTO_COLLAPSE_WIDTH;
  const pinned = !sidebarHidden && !autoCollapsed;
  const [overlayOpen, setOverlayOpen] = useState(false);
  const columns = wideColumns(width, pinned);
  const wide = useMemo(
    () => ({
      columns,
      section,
      sidebarPinned: pinned,
      openSidebar: () => (autoCollapsed ? setOverlayOpen(true) : showSidebar(true)),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [columns, pinned, autoCollapsed, section.id],
  );
  const hideSidebar = () => (overlayOpen ? setOverlayOpen(false) : showSidebar(false));

  function choose(item: SidebarEntry) {
    setSectionId(item.id);
    setOverlayOpen(false);
    // Avoid remounting when already at the root of the chosen section.
    if (item.id === sectionId && sectionPath(item.href) === pathname && !router.canDismiss()) return;
    // Clear any pushed screens before switching sections so the new root has no stale back stack.
    if (router.canDismiss()) router.dismissAll();
    router.replace(item.href);
  }

  // ⌘1–⌘5, ⌘F and ⇧⌘S from a hardware keyboard.
  const keyHandlerRef = useRef<(command: string) => void>(() => undefined);
  keyHandlerRef.current = (command) => {
    if (command === "scan") {
      router.push(routes.scan);
      return;
    }
    const item = entries.find((entry) => entry.id === command);
    if (item?.visible) choose(item);
  };
  useEffect(() => {
    const subscription = addKeyCommandListener((command) => keyHandlerRef.current(command));
    return () => subscription?.remove();
  }, []);

  const visibleGroups = groups
    .map((group) => ({ title: group.title, items: group.items.filter((item) => item.visible) }))
    .filter((group) => group.items.length > 0);
  const nativeSidebar = hasNativeSidebar ? (
    <View style={[styles.sidebar, { backgroundColor: theme.dark ? "#2c2e31" : "#ebebf0", borderRightColor: theme.separator }]}>
      <NativeSidebar
        groups={visibleGroups.map((group) => ({
          title: group.title,
          items: group.items.map((item) => ({ id: item.id, title: item.title, badge: item.badge })),
        }))}
        selectedId={sectionId}
        onSelect={(id) => {
          const item = entries.find((entry) => entry.id === id);
          if (item) choose(item);
        }}
        onAccount={() => {
          setOverlayOpen(false);
          router.push(routes.account);
        }}
        onScan={() => {
          setOverlayOpen(false);
          router.push(routes.scan);
        }}
        onHide={hideSidebar}
        brandMark={<BrandMark size={28} />}
        footer={backend.id !== "production" ? "Development backend" : undefined}
      />
      {trip.active ? (
        <View style={[styles.tripDock, { borderTopColor: theme.separator }]}>
          <TripAccessory />
        </View>
      ) : null}
    </View>
  ) : null;

  const topInset = Math.max(insets.top, Platform.OS === "android" ? (StatusBar.currentHeight ?? 24) : 0);
  const activeBg = withAlpha(theme.tint, theme.dark ? 0.26 : 0.16);
  const activeText = theme.dark ? theme.text : theme.tint;
  const activeIcon = theme.dark ? theme.highlight : theme.tint;

  const sidebar = nativeSidebar ?? (
      <View
        style={[
          styles.sidebar,
          {
            backgroundColor: theme.card,
            borderRightColor: theme.separator,
            paddingTop: Platform.OS === "android" ? topInset + 12 : Math.max(topInset, 12),
            paddingBottom: Math.max(insets.bottom, 12),
            paddingLeft: Math.max(insets.left, 0),
          },
        ]}
      >
        <View style={styles.sidebarHeader}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Account"
            style={styles.brandButton}
            onPress={() => router.push(routes.account)}
          >
            <BrandMark size={28} />
            <Text style={[styles.brandName, { color: theme.text }]} numberOfLines={1}>
              {access?.company?.brandName ?? "Nidus"}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Scan"
            hitSlop={10}
            onPress={() => router.push(routes.scan)}
          >
            <RNIcon name="scan" color={theme.tint} size={22} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Hide sidebar"
            hitSlop={10}
            onPress={hideSidebar}
          >
            <RNIcon name="sidebar" color={theme.tint} size={22} />
          </Pressable>
        </View>

        <ScrollView style={styles.sidebarScroll} contentContainerStyle={styles.sidebarContent}>
          {groups.map((group, idx) => {
            const visible = group.items.filter((item) => item.visible);
            if (visible.length === 0) return null;
            return (
              <View key={group.title ?? `group-${idx}`} style={styles.group}>
                {group.title ? (
                  <Text style={[styles.groupTitle, { color: theme.secondaryText }]}>{group.title}</Text>
                ) : null}
                {visible.map((item) => {
                  const active = item.id === sectionId;
                  return (
                    <Pressable
                      key={item.id}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => choose(item)}
                      style={[
                        styles.row,
                        active ? { backgroundColor: activeBg } : undefined,
                      ]}
                    >
                      <RNIcon name={item.icon} color={active ? activeIcon : theme.secondaryText} size={18} />
                      <Text
                        style={[
                          styles.rowLabel,
                          { color: active ? activeText : theme.text, fontWeight: active ? "600" : "400" },
                        ]}
                        numberOfLines={1}
                      >
                        {item.title}
                      </Text>
                      {item.badge ? (
                        <View style={[styles.badge, { backgroundColor: theme.tint }]}>
                          <Text style={[styles.badgeText, { color: theme.onTint }]}>{item.badge}</Text>
                        </View>
                      ) : null}
                    </Pressable>
                  );
                })}
              </View>
            );
          })}

          {backend.id !== "production" ? (
            <View style={styles.devFooter}>
              <Text style={{ color: theme.warning, fontSize: 12, fontWeight: "700" }}>
                {`DEV · ${backend.deployment}`}
              </Text>
            </View>
          ) : null}
        </ScrollView>

        {trip.active ? (
          <View style={[styles.tripDock, { borderTopColor: theme.separator }]}>
            <TripAccessory />
          </View>
        ) : null}
      </View>
  );

  return (
    <WideProvider value={wide}>
      <View style={[styles.root, { backgroundColor: theme.groupedBackground }]}>
        {pinned ? sidebar : null}
        <View style={styles.main}>{children}</View>
        {!pinned && overlayOpen ? (
          <View style={StyleSheet.absoluteFill}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Hide sidebar"
              style={[StyleSheet.absoluteFill, styles.scrim]}
              onPress={() => setOverlayOpen(false)}
            />
            <View style={styles.overlay}>{sidebar}</View>
          </View>
        ) : null}
      </View>
    </WideProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: "row" },
  sidebar: { width: SIDEBAR_WIDTH, borderRightWidth: StyleSheet.hairlineWidth },
  sidebarHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 44,
    paddingHorizontal: 14,
    paddingBottom: 10,
    gap: 8,
  },
  brandButton: { flexDirection: "row", alignItems: "center", gap: 10, flex: 1 },
  brandName: { fontSize: 17, fontWeight: "700", flex: 1 },
  sidebarScroll: { flex: 1 },
  sidebarContent: { paddingHorizontal: 10, paddingBottom: 16, gap: 12 },
  group: { gap: 2 },
  groupTitle: {
    fontSize: 12,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 0.4,
    paddingHorizontal: 10,
    paddingTop: 6,
    paddingBottom: 4,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 10,
  },
  rowLabel: { fontSize: 15, flex: 1 },
  badge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999 },
  badgeText: { fontSize: 11, fontWeight: "700" },
  devFooter: { paddingHorizontal: 10, paddingTop: 8 },
  tripDock: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 6 },
  main: { flex: 1 },
  scrim: { backgroundColor: "rgba(0,0,0,0.3)" },
  overlay: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    flexDirection: "row",
    shadowColor: "#000",
    shadowOpacity: 0.3,
    shadowRadius: 24,
    shadowOffset: { width: 4, height: 0 },
    elevation: 16,
  },
});
