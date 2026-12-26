import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { Platform, Pressable, Text, View } from "react-native";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { foregroundOn, parseHex, toHex, useTheme } from "~/lib/theme";
import type { IconKey } from "./icons";
import { RNIcon } from "./rn-icon";
import { SidebarButton, useWide } from "~/lib/wide";

/** Header buttons are plain React Native views: the native header hosts them directly. */

export function HeaderScanButton() {
  const router = useRouter();
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Scan"
      hitSlop={10}
      style={Platform.OS === "android" ? { width: 24, height: 24, alignItems: "center", justifyContent: "center" } : undefined}
      onPress={() => router.push(routes.scan)}
    >
      <RNIcon name="scan" color={theme.tint} size={22} />
    </Pressable>
  );
}

export function HeaderButton({ icon, label, onPress }: { icon: IconKey; label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={10}
      style={Platform.OS === "android" ? { width: 24, height: 24, alignItems: "center", justifyContent: "center" } : undefined}
      onPress={onPress}
    >
      <RNIcon name={icon} color={theme.tint} size={22} />
    </Pressable>
  );
}

/** The company logo, else its initials on the brand color. Opens the account sheet. */
export function HeaderAccountButton() {
  const router = useRouter();
  const wide = useWide();
  // The wide layout's sidebar holds the account button; when it is hidden, this opens it.
  if (wide) return <SidebarButton />;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Account"
      hitSlop={10}
      style={Platform.OS === "android" ? { marginRight: 12 } : undefined}
      onPress={() => router.push(routes.account)}
    >
      <BrandMark size={30} />
    </Pressable>
  );
}

export function BrandMark({ size = 32 }: { size?: number }) {
  const { access } = useSession();
  const theme = useTheme();
  const company = access?.company;
  const radius = size * 0.25;
  if (company?.logoUrl) {
    return (
      <View
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          overflow: "hidden",
          backgroundColor: company.logoBackgroundColor ?? "#ffffff",
          padding: size * 0.12,
        }}
      >
        <Image source={{ uri: company.logoUrl }} style={{ flex: 1 }} contentFit="contain" />
      </View>
    );
  }
  const name = company?.brandName ?? "Nidus";
  const initials = name
    .split(" ")
    .slice(0, 2)
    .map((word) => word.charAt(0))
    .join("")
    .toUpperCase();
  const fill = parseHex(theme.primary)!;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        backgroundColor: theme.primary,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ color: toHex(foregroundOn(fill)), fontWeight: "700", fontSize: size * 0.4 }}>{initials}</Text>
    </View>
  );
}
