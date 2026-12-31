import { type Href, Stack, usePathname, useRouter } from "expo-router";
import { createContext, type ComponentProps, type ReactNode, useContext, useMemo } from "react";
import { Platform, Pressable, StatusBar, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { RNIcon } from "~/components/rn-icon";
import { GlassButton, GlassGroup } from "~/components/native-sidebar";
import { Image } from "@expo/ui/swift-ui";
import { useTheme } from "./theme";

/**
 * The wide layout's columns, like the Swift app's `NavigationSplitView`. The sidebar shows
 * until the person hides it (and the choice is remembered):
 * - `three`: sidebar, list, and the chosen record.
 * - `two`: list and record, sidebar hidden.
 * - `one`: too narrow beside the sidebar for a list and a record: one column.
 * List sections use the list column; Home, Count stock, Time, Reports, Exports and
 * Import always use the full width beside the sidebar.
 */
export type WideColumns = "three" | "two" | "one";

export const SIDEBAR_WIDTH = 264;
/** The list (360) and a readable record need this much room. */
export const SPLIT_CONTENT_WIDTH = 700;
/** Narrower than this, a list section hides the sidebar so the list and record fit (sidebar + list + 420). */
export const AUTO_COLLAPSE_WIDTH = 1044;

/** Columns for a window this wide, with or without the sidebar showing. */
export function wideColumns(width: number, sidebarShown: boolean): WideColumns {
  const content = width - (sidebarShown ? SIDEBAR_WIDTH : 0);
  if (content < SPLIT_CONTENT_WIDTH) return "one";
  return sidebarShown ? "three" : "two";
}

/** A sidebar section. `listRoute` is the stack route its list lives at; null for full-width sections. */
export type WideSection = { id: string; title: string; href: Href; listRoute: string | null };

type WideValue = {
  columns: WideColumns;
  section: WideSection | null;
  /** The sidebar is showing; when the person hides it, a button brings it back. */
  sidebarPinned: boolean;
  openSidebar: () => void;
};

const WideContext = createContext<WideValue | null>(null);
export const WideProvider = WideContext.Provider;

/** The wide layout's state, or null in the compact (tabs) layout. */
export function useWide() {
  return useContext(WideContext);
}

/** Whether the current wide section shows its list beside the record. */
export function useSplitList() {
  const wide = useWide();
  if (!wide || wide.columns === "one" || !wide.section?.listRoute) return null;
  return wide.section;
}

const ListColumnContext = createContext<WideSection | null>(null);
export const ListColumnProvider = ListColumnContext.Provider;

/** The section whose list this screen is drawn as, when it is in the wide layout's list column. */
export function useListColumn() {
  return useContext(ListColumnContext);
}

/** Records that open beside a list. Anything else (sheets, forms) opens as usual. */
const RECORD_PATH = /^\/(asset|stock|location|person|directory|discovery-device|category|invoice|contract|license|lifecycle|vehicle|receipt|project|trip|admin)\//;

/** An href's path without route groups: `/(app)/(assets)/assets` → `/assets`. */
function pathOf(href: Href) {
  const path = typeof href === "string" ? href : typeof href === "object" && href && "pathname" in href ? String(href.pathname) : "";
  return path.split("?")[0].replace(/\/\([^/]*\)/g, "") || "/";
}

/**
 * `useRouter` for list screens. In the list column, opening a record shows it beside the
 * list in place of the one shown before (like `RouteLink` in the Swift app), instead of
 * stacking records on top of each other.
 */
export function useListRouter() {
  const router = useRouter();
  const column = useListColumn();
  const pathname = usePathname();
  return useMemo(() => {
    if (!column) return router;
    const push: typeof router.push = (href, options) => {
      const listPath = pathOf(column.href);
      if (RECORD_PATH.test(pathOf(href)) && pathname !== listPath && router.canDismiss()) {
        router.dismissTo(column.href);
      }
      router.push(href, options);
    };
    return { ...router, push };
  }, [router, column, pathname]);
}

/** Whether a record is the one shown beside the list column (for the row highlight). */
export function useIsSelected() {
  const column = useListColumn();
  const pathname = usePathname();
  return (href: Href) => Boolean(column) && pathOf(href) === pathname;
}

type StackOptions = Exclude<NonNullable<ComponentProps<typeof Stack.Screen>["options"]>, (...args: never[]) => unknown>;

/**
 * A list screen's header. In a navigation stack it is the native header (`Stack.Screen`);
 * in the wide layout's list column, which has no stack header, it draws the title, the
 * header buttons and the search field itself.
 */
export function ScreenOptions({ options, columnRight }: { options: StackOptions; columnRight?: () => ReactNode }) {
  const column = useListColumn();
  if (!column) return <Stack.Screen options={options} />;
  return <ColumnHeader options={options} columnRight={columnRight} />;
}

function ColumnHeader({ options, columnRight }: { options: StackOptions; columnRight?: () => ReactNode }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const wide = useWide();
  const title = typeof options.title === "string" ? options.title : "";
  const search = options.headerSearchBarOptions;
  const right = columnRight
    ? columnRight()
    : typeof options.headerRight === "function"
      ? options.headerRight({ tintColor: theme.tint, canGoBack: false })
      : null;
  const showSidebarButton = wide && !wide.sidebarPinned;
  const topInset = Math.max(insets.top, Platform.OS === "android" ? (StatusBar.currentHeight ?? 24) : 0);
  return (
    <View style={[styles.header, { paddingTop: Platform.OS === "android" ? topInset + 12 : topInset + 6, backgroundColor: theme.groupedBackground }]}>
      {Platform.OS === "android" ? (
        <View style={styles.androidTitleRow}>
          {showSidebarButton ? (
            <GlassButton label="Show sidebar" onPress={wide.openSidebar}>
              <SidebarGlyph />
            </GlassButton>
          ) : null}
          <Text style={[styles.androidTitle, { color: theme.text }]} numberOfLines={1} accessibilityRole="header">
            {title}
          </Text>
          {right ? <GlassGroup>{right}</GlassGroup> : null}
        </View>
      ) : (
        <>
          {showSidebarButton || right ? (
            <View style={styles.toolbar}>
              {showSidebarButton ? (
                <GlassButton label="Show sidebar" onPress={wide.openSidebar}>
                  <SidebarGlyph />
                </GlassButton>
              ) : null}
              <View style={{ flex: 1 }} />
              {right ? <GlassGroup>{right}</GlassGroup> : null}
            </View>
          ) : null}
          <Text style={[styles.title, { color: theme.text }]} numberOfLines={1} accessibilityRole="header">
            {title}
          </Text>
        </>
      )}
      {search ? (
        <TextInput
          placeholder={search.placeholder ?? "Search"}
          placeholderTextColor={theme.secondaryText}
          onChangeText={(text) => search.onChangeText?.({ nativeEvent: { text } } as never)}
          clearButtonMode="while-editing"
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          style={[styles.search, { backgroundColor: theme.fill, color: theme.text }]}
        />
      ) : null}
    </View>
  );
}

function SidebarGlyph() {
  const theme = useTheme();
  return Platform.OS === "ios" ? (
    <Image systemName="sidebar.left" size={20} color={theme.tint} />
  ) : (
    <RNIcon name="sidebar" color={theme.tint} size={22} />
  );
}

/** Shows the sidebar again after the person hid it. */
export function SidebarButton() {
  const theme = useTheme();
  const wide = useWide();
  if (!wide || wide.sidebarPinned) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Show sidebar"
      hitSlop={10}
      style={Platform.OS === "android" ? { width: 24, height: 24, alignItems: "center", justifyContent: "center", marginRight: 16 } : undefined}
      onPress={wide.openSidebar}
    >
      <RNIcon name="sidebar" color={theme.tint} size={22} />
    </Pressable>
  );
}

/** What the record column shows before anything is chosen from the list. */
export function NothingSelected({ section, children }: { section: WideSection; children?: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={[styles.empty, { backgroundColor: theme.groupedBackground }]}>
      <Text style={[styles.emptyTitle, { color: theme.text }]}>Nothing selected</Text>
      <Text style={[styles.emptyText, { color: theme.secondaryText }]}>
        {`Choose from ${section.title.toLowerCase()} to see it here.`}
      </Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 16, paddingBottom: 8, gap: 10 },
  toolbar: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48 },
  androidTitleRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 },
  androidTitle: { flex: 1, fontSize: 28, fontWeight: "700" },
  title: { fontSize: 34, fontWeight: "700" },
  search: {
    height: 38,
    borderRadius: Platform.OS === "ios" ? 19 : 12,
    paddingHorizontal: 14,
    fontSize: 17,
  },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 6 },
  emptyTitle: { fontSize: 20, fontWeight: "600" },
  emptyText: { fontSize: 15, textAlign: "center" },
});
