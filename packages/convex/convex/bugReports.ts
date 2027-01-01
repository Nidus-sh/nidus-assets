import { normalizeErrorCode } from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { requireActor } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { sendEmail } from "./lib/email/send";
import { layout, NIDUS_BRAND } from "./lib/email/templates";
import { apexUrl } from "./lib/email/tokens";
import { itamError } from "./lib/errors";
import { discardUploaded, fileUploadUrl, resolveUpload, storedFileUrl } from "./lib/files";
import { consumeRateLimits } from "./lib/rateLimit";
import { signupPolicy } from "./lib/tenets";
import { requireReadyOperator } from "./platform";

/**
 * Bug reports: anyone signed in to a company reports a problem to the Nidus
 * team (platform operators). The report carries the page, the browser, and the
 * reporter's error codes (NX-…) from the last day, so operators can find the
 * exact failure on the Errors page. The reporter sees their own reports and
 * the operator's reply; company admins see every report from the company.
 *
 * Env: ITAM_BUG_REPORT_EMAIL (optional) gets an email for each new report.
 */

type Ctx = QueryCtx | MutationCtx;

export const BUG_TITLE_MIN = 4;
export const BUG_TITLE_MAX = 120;
export const BUG_DETAILS_MAX = 4000;
const EXPECTED_MAX = 1000;
const NOTE_MAX = 1000;
const PER_USER_PER_DAY = 10;
const PER_COMPANY_PER_DAY = 40;
const RECENT_ERRORS_MS = 24 * 60 * 60 * 1000;
const MAX_CODES = 8;
const DAY_MS = 24 * 60 * 60 * 1000;

const status = v.union(v.literal("new"), v.literal("investigating"), v.literal("fixed"), v.literal("closed"));
type Status = Doc<"bugReports">["status"];

const clip = (value: string | undefined | null, max: number) => {
  const text = (value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, " ").trim();
  return text.slice(0, max);
};

/** Error codes this person was shown in the last day, newest first. */
async function recentCodesFor(ctx: Ctx, userId: Id<"users">, now: number) {
  const rows = await ctx.db
    .query("clientErrors")
    .withIndex("by_user_and_created", (q) => q.eq("userId", userId).gt("createdAt", now - RECENT_ERRORS_MS))
    .order("desc")
    .take(MAX_CODES);
  return rows.map((row) => ({ code: row.code, shown: row.shown ?? null, path: row.path ?? null, at: row.lastSeenAt }));
}

function cleanTitle(value: string) {
  const title = value.trim().replace(/\s+/g, " ");
  if (title.length < BUG_TITLE_MIN || title.length > BUG_TITLE_MAX) {
    throw itamError("BAD_REQUEST", `Summary must be ${BUG_TITLE_MIN}–${BUG_TITLE_MAX} characters.`);
  }
  return title;
}

function cleanLong(value: string | undefined, max: number, label: string) {
  const text = (value ?? "").trim();
  if (text.length > max) {
    throw itamError("BAD_REQUEST", `${label} must be ${max} characters or fewer.`);
  }
  return clip(text, max);
}

function cleanCodes(values: string[]) {
  const out: string[] = [];
  for (const value of values) {
    const code = normalizeErrorCode(value);
    if (code && !out.includes(code)) out.push(code);
    if (out.length >= MAX_CODES) break;
  }
  return out;
}

// --- Reporters and company admins ---

/** What the report form shows before sending: the error codes it will attach. */
export const formContext = query({
  args: {},
  returns: v.object({
    recentErrors: v.array(v.object({ code: v.string(), shown: v.union(v.string(), v.null()), path: v.union(v.string(), v.null()), at: v.number() })),
  }),
  handler: async (ctx) => {
    const actor = await requireActor(ctx);
    return { recentErrors: await recentCodesFor(ctx, actor.user._id, Date.now()) };
  },
});

export const submit = mutation({
  args: {
    title: v.string(),
    details: v.string(),
    expected: v.optional(v.string()),
    /** Codes the person typed or ticked; recent codes from the server are added. */
    errorCodes: v.optional(v.array(v.string())),
    includeRecentErrors: v.optional(v.boolean()),
    path: v.optional(v.string()),
    userAgent: v.optional(v.string()),
    /** Signed R2 receipt from a `photo` upload (generateScreenshotUploadUrl). */
    screenshot: v.optional(v.string()),
  },
  returns: v.object({ reportId: v.id("bugReports") }),
  handler: async (ctx, args) => {
    const actor = await requireActor(ctx);
    const title = cleanTitle(args.title);
    const details = cleanLong(args.details, BUG_DETAILS_MAX, "Details");
    if (details.length < 10) {
      throw itamError("BAD_REQUEST", "Tell us what happened in a sentence or two.");
    }
    const expected = cleanLong(args.expected, EXPECTED_MAX, "What you expected");
    const now = Date.now();

    const mine = await ctx.db
      .query("bugReports")
      .withIndex("by_user_and_created", (q) => q.eq("userId", actor.user._id).gt("createdAt", now - DAY_MS))
      .take(PER_USER_PER_DAY);
    const company = await ctx.db
      .query("bugReports")
      .withIndex("by_tenant_and_created", (q) => q.eq("tenantId", actor.company._id).gt("createdAt", now - DAY_MS))
      .take(PER_COMPANY_PER_DAY);
    if (mine.length >= PER_USER_PER_DAY || company.length >= PER_COMPANY_PER_DAY) {
      throw itamError("BAD_REQUEST", "You have sent a lot of reports today. Email support if this one cannot wait.");
    }

    let screenshotKey: string | undefined;
    if (args.screenshot) {
      const file = await resolveUpload(ctx, actor.company._id, args.screenshot, "photo");
      if (!file) {
        throw itamError("BAD_REQUEST", "Upload the screenshot again.");
      }
      if (file.kind !== "r2" || !file.contentType.startsWith("image/")) {
        await discardUploaded(ctx, file);
        throw itamError("BAD_REQUEST", "Screenshots must be images.");
      }
      screenshotKey = file.fileKey;
    }

    const recent = args.includeRecentErrors === false ? [] : (await recentCodesFor(ctx, actor.user._id, now)).map((row) => row.code);
    const errorCodes = cleanCodes([...(args.errorCodes ?? []), ...recent]);
    const path = clip(args.path, 300);
    const userAgent = clip(args.userAgent, 300);

    const reportId = await ctx.db.insert("bugReports", {
      tenantId: actor.company._id,
      userId: actor.user._id,
      title,
      details,
      ...(expected ? { expected } : {}),
      errorCodes,
      ...(path ? { path } : {}),
      ...(userAgent ? { userAgent } : {}),
      ...(screenshotKey ? { screenshotKey } : {}),
      status: "new",
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId: actor.company._id,
      actorUserId: actor.user._id,
      action: "bug_report.created",
      entityTable: "bugReports",
      entityId: reportId,
      afterJson: JSON.stringify({ title, errorCodes }),
    });
    if (process.env.ITAM_BUG_REPORT_EMAIL?.trim()) {
      await ctx.scheduler.runAfter(0, internal.bugReports.notifyOperators, { reportId });
    }
    return { reportId };
  },
});

/** A one-time upload URL for a screenshot. Any signed-in person may report a bug. */
export const generateScreenshotUploadUrl = mutation({
  args: {},
  returns: v.object({ uploadUrl: v.string() }),
  handler: async (ctx) => {
    const actor = await requireActor(ctx);
    const rate = await consumeRateLimits(
      ctx,
      [
        {
          key: `bug-upload:user:${actor.user._id}`,
          windowMs: DAY_MS,
          max: PER_USER_PER_DAY * 2,
          message: "Too many screenshot uploads today. Try submitting the report without another upload.",
        },
        {
          key: `bug-upload:tenant:${actor.company._id}`,
          windowMs: DAY_MS,
          max: PER_COMPANY_PER_DAY * 2,
          message: "Too many screenshot uploads today. Try submitting the report without another upload.",
        },
      ],
      1,
    );
    if (!rate.ok) {
      throw itamError("BAD_REQUEST", rate.message);
    }
    return { uploadUrl: await fileUploadUrl(actor.company._id, "photo") };
  },
});

const companyRow = v.object({
  id: v.id("bugReports"),
  title: v.string(),
  details: v.string(),
  expected: v.union(v.string(), v.null()),
  errorCodes: v.array(v.string()),
  path: v.union(v.string(), v.null()),
  status,
  operatorNote: v.union(v.string(), v.null()),
  screenshotUrl: v.union(v.string(), v.null()),
  reporterName: v.string(),
  mine: v.boolean(),
  createdAt: v.number(),
  updatedAt: v.number(),
});

/** The person's own reports, or (for admins) every report from the company. Newest first. */
export const listForCompany = query({
  args: {},
  returns: v.object({ companyWide: v.boolean(), reports: v.array(companyRow) }),
  handler: async (ctx) => {
    const actor = await requireActor(ctx);
    const companyWide = actor.permissions.includes("admin.access");
    const rows = companyWide
      ? await ctx.db
          .query("bugReports")
          .withIndex("by_tenant_and_created", (q) => q.eq("tenantId", actor.company._id))
          .order("desc")
          .take(100)
      : await ctx.db
          .query("bugReports")
          .withIndex("by_user_and_created", (q) => q.eq("userId", actor.user._id))
          .order("desc")
          .take(100);
    const names = new Map<Id<"users">, string>();
    const reports = [];
    for (const row of rows) {
      if (row.tenantId !== actor.company._id) continue;
      if (!names.has(row.userId)) {
        const user = await ctx.db.get(row.userId);
        names.set(row.userId, user?.displayName ?? "Former user");
      }
      reports.push({
        id: row._id,
        title: row.title,
        details: row.details,
        expected: row.expected ?? null,
        errorCodes: row.errorCodes,
        path: row.path ?? null,
        status: row.status,
        operatorNote: row.operatorNote ?? null,
        screenshotUrl: row.screenshotKey ? await storedFileUrl(ctx, { fileKey: row.screenshotKey }) : null,
        reporterName: names.get(row.userId)!,
        mine: row.userId === actor.user._id,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      });
    }
    return { companyWide, reports };
  },
});

// --- Platform operators ---

export const listForOperator = query({
  args: {},
  returns: v.array(
    v.object({
      id: v.id("bugReports"),
      title: v.string(),
      details: v.string(),
      expected: v.union(v.string(), v.null()),
      errorCodes: v.array(v.string()),
      path: v.union(v.string(), v.null()),
      userAgent: v.union(v.string(), v.null()),
      status,
      operatorNote: v.union(v.string(), v.null()),
      screenshotUrl: v.union(v.string(), v.null()),
      companyName: v.string(),
      companySlug: v.string(),
      reporterName: v.string(),
      reporterEmail: v.union(v.string(), v.null()),
      createdAt: v.number(),
      updatedAt: v.number(),
    }),
  ),
  handler: async (ctx) => {
    await requireReadyOperator(ctx);
    const rows = await ctx.db.query("bugReports").withIndex("by_created").order("desc").take(300);
    const out = [];
    for (const row of rows) {
      const company = await ctx.db.get(row.tenantId);
      const user = await ctx.db.get(row.userId);
      out.push({
        id: row._id,
        title: row.title,
        details: row.details,
        expected: row.expected ?? null,
        errorCodes: row.errorCodes,
        path: row.path ?? null,
        userAgent: row.userAgent ?? null,
        status: row.status,
        operatorNote: row.operatorNote ?? null,
        screenshotUrl: row.screenshotKey ? await storedFileUrl(ctx, { fileKey: row.screenshotKey }) : null,
        companyName: company?.name ?? "Deleted company",
        companySlug: company?.slug ?? "",
        reporterName: user?.displayName ?? "Former user",
        reporterEmail: user?.email ?? null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      });
    }
    return out;
  },
});

export const setStatus = mutation({
  args: {
    reportId: v.id("bugReports"),
    status,
    /** Shown to the reporter and the company's admins. `null` clears it; omitted keeps it. */
    note: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const report = await ctx.db.get(args.reportId);
    if (!report) {
      throw itamError("NOT_FOUND", "That report was not found.");
    }
    const patch: Partial<Doc<"bugReports">> = { status: args.status as Status, updatedAt: Date.now() };
    if (args.note !== undefined) {
      const note = cleanLong(args.note ?? "", NOTE_MAX, "Reply");
      patch.operatorNote = note || undefined;
    }
    await ctx.db.patch(report._id, patch);
    await writeAudit(ctx, {
      actorOperatorId: operator._id,
      action: "bug_report.status_changed",
      entityTable: "bugReports",
      entityId: report._id,
      beforeJson: JSON.stringify({ status: report.status }),
      afterJson: JSON.stringify({ status: args.status, note: "operatorNote" in patch ? (patch.operatorNote ?? null) : (report.operatorNote ?? null) }),
    });
    return null;
  },
});

// --- Operator email ---

export const notifyContext = internalQuery({
  args: { reportId: v.id("bugReports") },
  handler: async (ctx, args) => {
    const report = await ctx.db.get(args.reportId);
    if (!report) return null;
    const company = await ctx.db.get(report.tenantId);
    const user = await ctx.db.get(report.userId);
    const policy = await signupPolicy(ctx);
    return {
      title: report.title,
      details: report.details,
      expected: report.expected ?? null,
      errorCodes: report.errorCodes,
      path: report.path ?? null,
      hasScreenshot: Boolean(report.screenshotKey),
      companyName: company?.name ?? "Unknown company",
      companySlug: company?.slug ?? "",
      reporter: user ? `${user.displayName}${user.email ? ` <${user.email}>` : ""}` : "Unknown",
      consoleUrl: `${apexUrl(policy.apexDomain)}/platform/bug-reports`,
    };
  },
});

export const notifyOperators = internalAction({
  args: { reportId: v.id("bugReports") },
  handler: async (ctx, args) => {
    const to = process.env.ITAM_BUG_REPORT_EMAIL?.trim();
    if (!to) return null;
    const report = await ctx.runQuery(internal.bugReports.notifyContext, args);
    if (!report) return null;
    const facts: Array<[string, string]> = [
      ["Company", `${report.companyName} (${report.companySlug})`],
      ["Reported by", report.reporter],
    ];
    if (report.path) facts.push(["Page", report.path]);
    if (report.errorCodes.length > 0) facts.push(["Error codes", report.errorCodes.join(", ")]);
    if (report.hasScreenshot) facts.push(["Screenshot", "Attached in the console"]);
    const rendered = layout(NIDUS_BRAND, {
      subject: `Bug report: ${report.title}`,
      preheader: `${report.companyName}: ${report.title}`,
      heading: report.title,
      blocks: [
        { kind: "facts", rows: facts },
        { kind: "p", text: report.details },
        ...(report.expected ? [{ kind: "note" as const, text: `Expected: ${report.expected}` }] : []),
        { kind: "button", label: "Open bug reports", href: report.consoleUrl },
      ],
      footer: { reason: "You got this because this address is set as ITAM_BUG_REPORT_EMAIL. Remove it there to stop these emails." },
    });
    const result = await sendEmail({ to, ...rendered, category: "bug_report", idempotencyKey: `bug_report:${args.reportId}` });
    await ctx.runMutation(internal.emails.logEmail, { category: "bug_report", to, result });
    return null;
  },
});
