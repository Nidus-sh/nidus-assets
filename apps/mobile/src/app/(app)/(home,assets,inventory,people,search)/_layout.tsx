import { Stack, usePathname } from "expo-router";
import { Platform, StyleSheet, View } from "react-native";
import {
  hasListColumn,
  isListRoute,
  isSidebarRootPath,
  isSidebarRootRoute,
  ListColumn,
  SIDEBAR_ROOT_TITLES,
} from "~/components/list-column";
import { useTheme } from "~/lib/theme";
import { NothingSelected, SidebarButton, useSplitList, useWide } from "~/lib/wide";

/** Each tab's root screen; every other screen in this folder can be pushed from any tab. */
export const unstable_settings = {
  home: { anchor: "index" },
  assets: { anchor: "assets" },
  inventory: { anchor: "inventory" },
  people: { anchor: "people" },
  search: { anchor: "search" },
};

export default function TabStack({ segment }: { segment: string }) {
  const theme = useTheme();
  const root = segment.replace(/[()]/g, "");
  const pathname = usePathname();
  const wide = useWide();
  const split = useSplitList();
  const listed = split && hasListColumn(split) ? split : null;
  // Without a pinned sidebar or a list column, the stack's first screen opens the sidebar.
  const sidebarButton = wide && !wide.sidebarPinned && !listed;
  // Render NothingSelected as a sibling overlay rather than inside Stack's memoized screenLayout
  // so it updates on frame 0 and never lingers inside a departing Android Fragment over Home.
  const showEmptyDetail = Boolean(listed && isSidebarRootPath(pathname));
  const stack = (
    <Stack
      screenLayout={({ route, children }) => {
        // In wide split layouts, list routes live in ListColumn; keep their Stack screen empty
        // so departing list fragments never flash stale content over full-width screens like Home.
        if (wide && wide.columns !== "one" && isListRoute(route.name)) {
          return <View style={{ flex: 1, backgroundColor: theme.groupedBackground }} />;
        }
        return children;
      }}
      screenOptions={({ navigation, route }) => {
        const isSplitPlaceholder = Boolean(wide && wide.columns !== "one" && isListRoute(route.name));
        const defaultTitle = SIDEBAR_ROOT_TITLES[route.name] ?? (route.name.includes("[") ? "" : undefined);
        return {
          ...(defaultTitle !== undefined ? { title: defaultTitle } : {}),
          ...(sidebarButton && !navigation.canGoBack()
            ? { headerLeft: () => <SidebarButton /> }
            : {}),
          headerLargeTitle: Platform.OS === "ios",
          headerTransparent: Platform.OS === "ios",
          headerTintColor: theme.tint,
          headerLargeTitleShadowVisible: false,
          headerBackButtonDisplayMode: "minimal",
          contentStyle: { backgroundColor: theme.groupedBackground },
          headerStyle: Platform.OS === "android" ? { backgroundColor: theme.groupedBackground } : undefined,
          headerTitleStyle: { color: theme.text },
          // On Android API 33+, `animation: "fade"` + `replaceAnimation: "push"` triggers ScreenStack's
          // ReverseOrder drawing so the new full-width screen (Home) renders ON TOP of departing split fragments.
          ...(Platform.OS === "android" && wide
            ? { animation: "fade", replaceAnimation: "push" }
            : wide && isSidebarRootRoute(route.name)
              ? { animation: "none" }
              : {}),
          // The list column has the title; empty split placeholders need no stack header.
          ...(isSplitPlaceholder ? { headerShown: false } : {}),
        };
      }}
    >
      {root === "home" ? <Stack.Screen name="index" options={{ title: "Home" }} /> : null}
      {root === "assets" ? <Stack.Screen name="assets" options={{ title: "Assets" }} /> : null}
      {root === "inventory" ? <Stack.Screen name="inventory" options={{ title: "Inventory" }} /> : null}
      {root === "people" ? <Stack.Screen name="people" options={{ title: "People" }} /> : null}
      {root === "search" ? <Stack.Screen name="search" options={{ title: "Search" }} /> : null}
    </Stack>
  );
  // Keep Stack at the same tree depth whether or not ListColumn is shown so switching between
  // full-width sections (Home) and list sections (Assets) never unmounts and remounts the Stack.
  return (
    <View style={{ flex: 1, flexDirection: "row" }}>
      {listed ? <ListColumn section={listed} /> : null}
      <View style={{ flex: 1 }}>
        {stack}
        {showEmptyDetail && listed ? (
          <View style={StyleSheet.absoluteFill}>
            <NothingSelected section={listed} />
          </View>
        ) : null}
      </View>
    </View>
  );
}
