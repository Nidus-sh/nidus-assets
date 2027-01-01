import { api } from "@itam/convex/api";
import { useQuery } from "convex/react";
import { Slot } from "expo-router";
import { NativeTabs } from "expo-router/native-tabs";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AppEffects } from "~/components/app-effects";
import { DemoBanner } from "~/components/demo-banner";
import { OfflineBanner } from "~/components/offline-banner";
import { TripAccessory } from "~/components/trip-accessory";
import { WideShell } from "~/components/wide-shell";
import { useAppForeground } from "~/lib/data";
import { useWideLayout } from "~/lib/layout";
import { RecentsProvider } from "~/lib/recents";
import { useSession } from "~/lib/session";
import { useTheme, withAlpha } from "~/lib/theme";
import { useTrips } from "~/lib/trips";

/**
 * The signed-in app:
 * - Compact windows: native tabs (UITabBar with Liquid Glass on iOS, Material 3 navigation bar on Android).
 * - Wide windows (regular size class on iOS: iPad, iPhone Duo unfolded; >= 600 dp on Android): sidebar.
 * Layout follows the window, never the device idiom (`useWideLayout`).
 */
export default function AppLayout() {
  const { can } = useSession();
  const theme = useTheme();
  const foreground = useAppForeground();
  const unread = useQuery(
    api.notifications.unreadCount,
    foreground && can("notifications.read") ? {} : "skip",
  );
  const trip = useTrips();
  const badge =
    unread && unread.count > 0
      ? String(unread.count > 99 ? "99+" : unread.count)
      : undefined;
  const wide = useWideLayout();

  return (
    <RecentsProvider>
      <AppEffects />
      <DemoBanner />
      <OfflineBanner />
      <SafeAreaProvider style={{ flex: 1 }}>
        {wide ? (
          <WideShell badge={badge}>
            <Slot />
          </WideShell>
        ) : (
          <NativeTabs
            tintColor={theme.tint}
            iconColor={{ default: theme.secondaryText, selected: theme.tint }}
            backgroundColor={theme.card}
            indicatorColor={withAlpha(theme.tint, 0.16)}
            rippleColor={withAlpha(theme.tint, 0.12)}
            labelVisibilityMode="labeled"
            minimizeBehavior="onScrollDown"
          >
            {trip.active ? (
              <NativeTabs.BottomAccessory>
                <TripAccessory />
              </NativeTabs.BottomAccessory>
            ) : null}
            <NativeTabs.Trigger name="(home)">
              <NativeTabs.Trigger.Icon
                sf={{ default: "house", selected: "house.fill" }}
                md="home"
              />
              <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
              {badge ? (
                <NativeTabs.Trigger.Badge>{badge}</NativeTabs.Trigger.Badge>
              ) : null}
            </NativeTabs.Trigger>
            <NativeTabs.Trigger name="(assets)" hidden={!can("assets.read")}>
              <NativeTabs.Trigger.Icon sf="laptopcomputer" md="laptop_mac" />
              <NativeTabs.Trigger.Label>Assets</NativeTabs.Trigger.Label>
            </NativeTabs.Trigger>
            <NativeTabs.Trigger
              name="(inventory)"
              hidden={!can("inventory.read")}
            >
              <NativeTabs.Trigger.Icon
                sf={{ default: "shippingbox", selected: "shippingbox.fill" }}
                md="inventory_2"
              />
              <NativeTabs.Trigger.Label>Inventory</NativeTabs.Trigger.Label>
            </NativeTabs.Trigger>
            <NativeTabs.Trigger name="(people)" hidden={!can("people.read")}>
              <NativeTabs.Trigger.Icon
                sf={{ default: "person.2", selected: "person.2.fill" }}
                md="group"
              />
              <NativeTabs.Trigger.Label>People</NativeTabs.Trigger.Label>
            </NativeTabs.Trigger>
            <NativeTabs.Trigger name="(search)" role="search">
              <NativeTabs.Trigger.Icon sf="magnifyingglass" md="search" />
              <NativeTabs.Trigger.Label>Search</NativeTabs.Trigger.Label>
            </NativeTabs.Trigger>
          </NativeTabs>
        )}
      </SafeAreaProvider>
    </RecentsProvider>
  );
}
