import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { Host } from "@expo/ui";
import type { ComponentProps } from "react";
import { Platform } from "react-native";
import { useTheme } from "~/lib/theme";
import type { IconKey } from "./icons";
import { Glyph } from "./ui";

type MaterialName = ComponentProps<typeof MaterialIcons>["name"];

const MATERIAL_ICON: Record<IconKey, MaterialName> = {
  home: "home",
  assets: "laptop-mac",
  inventory: "inventory-2",
  people: "group",
  search: "search",
  scan: "qr-code-scanner",
  qr: "qr-code",
  chevronRight: "chevron-right",
  chevronLeft: "chevron-left",
  chevronDown: "keyboard-arrow-down",
  close: "close",
  check: "check",
  checkCircle: "check-circle",
  cancel: "cancel",
  warning: "warning",
  company: "domain",
  mail: "mail",
  lock: "lock",
  key: "key",
  bell: "notifications",
  inbox: "inbox",
  location: "location-on",
  add: "add",
  addCircle: "add-circle",
  remove: "remove",
  edit: "edit",
  trash: "delete",
  archive: "archive",
  undo: "undo",
  move: "swap-horiz",
  refresh: "refresh",
  download: "download",
  upload: "upload",
  share: "ios-share",
  document: "description",
  pdf: "picture-as-pdf",
  camera: "photo-camera",
  photo: "image",
  tag: "sell",
  list: "list",
  checklist: "checklist",
  chart: "bar-chart",
  settings: "settings",
  tune: "tune",
  palette: "palette",
  repair: "build",
  discovery: "sensors",
  computer: "desktop-windows",
  support: "support",
  help: "help",
  info: "info",
  signature: "draw",
  car: "directions-car",
  clock: "schedule",
  folder: "folder",
  calendar: "calendar-month",
  card: "credit-card",
  signOut: "logout",
  play: "play-arrow",
  pause: "pause",
  flag: "flag",
  more: "more-horiz",
  filter: "filter-list",
  sort: "sort",
  print: "print",
  link: "link",
  bolt: "bolt",
  groups: "groups",
  badge: "badge",
  bank: "account-balance",
  network: "lan",
  hand: "back-hand",
  eye: "visibility",
  eyeOff: "visibility-off",
  person: "person",
  account: "account-circle",
  history: "history",
  sync: "sync",
  idea: "lightbulb",
  bug: "bug-report",
  star: "star",
  thumbUp: "thumb-up",
  grid: "grid-view",
  money: "attach-money",
  number: "tag",
  route: "route",
  shield: "security",
  verified: "verified-user",
  sidebar: "view-sidebar",
  task: "assignment",
  puzzle: "extension",
  checkCircleOutline: "task-alt",
  personSquare: "account-box",
  personCheck: "how-to-reg",
  boxFill: "inventory-2",
  receipt: "receipt-long",
  project: "work",
  timer: "timer",
  truck: "local-shipping",
  category: "category",
  building: "apartment",
  demo: "play-arrow",
  sparkles: "bolt",
};

/**
 * Icon for plain React Native views (sidebar, wide dashboard, header buttons).
 * On Android, renders a synchronous vector font glyph instead of spinning up an
 * individual Jetpack Compose `Host` per icon.
 */
export function RNIcon({ name, color, size = 20 }: { name: IconKey; color?: string; size?: number }) {
  const theme = useTheme();
  if (Platform.OS === "android") {
    return <MaterialIcons name={MATERIAL_ICON[name]} size={size} color={color ?? theme.tint} />;
  }
  return (
    <Host matchContents>
      <Glyph name={name} color={color} size={size} />
    </Host>
  );
}
