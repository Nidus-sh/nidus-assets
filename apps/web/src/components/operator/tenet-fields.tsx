import type { PlatformTenets } from "@itam/shared";
import type { ReactNode } from "react";
import { CheckField } from "~/components/check-field";
import { OptionSelect } from "~/components/option-select";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";

export function TenetFields({
  value,
  onChange,
  includeSignup,
  idPrefix,
}: {
  value: PlatformTenets;
  onChange: (next: PlatformTenets) => void;
  includeSignup: boolean;
  idPrefix: string;
}) {
  function patch<K extends keyof PlatformTenets>(section: K, next: PlatformTenets[K]) {
    onChange({ ...value, [section]: next });
  }

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <TenetCard title="Discovery">
        <CheckField
          id={`${idPrefix}-tenet-approval`}
          label="Require human approval before an asset is created or linked"
          checked={value.discovery.requireHumanApproval}
          onCheckedChange={(requireHumanApproval) => patch("discovery", { ...value.discovery, requireHumanApproval })}
        />
        <CheckField
          id={`${idPrefix}-tenet-absence`}
          label="Never auto-retire or archive when a source disappears"
          checked={value.discovery.neverAutoRetireOnAbsence}
          onCheckedChange={(neverAutoRetireOnAbsence) =>
            patch("discovery", { ...value.discovery, neverAutoRetireOnAbsence })
          }
        />
      </TenetCard>
      <TenetCard title="Ticketing">
        <NumberField
          id={`${idPrefix}-window-days`}
          label="Window days"
          value={value.freshdesk.windowDays}
          onChange={(windowDays) => patch("freshdesk", { ...value.freshdesk, windowDays })}
        />
        <NumberField
          id={`${idPrefix}-qualifying-count`}
          label="Qualifying count"
          value={value.freshdesk.qualifyingCount}
          onChange={(qualifyingCount) => patch("freshdesk", { ...value.freshdesk, qualifyingCount })}
        />
        <NumberField
          id={`${idPrefix}-recurring`}
          label="Recurring signal threshold (0 off)"
          value={value.freshdesk.recurringThreshold}
          onChange={(recurringThreshold) => patch("freshdesk", { ...value.freshdesk, recurringThreshold })}
        />
        <CheckField
          id={`${idPrefix}-tenet-reviews`}
          label="Reviews never auto-retire or archive"
          checked={value.freshdesk.reviewsNeverAutoRetire}
          onCheckedChange={(reviewsNeverAutoRetire) => patch("freshdesk", { ...value.freshdesk, reviewsNeverAutoRetire })}
        />
      </TenetCard>
      <TenetCard title="Custody">
        <CheckField
          id={`${idPrefix}-tenet-ack`}
          label="Acknowledgment required"
          checked={value.custody.acknowledgmentRequired}
          onCheckedChange={(acknowledgmentRequired) => patch("custody", { ...value.custody, acknowledgmentRequired })}
        />
        <CheckField
          id={`${idPrefix}-tenet-intune`}
          label="Intune primary user is a suggestion only"
          checked={value.custody.intunePrimaryUserSuggestionOnly}
          onCheckedChange={(intunePrimaryUserSuggestionOnly) =>
            patch("custody", { ...value.custody, intunePrimaryUserSuggestionOnly })
          }
        />
      </TenetCard>
      <TenetCard title="Operations">
        <CheckField
          id={`${idPrefix}-tenet-counts`}
          label="Count sync never auto-creates assets, stock, or locations"
          checked={value.operations.countSyncNeverAutoCreates}
          onCheckedChange={(countSyncNeverAutoCreates) =>
            patch("operations", { ...value.operations, countSyncNeverAutoCreates })
          }
        />
        <CheckField
          id={`${idPrefix}-tenet-adjust`}
          label="Stock adjustments need approval"
          checked={value.operations.adjustmentsNeedApproval}
          onCheckedChange={(adjustmentsNeedApproval) =>
            patch("operations", { ...value.operations, adjustmentsNeedApproval })
          }
        />
      </TenetCard>
      <TenetCard title="Catalog">
        <CheckField
          id={`${idPrefix}-tenet-archive`}
          label="Soft archive only"
          checked={value.catalog.softArchiveOnly}
          onCheckedChange={(softArchiveOnly) => patch("catalog", { ...value.catalog, softArchiveOnly })}
        />
        <CheckField
          id={`${idPrefix}-tenet-serial`}
          label="Serial number optional"
          checked={value.catalog.serialOptional}
          onCheckedChange={(serialOptional) => patch("catalog", { ...value.catalog, serialOptional })}
        />
        <CheckField
          id={`${idPrefix}-tenet-tag`}
          label="Asset tag unique per company"
          checked
          disabled
          onCheckedChange={() => undefined}
        />
        <p className="text-xs text-muted-foreground">This stays on. Lookups use the tag as the business key.</p>
      </TenetCard>
      <TenetCard title="Notifications">
        <NumberField
          id={`${idPrefix}-quiet-start`}
          label="Quiet hours start (UTC)"
          value={value.notifications.quietHourStartUtc}
          onChange={(quietHourStartUtc) => patch("notifications", { ...value.notifications, quietHourStartUtc })}
        />
        <NumberField
          id={`${idPrefix}-quiet-end`}
          label="Quiet hours end (UTC)"
          value={value.notifications.quietHourEndUtc}
          onChange={(quietHourEndUtc) => patch("notifications", { ...value.notifications, quietHourEndUtc })}
        />
        <NumberField
          id={`${idPrefix}-digest-hour`}
          label="Digest hour (UTC)"
          value={value.notifications.digestHourUtc}
          onChange={(digestHourUtc) => patch("notifications", { ...value.notifications, digestHourUtc })}
        />
        <NumberField
          id={`${idPrefix}-digest-minute`}
          label="Digest minute (UTC)"
          value={value.notifications.digestMinuteUtc}
          onChange={(digestMinuteUtc) => patch("notifications", { ...value.notifications, digestMinuteUtc })}
        />
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-ack-hours`}>Acknowledgment reminders (hours, comma separated)</FieldLabel>
          <Input
            id={`${idPrefix}-ack-hours`}
            value={value.notifications.ackReminderHours.join(", ")}
            onChange={(event) => {
              const ackReminderHours = event.target.value
                .split(",")
                .map((part) => Number(part.trim()))
                .filter((part) => Number.isInteger(part));
              patch("notifications", { ...value.notifications, ackReminderHours });
            }}
          />
        </Field>
      </TenetCard>
      {includeSignup ? (
        <TenetCard title="Signup">
          <Field>
            <FieldLabel htmlFor={`${idPrefix}-signup`}>Public self-serve</FieldLabel>
            <OptionSelect
              id={`${idPrefix}-signup`}
              value={value.signup.publicEnabled === null ? "inherit" : value.signup.publicEnabled ? "on" : "off"}
              onValueChange={(next) => {
                const publicEnabled = next === "inherit" ? null : next === "on";
                patch("signup", { ...value.signup, publicEnabled });
              }}
              options={[
                { value: "inherit", label: "Follow ITAM_SIGNUP_ENABLED / first company" },
                { value: "on", label: "Open" },
                { value: "off", label: "Closed" },
              ]}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${idPrefix}-apex`}>Apex domain</FieldLabel>
            <Input
              id={`${idPrefix}-apex`}
              value={value.signup.apexDomain}
              placeholder="nidus.sh"
              onChange={(event) => patch("signup", { ...value.signup, apexDomain: event.target.value })}
            />
          </Field>
          <p className="text-xs text-muted-foreground">
            Leave the apex empty to use ITAM_APEX_DOMAIN, then nidus.sh. Local company hosts use nidus.localhost. Set VITE_APEX_DOMAIN to the same value on the web app.
          </p>
        </TenetCard>
      ) : null}
      {includeSignup ? (
        <TenetCard title="Billing">
          <CheckField
            id={`${idPrefix}-appstore`}
            label="In-app purchase in the iOS and Mac app"
            checked={value.billing.appStoreEnabled}
            onCheckedChange={(appStoreEnabled) => patch("billing", { ...value.billing, appStoreEnabled })}
          />
          <p className="text-xs text-muted-foreground">
            Off: the app sends people to the web to choose a plan, and no new App Store purchase can start. Plans already bought in the app keep renewing and syncing from Apple. Needs the APPSTORE_* env on Convex and the products in App Store Connect.
          </p>
        </TenetCard>
      ) : null}
    </div>
  );
}

function TenetCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">{children}</CardContent>
    </Card>
  );
}

function NumberField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input id={id} type="number" value={value} onChange={(event) => onChange(Number(event.target.value))} />
    </Field>
  );
}
