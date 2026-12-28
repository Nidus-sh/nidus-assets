import { FormScreen, Message, NavRow, RouteError, Section } from "~/components/ui";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { ScreenOptions, useIsSelected, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary };

/** Company administration (`admin.access`). Platform-operator tools stay on the web. */
export default function AdminScreen() {
  const { can } = useSession();
  const router = useListRouter();
  const isSelected = useIsSelected();
  if (!can("admin.access")) {
    return (
      <>
        <ScreenOptions options={{ title: "Admin" }} />
        <Message icon="lock" title="Admin access required" message="Only company administrators can open this section." />
      </>
    );
  }
  return (
    <>
      <ScreenOptions options={{ title: "Admin" }} />
      <FormScreen>
        <Section title="People and access">
          <NavRow icon="people" title="Users" onPress={() => router.push(routes.adminPage("users"))} selected={isSelected(routes.adminPage("users"))} />
          <NavRow icon="groups" title="Entra groups" onPress={() => router.push(routes.adminPage("groups"))} selected={isSelected(routes.adminPage("groups"))} />
          <NavRow icon="sync" title="Directory sync" onPress={() => router.push(routes.adminPage("directory"))} selected={isSelected(routes.adminPage("directory"))} />
          <NavRow icon="key" title="Owner recovery" onPress={() => router.push(routes.adminPage("owner-recovery"))} selected={isSelected(routes.adminPage("owner-recovery"))} />
        </Section>
        <Section title="Company">
          <NavRow icon="palette" title="Branding" onPress={() => router.push(routes.adminPage("branding"))} selected={isSelected(routes.adminPage("branding"))} />
          <NavRow icon="mail" title="Templates" onPress={() => router.push(routes.adminPage("templates"))} selected={isSelected(routes.adminPage("templates"))} />
          <NavRow icon="bell" title="Alerts" onPress={() => router.push(routes.adminPage("alerts"))} selected={isSelected(routes.adminPage("alerts"))} />
          <NavRow icon="history" title="Audit log" onPress={() => router.push(routes.adminPage("audit"))} selected={isSelected(routes.adminPage("audit"))} />
        </Section>
        <Section title="Connections">
          <NavRow icon="bank" title="Microsoft Entra" onPress={() => router.push(routes.adminPage("entra"))} selected={isSelected(routes.adminPage("entra"))} />
          <NavRow icon="discovery" title="Device sources and ticketing" onPress={() => router.push(routes.adminPage("integrations"))} selected={isSelected(routes.adminPage("integrations"))} />
          <NavRow icon="sparkles" title="AI" onPress={() => router.push(routes.adminPage("ai"))} selected={isSelected(routes.adminPage("ai"))} />
        </Section>
        <Section>
          <NavRow icon="idea" title="Feature requests" onPress={() => router.push(routes.adminPage("feature-requests"))} selected={isSelected(routes.adminPage("feature-requests"))} />
        </Section>
      </FormScreen>
    </>
  );
}
