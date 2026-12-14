import { useMyAccess } from "~/components/access-gate";
import { Link, useRouterState } from "@tanstack/react-router";
import { adminLandingPath, adminSectionsForSso } from "~/lib/navigation";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "~/components/ui/breadcrumb";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";

export function AdminSectionNav() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const access = useMyAccess();
  const ssoAddonEnabled = access?.company?.ssoAddonEnabled;
  const sections = adminSectionsForSso(ssoAddonEnabled);
  const current =
    sections.find((section) => pathname === section.to || pathname.startsWith(`${section.to}/`)) ??
    sections[0];

  return (
    <div className="flex flex-col gap-3">
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <Link to={adminLandingPath(ssoAddonEnabled)}>Administration</Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{current.sectionLabel}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <Tabs value={current.to}>
        <TabsList className="h-auto! w-full flex-wrap justify-start gap-1">
          {sections.map((section) => (
            <TabsTrigger key={section.to} value={section.to} asChild className="h-8 flex-none px-3 pointer-coarse:h-11">
              <Link to={section.to} aria-current={pathname === section.to ? "page" : undefined}>
                {section.sectionLabel}
              </Link>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </div>
  );
}
