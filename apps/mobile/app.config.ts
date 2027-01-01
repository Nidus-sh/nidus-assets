import fs from "node:fs";
import path from "node:path";
import type { ExpoConfig } from "expo/config";

/**
 * The Nidus phone and tablet app (iOS and Android), replacing the SwiftUI app
 * that was in apps/ios. Release builds keep the Swift app's bundle id
 * (`sh.nidus.app.prod`) so the App Store delivers this app as an update; the
 * dev client uses `sh.nidus.app.devbuild` like the Swift Debug build.
 *
 * `NIDUS_DEV_BACKENDS=1` builds the Production/Development picker in; without it
 * only prod Convex exists in the bundle (same rule as the Swift app).
 */
const devBuild = process.env.NIDUS_DEV_BACKENDS === "1";
const hasGoogleServices = !devBuild && fs.existsSync(path.join(__dirname, "google-services.json"));

const config: ExpoConfig = {
  name: "Nidus",
  slug: "nidus",
  owner: "nidus-it",
  scheme: "nidus",
  version: "2.28.0",
  // Every orientation is allowed here; modules/nidus-native locks phones (not tablets or foldables) to portrait at run time.
  orientation: "default",
  // Dev builds get a terminal badge (scripts/make-dev-icon.swift) so they stand out on the Home Screen.
  icon: devBuild ? "./assets/icon-dev.png" : "./assets/icon.png",
  userInterfaceStyle: "automatic",
  backgroundColor: "#18181b",
  ios: {
    bundleIdentifier: devBuild ? "sh.nidus.app.devbuild" : "sh.nidus.app.prod",
    buildNumber: "87",
    supportsTablet: true,
    ...(process.env.APPLE_TEAM_ID ? { appleTeamId: process.env.APPLE_TEAM_ID } : {}),
    associatedDomains: ["webcredentials:nidus.sh", "applinks:nidus.sh"],
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
      NSCameraUsageDescription:
        "Nidus uses the camera to scan asset tags, serial numbers, SKUs and location labels.",
      NSLocationWhenInUseUsageDescription:
        "Nidus uses your location to fill in where a trip started or ended and, when you track a trip, to count the distance you drive. Your route stays on this device.",
      NSLocationAlwaysAndWhenInUseUsageDescription:
        "Nidus keeps counting a GPS trip you started while the screen is locked. Your route stays on this device.",
      NSPhotoLibraryUsageDescription: "Nidus attaches photos you choose to assets.",
      NSLocalNetworkUsageDescription:
        "Nidus scans your local Wi-Fi network (mDNS, SNMP, and TCP) when you run a manual device discovery scan.",
      NSBonjourServices: [
        "_ipp._tcp",
        "_ipps._tcp",
        "_printer._tcp",
        "_pdl-datastream._tcp",
        "_http._tcp",
        "_https._tcp",
        "_smb._tcp",
        "_ssh._tcp",
        "_airplay._tcp",
        "_googlecast._tcp",
        "_hap._tcp",
        "_axis-video._tcp",
        "_rtsp._tcp",
      ],
      UIBackgroundModes: ["location", "remote-notification"],
    },
  },
  android: {
    package: devBuild ? "sh.nidus.app.devbuild" : "sh.nidus.app",
    versionCode: 87,
    ...(hasGoogleServices ? { googleServicesFile: "./google-services.json" } : {}),
    adaptiveIcon: { foregroundImage: devBuild ? "./assets/icon-dev.png" : "./assets/icon.png", backgroundColor: "#18181b" },
    permissions: [
      "CAMERA",
      "ACCESS_FINE_LOCATION",
      "ACCESS_COARSE_LOCATION",
      "ACCESS_BACKGROUND_LOCATION",
      "FOREGROUND_SERVICE",
      "FOREGROUND_SERVICE_LOCATION",
      "POST_NOTIFICATIONS",
      "ACCESS_NETWORK_STATE",
      "ACCESS_WIFI_STATE",
      "CHANGE_WIFI_MULTICAST_STATE",
    ],
    intentFilters: [
      {
        action: "VIEW",
        autoVerify: true,
        data: [
          { scheme: "https", host: "nidus.sh", pathPrefix: "/mobile/sso/callback" },
          { scheme: "https", host: "nidus.sh", pathPrefix: "/start/confirm" },
        ],
        category: ["BROWSABLE", "DEFAULT"],
      },
    ],
  },
  plugins: [
    "expo-router",
    "expo-secure-store",
    "expo-web-browser",
    [
      "expo-splash-screen",
      { image: "./assets/splash-mark.png", imageWidth: 120, backgroundColor: "#18181b" },
    ],
    ["expo-camera", { cameraPermission: "Nidus uses the camera to scan asset tags, serial numbers, SKUs and location labels." }],
    [
      "expo-location",
      {
        isIosBackgroundLocationEnabled: true,
        isAndroidBackgroundLocationEnabled: true,
        isAndroidForegroundServiceEnabled: true,
      },
    ],
    ["expo-image-picker", { photosPermission: "Nidus attaches photos you choose to assets." }],
    "expo-notifications",
    ["expo-widgets", { enableAndroid: true }],
    "./plugins/trip-shortcuts",
    ["expo-build-properties", { ios: { deploymentTarget: "27.0" } }],
  ],
  experiments: { typedRoutes: true },
  extra: {
    devBackends: devBuild,
    prodConvexDeployment: process.env.EXPO_PUBLIC_PROD_CONVEX_DEPLOYMENT ?? "",
    devConvexDeployment: process.env.EXPO_PUBLIC_DEV_CONVEX_DEPLOYMENT ?? "",
    ...(process.env.EAS_PROJECT_ID ? { eas: { projectId: process.env.EAS_PROJECT_ID } } : {}),
  },
};

export default config;
