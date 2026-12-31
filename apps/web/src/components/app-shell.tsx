import { MEMBERSHIP_REFRESH_MS, type Permission } from "@itam/shared";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link, useCanGoBack, useRouter, useRouterState } from "@tanstack/react-router";
import { Bug, ChevronDown, Compass, ChevronLeft, ChevronsUpDown, CircleHelp, Ellipsis, LogOut, MonitorPlay, Settings, Smartphone, UserRound } from "lucide-react";
import { ConnectionNotice } from "~/components/connection-notice";
import { useScoped } from "~/components/scope-notice";
import { ThemeMenuGroup, useThemeChoice } from "~/components/theme-toggle";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "~/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "~/components/ui/avatar";
import { Button } from "~/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "~/components/ui/sidebar";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "~/components/ui/breadcrumb";
import { Separator } from "~/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { authClient } from "~/lib/auth-client";
import { signOutAndGo } from "~/lib/sign-out";
import { CompanyLogo } from "~/components/company-logo";
import { MyColorsContext, type MyColorsValue } from "~/lib/my-colors";
import { useCompanyTheme } from "~/hooks/use-company-theme";
import { useCompanyFavicon } from "~/hooks/use-company-favicon";
import {
  activeNavLabel,
  adminLandingPath,
  mobileBackTarget,
  mobileTabItems,
  navSections,
  routeBreadcrumbs,
  visibleNavItems,
  type NavItem,
  type NavPath,
  type NavSection,
} from "~/lib/navigation";
import { useCompanyModules } from "~/lib/features";
import { GlobalSearchProvider, SearchTrigger } from "~/components/global-search";
import { AskNidusProvider, AskNidusTrigger } from "~/components/ask-nidus-chat";
import { InboxBellButton } from "~/components/inbox-badge";
import { DemoExitDialog, demoFeedbackSent } from "~/components/demo-exit-dialog";
import { DemoTourCard, useDemoTour } from "~/components/demo-tour";
import { InstallAppMenuItem, IosInstallDialog, useInstallAction } from "~/components/pwa";
import { apexFromEnv, marketingHomeUrl, resolveBrowserHost } from "~/lib/company-host";
import { CapBanner, PaymentBanner, TrialBanner } from "~/components/cap-banner";
import { DesktopUpdateBanner } from "~/components/desktop-update";
import { DesktopIntegration, useDesktopKind } from "~/components/desktop-integration";
import { cn } from "~/lib/utils";
import { docSlugForAppPath, docsHref } from "~/lib/docs-links";

export function AppShell({
  displayName,
  email,
  roles,
  permissions,
  demo = false,
  company,
  onRefreshAccess,
  children,
  companyColors,
  appearance,
}: {
  displayName: string;
  email: string | null;
  roles: string[];
  /** Whether the name was edited in Nidus and the latest Entra name, if any. */
  permissions: Permission[];
  /** The shared demo user (`getMyAccess.demo`): banner, tour and "Exit demo". False for the App Review account. */
  demo?: boolean;
  company: {
    brandName: string;
    name: string;
    primaryColor: string;
    accentColor: string;
    logoUrl: string | null;
    logoBackgroundColor?: string | null;
    slug?: string;
    faviconUrl?: string | null;
    faviconBackgroundColor?: string | null;
    faviconUseLogo?: boolean;
    ssoAddonEnabled?: boolean;
  } | null;
  /** Company admin branding, the default for "My colors". */
  companyColors?: { primaryColor: string; accentColor: string } | null;
  /** The user's own color overrides, null when they follow the company. */
  appearance?: { primaryColor: string | null; accentColor: string | null } | null;
  onRefreshAccess: () => void;
  children: ReactNode;
}) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const scoped = useScoped();
  const modules = useCompanyModules();
  const visible = visibleNavItems(permissions, company?.ssoAddonEnabled, scoped, modules?.features);
  const [preview, setPreview] = useState<{ primaryColor: string; accentColor: string } | null>(null);
  const brand = useCompanyTheme(preview ?? company);
  const myColors = useMemo<MyColorsValue | null>(
    () =>
      company
        ? {
            company: companyColors ?? company,
            current: { primaryColor: company.primaryColor, accentColor: company.accentColor },
            hasOverride: Boolean(appearance),
            brandName: company.brandName,
            name: company.name,
            onPreview: setPreview,
          }
        : null,
    [company, companyColors, appearance],
  );
  useCompanyFavicon(company?.slug ? { ...company, slug: company.slug } : null);
  const { install, hintOpen, setHintOpen } = useInstallAction();
  const tabs = mobileTabItems(visible);
  const sections = navSections(visible);
  const searchSections = navSections(visible, { includeAdmin: true, includeInbox: true });
  const appTitle = company?.brandName ?? "Nidus";
  const isDemo = demo;
  const [demoExitOpen, setDemoExitOpen] = useState(false);
  // Ask for feedback on the way out, unless this browser already sent some.
  const requestDemoExit = () => (demoFeedbackSent() ? exitDemo() : setDemoExitOpen(true));
  const visiblePaths = useMemo(() => visible.map((item) => item.to), [visible]);
  const tour = useDemoTour(isDemo, visiblePaths);
  // The sidebar item for the page the tour is showing gets a ring.
  const tourPath = tour.step && tour.index > 0 && tour.index < tour.steps.length - 1 ? tour.step.path : null;
  // In the desktop app the sidebar is flush with the window and the page is an inset card.
  const desktopKind = useDesktopKind();
  const breadcrumbs = useMemo(
    () =>
      routeBreadcrumbs(pathname, visible, {
        adminLanding: adminLandingPath(company?.ssoAddonEnabled),
      }),
    [pathname, visible, company?.ssoAddonEnabled],
  );
  const pageTitle =
    breadcrumbs[breadcrumbs.length - 1]?.label ??
    activeNavLabel(pathname, visible) ??
    company?.brandName ??
    "Nidus";
  const primaryBrand = company?.brandName?.trim() || company?.name?.trim() || "Nidus";
  const secondaryBrandName =
    company?.name?.trim() && company.name.trim().toLowerCase() !== primaryBrand.toLowerCase()
      ? company.name.trim()
      : null;

  // iOS reads this when "Add to Home Screen" is tapped, so the icon label is the company brand.
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
    if (meta) meta.content = appTitle;
  }, [appTitle]);

  useEffect(() => {
    if (isDemo) return;
    const timer = window.setInterval(onRefreshAccess, MEMBERSHIP_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [isDemo, onRefreshAccess]);

  return (
    <SidebarProvider className={cn(brand && "brand-tint", desktopKind && "desktop-shell")} style={brand ? (brand as CSSProperties) : undefined}>
      <GlobalSearchProvider sections={searchSections} permissions={permissions}>
      <AskNidusProvider permissions={permissions} userId={email ?? displayName}>
      <DesktopIntegration canReadAlerts={permissions.includes("notifications.read")} />
      <Sidebar collapsible="icon" variant={desktopKind ? "inset" : "floating"}>
        <SidebarHeader className="md:pb-1">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton asChild size="lg" tooltip={primaryBrand} className="group-data-[collapsible=icon]:mx-auto">
                <Link to="/dashboard">
                  <CompanyLogo
                    className="size-8"
                    logoUrl={company?.logoUrl}
                    backgroundColor={company?.logoBackgroundColor}
                    fallback={primaryBrand.slice(0, 2).toUpperCase()}
                    fallbackClassName="bg-sidebar-primary text-sidebar-primary-foreground"
                  />
                  <span className="grid flex-1 text-left leading-tight">
                    <span className="truncate text-sm font-semibold">{primaryBrand}</span>
                    {secondaryBrandName ? (
                      <span className="truncate text-xs text-sidebar-foreground/70">{secondaryBrandName}</span>
                    ) : null}
                  </span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarNavContent sections={sections} mobileTabs={tabs} pathname={pathname} tourPath={tourPath} />
        <SidebarFooter>
          <UserMenu
            displayName={displayName}
            email={email}
            roles={roles}
            pathname={pathname}
            isDemo={isDemo}
            adminTo={permissions.includes("admin.access") ? adminLandingPath(company?.ssoAddonEnabled) : null}
            onExitDemo={requestDemoExit}
            onInstall={() => void install()}
          />
        </SidebarFooter>
      </Sidebar>
      <CloseMobileNavOnNavigate pathname={pathname} />
      <IosInstallDialog open={hintOpen} onOpenChange={setHintOpen} />
      {isDemo ? <DemoExitDialog open={demoExitOpen} onOpenChange={setDemoExitOpen} onExit={exitDemo} /> : null}
      <SidebarInset className="min-w-0" data-theme-color-source="">
        <MobileTopBar
          backTo={mobileBackTarget(pathname, visible)}
          showInbox={permissions.includes("notifications.read")}
          title={pageTitle}
          companyName={company ? company.name : "Organization sign-in"}
          accountMenu={
            <MobileAccountMenu
              displayName={displayName}
              email={email}
              roles={roles}
              pathname={pathname}
              isDemo={isDemo}
              adminTo={permissions.includes("admin.access") ? adminLandingPath(company?.ssoAddonEnabled) : null}
              onExitDemo={requestDemoExit}
              onInstall={() => void install()}
            />
          }
        />
        <header className="desktop-page-header sticky top-0 z-20 hidden h-12 shrink-0 items-center gap-2 border-b bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 md:flex">
          <SidebarTrigger className="-ml-1 shrink-0" aria-label="Toggle navigation" />
          <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
          <Breadcrumb className="min-w-0">
            <BreadcrumbList className="flex-nowrap">
              <BreadcrumbItem className="min-w-0">
                <BreadcrumbLink asChild className="truncate">
                  <Link to="/dashboard">{company?.name ?? "Nidus"}</Link>
                </BreadcrumbLink>
              </BreadcrumbItem>
              {breadcrumbs.map((crumb, index) => {
                const isLast = index === breadcrumbs.length - 1;
                return (
                  <Fragment key={`${crumb.label}-${index}`}>
                    <BreadcrumbSeparator className="shrink-0" />
                    <BreadcrumbItem className="min-w-0">
                      {!isLast && crumb.to ? (
                        <BreadcrumbLink asChild className="truncate">
                          <Link to={crumb.to}>{crumb.label}</Link>
                        </BreadcrumbLink>
                      ) : (
                        <BreadcrumbPage className="truncate">{crumb.label}</BreadcrumbPage>
                      )}
                    </BreadcrumbItem>
                  </Fragment>
                );
              })}
            </BreadcrumbList>
          </Breadcrumb>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <SearchTrigger variant="header" />
            <AskNidusTrigger />
            {permissions.includes("notifications.read") ? <InboxBellButton size="desktop" /> : null}
          </div>
        </header>
        <div className="flex-1 px-4 pt-4 pb-6 max-md:pr-[max(1rem,env(safe-area-inset-right))] max-md:pb-[calc(7rem+env(safe-area-inset-bottom))] max-md:pl-[max(1rem,env(safe-area-inset-left))] md:px-6">
          {isDemo ? <DemoBanner onExit={requestDemoExit} onTour={tour.step ? null : tour.start} /> : null}
          {isDemo ? <DemoTourCard tour={tour} pathname={pathname} /> : null}
          <ConnectionNotice />
          <DesktopUpdateBanner />
          {!isDemo && permissions.includes("admin.access") ? <PaymentBanner /> : null}
          {!isDemo && permissions.includes("admin.access") ? <TrialBanner /> : null}
          {!isDemo && (permissions.includes("admin.access") || permissions.includes("assets.write")) ? <CapBanner /> : null}
          <MyColorsContext.Provider value={myColors}>{children}</MyColorsContext.Provider>
        </div>
        <MobileTabBar tabs={tabs} pathname={pathname} />
      </SidebarInset>
      </AskNidusProvider>
      </GlobalSearchProvider>
    </SidebarProvider>
  );
}

/**
 * Phone-width bar: page title, back on detail pages, search and inbox.
 * Navigation on a phone opens from the tab bar's "More" (a bottom sheet).
 */
function MobileTopBar({
  title,
  companyName,
  showInbox,
  backTo,
  accountMenu,
}: {
  title: string;
  companyName: string;
  showInbox: boolean;
  /** On a detail page, the list to go back to. Navigation opens from the tab bar's "More". */
  backTo: NavPath | null;
  accountMenu?: ReactNode;
}) {
  return (
    <header className="sticky top-0 z-20 flex min-h-14 items-center gap-1.5 border-b bg-background/95 pt-[env(safe-area-inset-top)] pr-[max(0.5rem,env(safe-area-inset-right))] pl-[max(0.5rem,env(safe-area-inset-left))] backdrop-blur supports-[backdrop-filter]:bg-background/80 md:hidden">
      {backTo ? <BackButton to={backTo} label={title} /> : null}
      <div className={`grid min-w-0 leading-tight ${backTo ? "" : "pl-2"}`}>
        <span className="truncate text-sm font-semibold">{title}</span>
        <span className="truncate text-xs text-muted-foreground">{companyName}</span>
      </div>
      <SearchTrigger compact className="ml-auto" />
      <AskNidusTrigger compact />
      {showInbox ? <InboxBellButton /> : null}
      {accountMenu}
    </header>
  );
}

/**
 * Back on a detail page. Goes back in history when the person came from
 * inside the app (keeps the list's scroll and filters); otherwise (opened
 * from a scan, a link, or a home-screen shortcut) goes to the list.
 */
function BackButton({ to, label }: { to: NavPath; label: string }) {
  const router = useRouter();
  const canGoBack = useCanGoBack();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-11 shrink-0 [&_svg]:size-6!"
      aria-label={`Back to ${label}`}
      onClick={() => {
        if (canGoBack) router.history.back();
        else void router.navigate({ to });
      }}
    >
      <ChevronLeft />
    </Button>
  );
}

/**
 * Phone bottom navigation: the main destinations one thumb-tap away, plus
 * "More" for the full sidebar. Hidden at `md` and up, and while typing (so
 * it does not ride on top of the on-screen keyboard).
 */
function MobileTabBar({ tabs, pathname }: { tabs: NavItem[]; pathname: string }) {
  const { openMobile, setOpenMobile } = useSidebar();
  const anyActive = tabs.some((tab) => pathIsActive(pathname, tab.to));
  const tabClass = (active: boolean) =>
    `flex min-h-14 w-full flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium outline-none focus-visible:bg-accent ${
      active ? "font-semibold text-foreground" : "text-muted-foreground"
    }`;
  return (
    <nav
      aria-label="Main"
      className="mobile-tabbar fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] backdrop-blur supports-[backdrop-filter]:bg-background/85 md:hidden"
    >
      <ul className="mx-auto grid max-w-lg" style={{ gridTemplateColumns: `repeat(${tabs.length + 1}, minmax(0, 1fr))` }}>
        {tabs.map((tab) => {
          const active = pathIsActive(pathname, tab.to);
          const Icon = tab.icon;
          // Scan is the field action: a raised, filled button in the bar.
          if (tab.to === "/scan") {
            return (
              <li key={tab.to}>
                <Link to={tab.to} aria-current={active ? "page" : undefined} className={tabClass(active)}>
                  <span className="-mt-5 grid size-12 place-items-center rounded-full bg-primary text-primary-foreground shadow-md ring-4 ring-background transition-transform active:scale-95">
                    <Icon className="size-6" aria-hidden />
                  </span>
                  <span className="max-w-full truncate">{tab.label}</span>
                </Link>
              </li>
            );
          }
          return (
            <li key={tab.to}>
              <Link to={tab.to} aria-current={active ? "page" : undefined} className={tabClass(active)}>
                <span
                  className={`grid h-7 w-12 place-items-center rounded-full transition-colors ${active ? "bg-brand/20 text-brand" : ""}`}
                >
                  <Icon className="size-5" aria-hidden strokeWidth={active ? 2.25 : 2} />
                </span>
                <span className="max-w-full truncate">{tab.label}</span>
              </Link>
            </li>
          );
        })}
        <li>
          <button
            type="button"
            aria-label="More navigation"
            aria-expanded={openMobile}
            onClick={() => setOpenMobile(true)}
            className={tabClass(!anyActive)}
          >
            <span className={`grid h-7 w-12 place-items-center rounded-full ${anyActive ? "" : "bg-brand/20 text-brand"}`}>
              <Ellipsis className="size-5" aria-hidden />
            </span>
            <span>More</span>
          </button>
        </li>
      </ul>
    </nav>
  );
}

/** Close the mobile navigation sheet after a link in it is followed. */
function CloseMobileNavOnNavigate({ pathname }: { pathname: string }) {
  const { isMobile, setOpenMobile } = useSidebar();
  useEffect(() => {
    if (isMobile) {
      setOpenMobile(false);
    }
  }, [pathname, isMobile, setOpenMobile]);
  return null;
}

function pathIsActive(pathname: string, to: string) {
  return pathname === to || pathname.startsWith(`${to}/`);
}

function navItemIsActive(pathname: string, item: NavItem) {
  if (pathIsActive(pathname, item.to)) return true;
  if (item.children) {
    return pathIsActive(pathname, "/admin") || item.children.some((child) => pathIsActive(pathname, child.to));
  }
  return false;
}

function NavLeaf({ item, pathname, tourPath, sectionLabel }: { item: NavItem; pathname: string; tourPath?: string | null; sectionLabel?: string }) {
  const active = navItemIsActive(pathname, item);
  const toured = tourPath === item.to || Boolean(tourPath && item.children?.some((child) => child.to === tourPath));
  const Icon = item.icon;
  // Scan stays on the phone tab bar and in the phone sheet. The persistent
  // sidebar (md and up) is for desk work, so the camera entry is hidden there,
  // except in the desktop app, where it can use an iPhone (app.css, .nav-scan).
  return (
    <SidebarMenuItem className={item.to === "/scan" ? "nav-scan md:hidden" : undefined}>
      <SidebarMenuButton
        asChild
        isActive={active}
        tooltip={
          sectionLabel
            ? {
                // The icon-only sidebar: the page and, under it, its section.
                children: (
                  <span className="grid leading-tight">
                    <span>{item.label}</span>
                    <span className="text-[11px] opacity-70">{sectionLabel}</span>
                  </span>
                ),
              }
            : item.label
        }
        className={`group-data-[collapsible=icon]:mx-auto md:h-7.5 max-md:h-11 ${toured ? "ring-2 ring-sidebar-ring ring-offset-1 ring-offset-sidebar" : ""}`}
      >
        <Link to={item.to} aria-current={active ? "page" : undefined}>
          <Icon />
          <span>{item.label}</span>
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

const SECTION_STATE_KEY = "nidus.sidebar.sections";

function readClosedSections(): string[] {
  try {
    const raw = window.localStorage.getItem(SECTION_STATE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

function writeClosedSections(keys: string[]) {
  try {
    window.localStorage.setItem(SECTION_STATE_KEY, JSON.stringify(keys));
  } catch {
    // Private windows and blocked storage just forget the choice.
  }
}

/**
 * Scrollable sidebar navigation list. Auto-scrolls the active link into view,
 * displays a subtle bottom fade when additional sections lie below the fold,
 * and filters primary bottom-bar routes out of the mobile "More" sheet so
 * secondary pages (People, Projects, Support, Receipts, Discovery, Reports)
 * appear immediately without scrolling.
 */
function SidebarNavContent({
  sections,
  mobileTabs,
  pathname,
  tourPath,
}: {
  sections: NavSection[];
  mobileTabs: NavItem[];
  pathname: string;
  tourPath?: string | null;
}) {
  const { isMobile } = useSidebar();
  const contentRef = useRef<HTMLDivElement>(null);
  const [canScrollDown, setCanScrollDown] = useState(false);

  const displayedSections = useMemo(() => {
    if (!isMobile) return sections;
    const tabPaths = new Set(mobileTabs.map((tab) => tab.to));
    return sections
      .map((section) => ({
        ...section,
        items: section.items.filter((item) => !tabPaths.has(item.to)),
      }))
      .filter((section) => section.items.length > 0);
  }, [isMobile, sections, mobileTabs]);

  const updateScrollCue = useCallback(() => {
    const el = contentRef.current;
    if (!el) return;
    setCanScrollDown(el.scrollHeight - el.scrollTop - el.clientHeight > 6);
  }, []);

  useEffect(() => {
    updateScrollCue();
    const el = contentRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateScrollCue);
    observer.observe(el);
    return () => observer.disconnect();
  }, [updateScrollCue, displayedSections, pathname]);

  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const active = el.querySelector<HTMLElement>('[data-active="true"], a[aria-current="page"]');
    if (!active) return;
    const containerRect = el.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    if (activeRect.top < containerRect.top + 8 || activeRect.bottom > containerRect.bottom - 8) {
      active.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [pathname, isMobile]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <SidebarContent ref={contentRef} onScroll={updateScrollCue} className="md:gap-0.5">
        {displayedSections.map((section) => (
          <NavSectionGroup key={section.key} section={section} pathname={pathname} tourPath={tourPath} />
        ))}
      </SidebarContent>
      {canScrollDown ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-sidebar via-sidebar/80 to-transparent"
        />
      ) : null}
    </div>
  );
}

/**
 * One collapsible sidebar section. The section holding the current page is
 * always open. In the icon-only sidebar the headings are hidden, so every
 * section stays open and all icons show.
 */
function NavSectionGroup({ section, pathname, tourPath }: { section: NavSection; pathname: string; tourPath?: string | null }) {
  const { state, isMobile } = useSidebar();
  const containsActive = section.items.some(
    (item) =>
      navItemIsActive(pathname, item) ||
      item.to === tourPath ||
      Boolean(tourPath && item.children?.some((child) => child.to === tourPath)),
  );
  const [open, setOpen] = useState(true);
  useEffect(() => {
    setOpen(!readClosedSections().includes(section.key));
  }, [section.key]);
  const iconOnly = state === "collapsed" && !isMobile;
  const shown = containsActive || open;
  const toggle = (next: boolean) => {
    setOpen(next);
    const closed = new Set(readClosedSections());
    if (next) closed.delete(section.key);
    else closed.add(section.key);
    writeClosedSections([...closed]);
  };
  return (
    <Collapsible open={shown} onOpenChange={toggle} className="group/section">
      <SidebarGroup className="py-1 md:py-0.5">
        {iconOnly ? (
          // The icon-only sidebar has no room for section names: a marker
          // starts each section and shows its name beside it when hovered or
          // focused. Clicking folds the section, like its label in the full
          // sidebar; a folded section's marker shows three dots.
          <Tooltip>
            <TooltipTrigger asChild>
              <CollapsibleTrigger
                className="mx-auto mb-1 flex h-6 w-8 items-center justify-center rounded-md text-sidebar-foreground/55 outline-hidden hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:cursor-default"
                disabled={containsActive}
                aria-label={`${section.label} section${shown ? "" : ", folded"}`}
              >
                {shown ? <span aria-hidden className="h-0.5 w-4 rounded-full bg-current" /> : <Ellipsis aria-hidden className="size-4" />}
              </CollapsibleTrigger>
            </TooltipTrigger>
            <TooltipContent side="right" align="center">
              <span className="grid leading-tight">
                <span className="font-medium">{section.label}</span>
                {containsActive ? null : <span className="text-[11px] opacity-70">{shown ? "Click to fold" : "Click to show"}</span>}
              </span>
            </TooltipContent>
          </Tooltip>
        ) : (
          // The full sidebar's label. In the icon-only sidebar shadcn keeps it, invisible,
          // over the marker above, where it would swallow the marker's hover.
          <SidebarGroupLabel asChild>
            <CollapsibleTrigger
              className="mb-1 w-full gap-1 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-sidebar-foreground/70 md:mb-0.5 md:h-7"
              disabled={containsActive}
              aria-label={`${section.label} section`}
            >
              {section.label}
              <ChevronDown
                className={`ml-auto transition-transform duration-200 ${shown ? "" : "-rotate-90"} ${containsActive ? "opacity-40" : ""}`}
              />
            </CollapsibleTrigger>
          </SidebarGroupLabel>
        )}
        <CollapsibleContent>
          <SidebarGroupContent>
            <SidebarMenu className="md:gap-0.5">
              {section.items.map((item) => (
                <NavLeaf key={item.to} item={item} pathname={pathname} tourPath={tourPath} sectionLabel={section.label} />
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
  );
}

function MobileAccountMenu({
  displayName,
  email,
  roles,
  pathname,
  isDemo,
  adminTo,
  onInstall,
  onExitDemo,
}: {
  displayName: string;
  email: string | null;
  roles: string[];
  pathname: string;
  isDemo: boolean;
  adminTo: NavPath | null;
  onInstall: () => void;
  onExitDemo: () => void;
}) {
  const { choice, setChoice } = useThemeChoice();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-9 shrink-0 rounded-full"
          aria-label={`Account menu (${displayName})`}
        >
          <Avatar className="size-7 rounded-md">
            <AvatarFallback className="rounded-md bg-primary text-xs font-medium text-primary-foreground">
              {displayName.slice(0, 2).toUpperCase()}
            </AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end" className="w-60">
        <DropdownMenuLabel className="grid gap-0.5">
          <span className="truncate text-sm font-medium text-foreground">{displayName}</span>
          {email ? <span className="truncate text-xs font-normal text-muted-foreground">{email}</span> : null}
          <span className="truncate text-xs font-normal text-muted-foreground">
            {roles.length > 0 ? roles.join(", ") : "No role"}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/profile">
            <UserRound />
            Profile
          </Link>
        </DropdownMenuItem>
        {adminTo ? (
          <DropdownMenuItem asChild>
            <Link to={adminTo}>
              <Settings />
              Administration
            </Link>
          </DropdownMenuItem>
        ) : null}
        <InstallAppMenuItem onInstall={onInstall} />
        <DropdownMenuItem asChild>
          <Link to="/get-apps">
            <Smartphone />
            Get apps
          </Link>
        </DropdownMenuItem>
        <HelpMenuItem pathname={pathname} />
        <DropdownMenuItem asChild>
          <Link to="/bug-reports" search={pathname.startsWith("/bug-reports") ? {} : { from: pathname }}>
            <Bug />
            Report a bug
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <ThemeMenuGroup choice={choice} setChoice={setChoice} />
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => (isDemo ? onExitDemo() : signOutToSignIn())}>
          <LogOut />
          {isDemo ? "Exit demo" : "Sign out"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserMenu({
  displayName,
  email,
  roles,
  pathname,
  isDemo,
  adminTo,
  onInstall,
  onExitDemo,
}: {
  displayName: string;
  email: string | null;
  roles: string[];
  pathname: string;
  /** The public demo: signing out returns to the marketing home instead of the sign-in page. */
  isDemo: boolean;
  /** Admin landing route when the signed-in user has `admin.access`. */
  adminTo: NavPath | null;
  onInstall: () => void;
  /** Opens the exit feedback dialog. */
  onExitDemo: () => void;
}) {
  const { choice, setChoice } = useThemeChoice();
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" tooltip={displayName} className="group-data-[collapsible=icon]:mx-auto">
              <Avatar className="size-8 rounded-md">
                <AvatarFallback className="rounded-md bg-sidebar-primary text-sidebar-primary-foreground">
                  {displayName.slice(0, 2).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <span className="grid flex-1 text-left leading-tight">
                <span className="truncate text-sm font-medium">{displayName}</span>
                {email ? (
                  <span className="truncate text-xs text-sidebar-foreground/70">{email}</span>
                ) : null}
              </span>
              <ChevronsUpDown className="ml-auto group-data-[collapsible=icon]:hidden" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-60">
            <DropdownMenuLabel className="grid gap-0.5">
              <span className="truncate text-sm font-medium text-foreground">{displayName}</span>
              {email ? (
                <span className="truncate text-xs font-normal text-muted-foreground">{email}</span>
              ) : null}
              <span className="truncate text-xs font-normal text-muted-foreground">
                {roles.length > 0 ? roles.join(", ") : "No role"}
              </span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link to="/profile">
                <UserRound />
                Profile
              </Link>
            </DropdownMenuItem>
            {adminTo ? (
              <DropdownMenuItem asChild>
                <Link to={adminTo}>
                  <Settings />
                  Administration
                </Link>
              </DropdownMenuItem>
            ) : null}
            <InstallAppMenuItem onInstall={onInstall} />
            <DropdownMenuItem asChild>
              <Link to="/get-apps">
                <Smartphone />
                Get apps
              </Link>
            </DropdownMenuItem>
            <HelpMenuItem pathname={pathname} />
            <DropdownMenuItem asChild>
              <Link to="/bug-reports" search={pathname.startsWith("/bug-reports") ? {} : { from: pathname }}>
                <Bug />
                Report a bug
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <ThemeMenuGroup choice={choice} setChoice={setChoice} />
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => (isDemo ? onExitDemo() : signOutToSignIn())}>
              <LogOut />
              {isDemo ? "Exit demo" : "Sign out"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function signOutToSignIn() {
  void signOutAndGo("/sign-in");
}

/** Ends the demo session and goes back to the marketing home, even if sign-out fails. */
function exitDemo() {
  const home = marketingHomeUrl();
  void authClient
    .signOut()
    .catch(() => undefined)
    .finally(() => window.location.assign(home));
}

/** Says this is the shared public demo, with a way out. */
function DemoBanner({ onExit, onTour }: { onExit: () => void; onTour: (() => void) | null }) {
  return (
    <div className="mb-4 flex flex-col gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 sm:flex-row sm:items-center">
      <MonitorPlay className="hidden size-5 shrink-0 text-primary sm:block" aria-hidden />
      <p className="min-w-0 flex-1 text-sm">
        <span className="font-medium">You are in the Nidus demo.</span>{" "}
        <span className="text-muted-foreground">Everyone shares it, and it starts over every night.</span>
      </p>
      <div className="flex shrink-0 gap-2 self-start sm:self-auto">
        {onTour ? (
          <Button size="sm" variant="outline" onClick={onTour}>
            <Compass aria-hidden /> Take the tour
          </Button>
        ) : null}
        <Button size="sm" variant="outline" onClick={onExit}>
          <LogOut aria-hidden /> Exit demo
        </Button>
      </div>
    </div>
  );
}

/**
 * Opens the user guide (nidus.sh/doc, #102) at the page for the current
 * section, in a new tab. The guide lives on the apex, so a company host
 * links there by absolute URL. The menu renders only on the client.
 */
function HelpMenuItem({ pathname }: { pathname: string }) {
  const href =
    typeof window === "undefined"
      ? docsHref({ protocol: "https:", port: "" }, "company", apexFromEnv(), docSlugForAppPath(pathname))
      : docsHref(
          window.location,
          resolveBrowserHost(window.location.host, window.location.search).kind,
          apexFromEnv(),
          docSlugForAppPath(pathname),
        );
  return (
    <DropdownMenuItem asChild>
      <a href={href} target="_blank" rel="noopener">
        <CircleHelp />
        Help &amp; docs
      </a>
    </DropdownMenuItem>
  );
}
