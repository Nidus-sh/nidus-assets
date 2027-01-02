import type { ComponentType } from "react";
import { StyleSheet, View } from "react-native";
import AdminScreen from "~/app/(app)/(home,assets,inventory,people,search)/admin/index";
import ApprovalsScreen from "~/app/(app)/(home,assets,inventory,people,search)/approvals";
import AssetsScreen from "~/app/(app)/(home,assets,inventory,people,search)/assets";
import AuditsScreen from "~/app/(app)/(home,assets,inventory,people,search)/audits";
import CategoriesScreen from "~/app/(app)/(home,assets,inventory,people,search)/categories";
import ComponentsScreen from "~/app/(app)/(home,assets,inventory,people,search)/components";
import ContractsScreen from "~/app/(app)/(home,assets,inventory,people,search)/contracts";
import DiscoveryScreen from "~/app/(app)/(home,assets,inventory,people,search)/discovery";
import InboxScreen from "~/app/(app)/(home,assets,inventory,people,search)/inbox";
import InventoryScreen from "~/app/(app)/(home,assets,inventory,people,search)/inventory";
import InventoryActivityScreen from "~/app/(app)/(home,assets,inventory,people,search)/inventory-activity";
import InvoicesScreen from "~/app/(app)/(home,assets,inventory,people,search)/invoices";
import LicensesScreen from "~/app/(app)/(home,assets,inventory,people,search)/licenses";
import LifecycleScreen from "~/app/(app)/(home,assets,inventory,people,search)/lifecycle";
import LoanersScreen from "~/app/(app)/(home,assets,inventory,people,search)/loaners";
import LocationsScreen from "~/app/(app)/(home,assets,inventory,people,search)/locations";
import MileageScreen from "~/app/(app)/(home,assets,inventory,people,search)/mileage";
import PeopleScreen from "~/app/(app)/(home,assets,inventory,people,search)/people";
import ProjectsScreen from "~/app/(app)/(home,assets,inventory,people,search)/projects";
import ReceiptsScreen from "~/app/(app)/(home,assets,inventory,people,search)/receipts";
import RepairsScreen from "~/app/(app)/(home,assets,inventory,people,search)/repairs";
import SearchScreen from "~/app/(app)/(home,assets,inventory,people,search)/search";
import ShipmentsScreen from "~/app/(app)/(home,assets,inventory,people,search)/shipments";
import SupportScreen from "~/app/(app)/(home,assets,inventory,people,search)/support";
import VehiclesScreen from "~/app/(app)/(home,assets,inventory,people,search)/vehicles";
import VendorsScreen from "~/app/(app)/(home,assets,inventory,people,search)/vendors";
import { useTheme } from "~/lib/theme";
import { ListColumnProvider, type WideSection } from "~/lib/wide";

/** The list screen for each sidebar section that shows its list beside the record. */
const LISTS: Record<string, ComponentType> = {
  search: SearchScreen,
  inbox: InboxScreen,
  assets: AssetsScreen,
  components: ComponentsScreen,
  audits: AuditsScreen,
  inventory: InventoryScreen,
  people: PeopleScreen,
  receipts: ReceiptsScreen,
  approvals: ApprovalsScreen,
  loaners: LoanersScreen,
  repairs: RepairsScreen,
  shipments: ShipmentsScreen,
  lifecycle: LifecycleScreen,
  discovery: DiscoveryScreen,
  support: SupportScreen,
  projects: ProjectsScreen,
  mileage: MileageScreen,
  vehicles: VehiclesScreen,
  vendors: VendorsScreen,
  locations: LocationsScreen,
  categories: CategoriesScreen,
  licenses: LicensesScreen,
  invoices: InvoicesScreen,
  contracts: ContractsScreen,
  "inventory-activity": InventoryActivityScreen,
  "admin/index": AdminScreen,
};

export const LIST_COLUMN_WIDTH = 360;

/** The wide layout's middle column: a section's list, opening records in the column beside it. */
export function ListColumn({ section }: { section: WideSection }) {
  const theme = useTheme();
  const List = section.listRoute ? LISTS[section.listRoute] : undefined;
  if (!List) return null;
  return (
    <View style={[styles.column, { borderRightColor: theme.separator, backgroundColor: theme.groupedBackground }]}>
      <ListColumnProvider value={section}>
        <List key={section.id} />
      </ListColumnProvider>
    </View>
  );
}

/** Full-width sidebar root routes that have no list column. */
const FULL_WIDTH_ROOTS = new Set([
  "index",
  "my-equipment",
  "ask",
  "counts",
  "ai-governance",
  "time",
  "reports",
  "exports",
  "imports",
]);

/** Pathnames (without route groups) of every sidebar section root. */
const SIDEBAR_ROOT_PATHS = new Set([
  "/",
  "/index",
  "/my-equipment",
  "/ask",
  "/search",
  "/inbox",
  "/assets",
  "/components",
  "/inventory",
  "/people",
  "/receipts",
  "/approvals",
  "/loaners",
  "/repairs",
  "/shipments",
  "/lifecycle",
  "/counts",
  "/audits",
  "/ai-governance",
  "/discovery",
  "/support",
  "/projects",
  "/mileage",
  "/vehicles",
  "/time",
  "/vendors",
  "/locations",
  "/categories",
  "/licenses",
  "/invoices",
  "/contracts",
  "/inventory-activity",
  "/reports",
  "/exports",
  "/imports",
  "/admin",
]);

/** Default native header titles for full-width sidebar roots so raw slugs never flash before mount. */
export const SIDEBAR_ROOT_TITLES: Record<string, string> = {
  "my-equipment": "My equipment",
  ask: "GUS",
  counts: "Count stock",
  "ai-governance": "AI Governance",
  time: "Time",
  reports: "Reports",
  exports: "Exports",
  imports: "Import CSV",
};

export function hasListColumn(section: WideSection | null) {
  return Boolean(section?.listRoute && LISTS[section.listRoute]);
}

export function isListRoute(routeName: string) {
  return routeName in LISTS;
}

export function isSidebarRootRoute(routeName: string) {
  return routeName in LISTS || FULL_WIDTH_ROOTS.has(routeName);
}

export function isSidebarRootPath(pathname: string) {
  return SIDEBAR_ROOT_PATHS.has(pathname);
}

const styles = StyleSheet.create({
  column: { width: LIST_COLUMN_WIDTH, borderRightWidth: StyleSheet.hairlineWidth },
});
