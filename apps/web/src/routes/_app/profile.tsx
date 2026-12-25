import { api } from "@itam/convex/api";
import { createFileRoute, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { Bell, Settings, Shield, SlidersHorizontal, User } from "lucide-react";
import { useMyAccess } from "~/components/access-gate";
import {
  ActivitySection,
  PasskeysSection,
  PasswordSection,
  ProfileSection,
  SessionsSection,
  TwoStepSection,
} from "~/components/account-settings";
import { DashboardCardsEditor } from "~/components/dashboard-cards-editor";
import { PageSkeleton } from "~/components/loading";
import { MyColorsForm } from "~/components/my-colors-form";
import { NotificationPreferences } from "~/components/notification-preferences";
import { Page } from "~/components/page-kit";
import { SettingsSection } from "~/components/settings-section";
import { SettingsShell, type SettingsNavGroup, type SettingsNavItem } from "~/components/settings-shell";
import { useMyColors } from "~/lib/my-colors";
import { adminLandingPath } from "~/lib/navigation";

export const Route = createFileRoute("/_app/profile")({
  head: () => ({ meta: [{ title: "Settings · Nidus" }] }),
  component: ProfilePage,
});

type ProfileSectionId = "profile" | "preferences" | "notifications" | "security";

/** The section lives in the URL hash so links like /profile#dashboard open the right place. */
const HASH_TO_SECTION: Record<string, ProfileSectionId> = {
  profile: "profile",
  preferences: "preferences",
  colors: "preferences",
  dashboard: "preferences",
  notifications: "notifications",
  digest: "notifications",
  security: "security",
  password: "security",
  "two-step": "security",
  passkeys: "security",
  sessions: "security",
  activity: "security",
};

const SECTION_META: Record<ProfileSectionId, { title: string; description: string }> = {
  profile: {
    title: "Profile",
    description: "Your display name, email address, and roles in this company.",
  },
  preferences: {
    title: "Preferences",
    description: "Personal colors and which sections appear on your dashboard.",
  },
  notifications: {
    title: "Notifications",
    description: "Choose which alerts reach you in the app, by email, or in a daily digest.",
  },
  security: {
    title: "Security & sessions",
    description: "Manage how you sign in, active sessions, and recent sign-in activity.",
  },
};

function ProfilePage() {
  const access = useMyAccess();
  const security = useQuery(api.account.getMySecurity, {});
  const myColors = useMyColors();
  const navigate = useNavigate();
  const hash = useRouterState({ select: (state) => state.location.hash });

  if (!access?.user || security === undefined) {
    return (
      <Page narrow>
        <PageSkeleton variant="settings" label="Loading settings…" />
      </Page>
    );
  }

  const activeSection: ProfileSectionId = HASH_TO_SECTION[hash] ?? "profile";
  const isAdmin = access.permissions.includes("admin.access");
  const adminTo = adminLandingPath(access.company?.ssoAddonEnabled);

  const navGroups: SettingsNavGroup[] = [
    {
      label: "Personal",
      items: [
        { id: "profile", label: "Profile", icon: User },
        { id: "preferences", label: "Preferences", icon: SlidersHorizontal },
        { id: "notifications", label: "Notifications", icon: Bell },
        { id: "security", label: "Security & sessions", icon: Shield },
      ],
    },
  ];

  const footerItems: SettingsNavItem[] = isAdmin
    ? [
        {
          id: "admin",
          label: "Administration",
          icon: Settings,
          to: adminTo,
          active: false,
        },
      ]
    : [];

  return (
    <SettingsShell
      ariaLabel="Personal settings"
      groups={navGroups}
      footerItems={footerItems}
      activeId={activeSection}
      onSelectId={(next) => {
        if (next === "admin") {
          void navigate({ to: adminTo });
          return;
        }
        void navigate({ to: "/profile", hash: next, replace: true });
      }}
      header={SECTION_META[activeSection]}
    >
      <div className="flex max-w-4xl flex-col gap-6">
        {activeSection === "profile" ? (
          <ProfileSection
            displayName={access.user.displayName}
            email={security.email ?? access.user.email}
            roles={access.roles.map((role) => role.name)}
            companyName={access.company?.name ?? null}
            customName={access.user.customName}
            directoryDisplayName={access.user.directoryDisplayName}
          />
        ) : null}

        {activeSection === "preferences" ? (
          <>
            <SettingsSection
              id="dashboard"
              flush
              title="Dashboard"
              description={<>Choose which sections appear on your dashboard in {access.company?.name ?? "this company"}.</>}
            >
              <DashboardCardsEditor />
            </SettingsSection>

            {myColors ? (
              <SettingsSection
                id="colors"
                card
                title="My colors"
                description="Only you see these colors, on every device you sign in on. Leave blank to follow company branding."
              >
                <MyColorsForm {...myColors} />
              </SettingsSection>
            ) : null}
          </>
        ) : null}

        {activeSection === "notifications" ? <NotificationPreferences /> : null}

        {activeSection === "security" ? (
          <>
            {security.passwordUser ? (
              <>
                <PasswordSection email={security.email} passwordSetAt={security.passwordSetAt} emailVerifiedAt={security.emailVerifiedAt} />
                <TwoStepSection enabledAt={security.totpEnabledAt} recoveryCodesLeft={security.recoveryCodesLeft} />
                <PasskeysSection passkeys={security.passkeys} />
              </>
            ) : (
              <SettingsSection card title="Sign-in and security" description="Password, two-step verification, and passkeys.">
                <p className="text-sm text-muted-foreground">
                  {access.company?.ssoAddonEnabled
                    ? "Your company signs in with Microsoft. Change your password and verification methods in your Microsoft account."
                    : "Your account does not sign in with a Nidus password. Ask a company admin to set a password for you if you need one."}
                </p>
              </SettingsSection>
            )}
            <SessionsSection />
            <ActivitySection />
          </>
        ) : null}
      </div>
    </SettingsShell>
  );
}
