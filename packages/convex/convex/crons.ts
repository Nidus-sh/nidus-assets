import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.daily("reconcile project and license totals", { hourUTC: 3, minuteUTC: 15 }, internal.rollups.sweep, {});
crons.daily("Entra SaaS discovery", { hourUTC: 5, minuteUTC: 15 }, internal.saas.daily, {});
crons.daily("warranty lookup refresh", { hourUTC: 4, minuteUTC: 15 }, internal.warranty.refreshAll, {});
crons.daily("OS end-of-life catalog sync", { hourUTC: 6, minuteUTC: 15 }, internal.endpointPosture.syncOsLifecycle, {});

crons.interval("discovery hourly sync", { hours: 1 }, internal.discovery.syncAll, {});
crons.interval("ticketing new ticket sync", { hours: 1 }, internal.support.syncAll, {});
crons.interval("directory people sync", { hours: 1 }, internal.directory.syncAll, {});
crons.interval("alert evaluation", { hours: 1 }, internal.alerts.evaluateAll, {});
crons.interval("notification digest", { minutes: 15 }, internal.alerts.digestAll, {});
crons.interval("email link cleanup", { hours: 24 }, internal.emails.pruneTokens, {});
crons.interval("export file cleanup", { hours: 24 }, internal.dataExports.pruneExpired, {});
crons.interval("scheduled reports", { minutes: 15 }, internal.reportSchedules.runDue, {});
crons.interval("scheduled checkouts", { minutes: 15 }, internal.scheduledCheckouts.processDue, {});
crons.interval("error code cleanup", { hours: 24 }, internal.clientErrors.prune, {});
crons.interval("vehicle service reminders", { hours: 24 }, internal.vehicles.remindService, {});
crons.interval("preventive maintenance schedules", { hours: 24 }, internal.preventiveMaintenance.processDueSchedules, {});
crons.interval("prune webhook deliveries", { hours: 24 }, internal.publicApi.pruneDeliveries, {});
crons.interval("prune expired MCP OAuth tokens", { hours: 24 }, internal.mcpOAuth.pruneExpired, {});
crons.interval("rate limit cleanup", { hours: 24 }, internal.mileageRoute.pruneRateLimits, {});
crons.interval("signup request cleanup", { hours: 24 }, internal.signup.pruneRequests, {});
crons.interval("billing usage recount", { hours: 1 }, internal.billing.refreshAllUsage, {});
crons.interval("billing grant expiry and reminders", { hours: 1 }, internal.billing.processGrants, {});
crons.interval("billing trial end and reminders", { hours: 1 }, internal.stripe.processTrials, {});
crons.interval("stripe reconcile and tax exempt expiry", { hours: 24 }, internal.stripe.dailyPass, {});
crons.interval("github desktop releases sync", { minutes: 15 }, internal.appDownloads.syncGitHubReleases, {});
// 08:00 UTC, 3–4 am in New York: the public demo starts over (demo.ts).
crons.cron("demo company reset", "0 8 * * *", internal.demo.reset, {});

export default crons;
