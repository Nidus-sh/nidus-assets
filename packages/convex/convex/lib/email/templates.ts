import {
  DEFAULT_ACCENT_COLOR,
  DEFAULT_HANDOFF_TEMPLATES,
  DEFAULT_PRIMARY_COLOR,
  formatHandoffDate,
  normalizeHexColor,
  PRODUCT_NAME,
  renderHandoffText,
  splitHandoffParagraphs,
  type EmailHandoffTemplateFields,
  type HandoffTemplateValues,
} from "@itam/shared";

/** Who the message is from: a company (white-label) or Nidus itself (operators, apex). */
export type EmailBrand = {
  name: string;
  primaryColor: string;
  accentColor: string;
  /** Absolute https URL of a raster logo (PNG/JPEG/GIF/WebP). Mail clients drop SVG. */
  logoUrl?: string | null;
  /** Optional fill behind the logo tile, `#rrggbb`. */
  logoBackground?: string | null;
};

/**
 * The Nidus mark, served by the prod web app. A fixed prod URL (not the
 * deployment's apex) so dev and preview mail still shows the mark.
 */
export const NIDUS_EMAIL_LOGO_URL = "https://nidus.sh/android-chrome-192.png";

export const NIDUS_BRAND: EmailBrand = {
  name: PRODUCT_NAME,
  primaryColor: DEFAULT_PRIMARY_COLOR,
  accentColor: DEFAULT_ACCENT_COLOR,
  logoUrl: NIDUS_EMAIL_LOGO_URL,
};

function safeLogoUrl(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export type RenderedEmail = { subject: string; html: string; text: string };

export function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function luminance(hex: string) {
  const value = hex.replace("#", "");
  const channel = (offset: number) => {
    const c = Number.parseInt(value.slice(offset, offset + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

/** White or near-black text, whichever reads better on the fill. */
function textOn(fill: string) {
  const l = luminance(fill);
  return (1.05) / (l + 0.05) >= (l + 0.05) / (0.0116 + 0.05) ? "#ffffff" : "#18181b";
}

function safeColor(value: string, fallback: string) {
  return normalizeHexColor(value) ?? fallback;
}

type Block =
  | { kind: "p"; text: string }
  | { kind: "button"; label: string; href: string }
  | { kind: "code"; label: string; value: string }
  | { kind: "facts"; rows: Array<[string, string]> }
  | { kind: "note"; text: string };

/**
 * The small print under the card: why the person got this email and, for
 * mail they can turn off (alerts, the digest, billing reminders), a way out.
 * Account and security mail has a `reason` only.
 */
export type EmailFooter = {
  reason?: string;
  /** The web page that confirms the unsubscribe (and offers undo). */
  unsubscribeUrl?: string | null;
  /** Profile → Notifications. */
  manageUrl?: string | null;
};

const INK = "#18181b";
const BODY = "#3f3f46";
const MUTED = "#71717a";
const LINE = "#e4e4e7";
const PAGE = "#f4f4f5";
const FONT = "'Source Sans 3','Segoe UI',-apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif";
const MONO = "'IBM Plex Mono',ui-monospace,Menlo,Consolas,monospace";

function renderBlock(block: Block, colors: { button: string; onButton: string; link: string }) {
  switch (block.kind) {
    case "p":
      return `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:${BODY}">${escapeHtml(block.text)}</p>`;
    case "note":
      return (
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px"><tr>` +
        `<td style="background:#fafafa;border:1px solid ${LINE};border-radius:10px;padding:12px 16px;font-size:13px;line-height:1.55;color:#52525b">${escapeHtml(block.text)}</td>` +
        `</tr></table>`
      );
    case "button":
      return (
        `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 12px"><tr>` +
        `<td style="border-radius:10px;background:${colors.button}">` +
        `<a href="${escapeHtml(block.href)}" style="display:inline-block;padding:13px 26px;font-family:${FONT};font-size:15px;font-weight:600;line-height:1.2;color:${colors.onButton};text-decoration:none;border-radius:10px">${escapeHtml(block.label)}</a>` +
        `</td></tr></table>` +
        `<p style="margin:0 0 20px;font-size:12px;line-height:1.5;color:${MUTED};word-break:break-all">Button not working? Paste this link into your browser:<br><a href="${escapeHtml(block.href)}" style="color:${colors.link};text-decoration:underline">${escapeHtml(block.href)}</a></p>`
      );
    case "code":
      return (
        `<p style="margin:0 0 6px;font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:${MUTED}">${escapeHtml(block.label)}</p>` +
        `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 20px"><tr>` +
        `<td style="font-family:${MONO};font-size:20px;letter-spacing:.08em;color:${INK};background:${PAGE};border:1px solid ${LINE};border-radius:10px;padding:12px 18px">${escapeHtml(block.value)}</td>` +
        `</tr></table>`
      );
    case "facts": {
      const rows = block.rows
        .map(
          ([label, value], index) =>
            `<tr>` +
            `<td style="padding:10px 16px;${index > 0 ? `border-top:1px solid ${LINE};` : ""}font-size:13px;line-height:1.4;color:${MUTED};vertical-align:top;width:34%">${escapeHtml(label)}</td>` +
            `<td style="padding:10px 16px 10px 0;${index > 0 ? `border-top:1px solid ${LINE};` : ""}font-size:14px;line-height:1.4;color:${INK};font-weight:500;vertical-align:top;word-break:break-word">${escapeHtml(value)}</td>` +
            `</tr>`,
        )
        .join("");
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;border:1px solid ${LINE};border-radius:10px;border-collapse:separate">${rows}</table>`;
    }
  }
}

function blockText(block: Block): string[] {
  switch (block.kind) {
    case "p":
    case "note":
      return [block.text, ""];
    case "button":
      return [`${block.label}: ${block.href}`, ""];
    case "code":
      return [`${block.label}: ${block.value}`, ""];
    case "facts":
      return [...block.rows.map(([label, value]) => `${label}: ${value}`), ""];
  }
}

/**
 * One table-based layout that renders in Outlook, Gmail and Apple Mail, plus
 * a plain-text twin. Every dynamic value is escaped here.
 */
export function layout(
  brand: EmailBrand,
  input: { subject: string; preheader: string; heading: string; blocks: Block[]; footer?: EmailFooter },
): RenderedEmail {
  const primary = safeColor(brand.primaryColor, DEFAULT_PRIMARY_COLOR);
  const accent = safeColor(brand.accentColor, DEFAULT_ACCENT_COLOR);
  const button = luminance(accent) > 0.6 || luminance(accent) < 0.02 ? primary : accent;
  const colors = { button, onButton: textOn(button), link: luminance(primary) > 0.5 ? INK : primary };
  const sentBy = brand.name === PRODUCT_NAME ? `Sent by ${PRODUCT_NAME}.` : `Sent by ${PRODUCT_NAME} for ${brand.name}.`;
  const footer = input.footer ?? {};

  const text: string[] = [input.heading, ""];
  for (const block of input.blocks) text.push(...blockText(block));
  text.push("—");
  if (footer.reason) text.push(footer.reason);
  if (footer.manageUrl) text.push(`Notification settings: ${footer.manageUrl}`);
  if (footer.unsubscribeUrl) text.push(`Unsubscribe: ${footer.unsubscribeUrl}`);
  text.push(sentBy);

  const logoUrl = safeLogoUrl(brand.logoUrl);
  const logoFill = brand.logoBackground ? normalizeHexColor(brand.logoBackground) : null;
  const name = `<span style="font-size:16px;font-weight:700;line-height:1.2;color:${INK}">${escapeHtml(brand.name)}</span>`;
  const header = logoUrl
    ? `<table role="presentation" cellpadding="0" cellspacing="0"><tr>` +
      `<td style="padding-right:10px;vertical-align:middle"><img src="${escapeHtml(logoUrl)}" width="36" height="36" alt="" style="display:block;width:36px;height:36px;border:0;border-radius:9px;object-fit:contain${logoFill ? `;background:${logoFill}` : ""}"></td>` +
      `<td style="vertical-align:middle">${name}</td></tr></table>`
    : name;

  const links: string[] = [];
  if (footer.manageUrl) {
    links.push(`<a href="${escapeHtml(footer.manageUrl)}" style="color:${MUTED};text-decoration:underline">Notification settings</a>`);
  }
  if (footer.unsubscribeUrl) {
    links.push(`<a href="${escapeHtml(footer.unsubscribeUrl)}" style="color:${MUTED};text-decoration:underline">Unsubscribe</a>`);
  }
  const small = [
    footer.reason ? `<p style="margin:0 0 8px">${escapeHtml(footer.reason)}</p>` : "",
    links.length ? `<p style="margin:0 0 8px">${links.join(`&nbsp;&nbsp;·&nbsp;&nbsp;`)}</p>` : "",
    `<p style="margin:0">${escapeHtml(sentBy)}</p>`,
  ].join("");

  // Filler after the preheader keeps the body's first words out of the inbox preview.
  const filler = "&#847;&zwnj;&nbsp;".repeat(40);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light"><title>${escapeHtml(input.subject)}</title></head>
<body style="margin:0;padding:0;background:${PAGE};font-family:${FONT};-webkit-font-smoothing:antialiased">
<div style="display:none!important;visibility:hidden;opacity:0;height:0;width:0;max-height:0;overflow:hidden;mso-hide:all">${escapeHtml(input.preheader)}${filler}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PAGE}"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid ${LINE};border-radius:16px;border-collapse:separate;overflow:hidden">
<tr><td style="height:4px;line-height:4px;font-size:0;background:${primary}">&nbsp;</td></tr>
<tr><td style="padding:24px 32px 0">${header}</td></tr>
<tr><td style="padding:20px 32px 0"><div style="height:1px;line-height:1px;font-size:0;background:${LINE}">&nbsp;</div></td></tr>
<tr><td style="padding:24px 32px 16px">
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;font-weight:700;color:${INK}">${escapeHtml(input.heading)}</h1>
${input.blocks.map((block) => renderBlock(block, colors)).join("\n")}
</td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px"><tr>
<td style="padding:20px 32px 8px;font-size:12px;line-height:1.55;color:${MUTED};text-align:center">${small}</td>
</tr></table>
</td></tr></table></body></html>`;
  return { subject: input.subject, html, text: text.join("\n") };
}

function minutes(ms: number) {
  const m = Math.round(ms / 60_000);
  if (m >= 60 * 24) {
    const d = Math.round(m / (60 * 24));
    return `${d} day${d === 1 ? "" : "s"}`;
  }
  if (m >= 60) {
    const h = Math.round(m / 60);
    return `${h} hour${h === 1 ? "" : "s"}`;
  }
  return `${m} minutes`;
}

export function passwordResetEmail(brand: EmailBrand, input: { link: string; ttlMs: number; audience: "company" | "operator" }) {
  const where = input.audience === "operator" ? `your ${PRODUCT_NAME} operator account` : `your ${brand.name} account`;
  return layout(brand, {
    subject: `Reset your ${input.audience === "operator" ? `${PRODUCT_NAME} operator` : brand.name} password`,
    preheader: `Choose a new password. The link expires in ${minutes(input.ttlMs)}.`,
    heading: "Reset your password",
    blocks: [
      { kind: "p", text: `Someone asked to reset the password for ${where}. If it was you, choose a new password with the button below.` },
      { kind: "button", label: "Choose a new password", href: input.link },
      { kind: "note", text: `The link works once and expires in ${minutes(input.ttlMs)}. Two-step verification, if you use it, is still required when you sign in.` },
      { kind: "note", text: "If you did not ask for this, ignore this email. Your password stays the same." },
    ],
    footer: { reason: "You got this because someone asked to reset the password for this address. Account emails like this one are always sent." },
  });
}

export function inviteEmail(brand: EmailBrand, input: { link: string; ttlMs: number; audience: "company" | "operator" | "owner"; invitedBy: string | null; signInUrl: string | null }) {
  const heading =
    input.audience === "operator"
      ? `You're invited to operate ${PRODUCT_NAME}`
      : input.audience === "owner"
        ? `Your ${brand.name} workspace is ready`
        : `You're invited to ${brand.name}`;
  const opening =
    input.audience === "operator"
      ? `${input.invitedBy ?? "A platform operator"} added you as a ${PRODUCT_NAME} platform operator.`
      : input.audience === "owner"
        ? `A ${PRODUCT_NAME} workspace was created for ${brand.name}, and you are its owner.`
        : `${input.invitedBy ?? "An administrator"} added you to ${brand.name} on ${PRODUCT_NAME}, the IT asset and inventory system.`;
  const blocks: Block[] = [
    { kind: "p", text: opening },
    { kind: "p", text: "Set your password to finish setting up your account." },
    { kind: "button", label: "Set your password", href: input.link },
    { kind: "note", text: `The link works once and expires in ${minutes(input.ttlMs)}. Ask whoever invited you for a new one if it runs out.` },
  ];
  if (input.audience === "operator") {
    blocks.push({ kind: "note", text: "After you set a password you will add an authenticator app or a passkey before the console opens." });
  }
  if (input.signInUrl) {
    blocks.push({ kind: "facts", rows: [["Sign in at", input.signInUrl]] });
  }
  return layout(brand, {
    subject: heading,
    preheader: "Set your password to get started.",
    heading,
    blocks,
    footer: { reason: `You got this because someone added this address to ${input.audience === "operator" ? PRODUCT_NAME : brand.name}.` },
  });
}

export function verifyEmailEmail(brand: EmailBrand, input: { link: string; ttlMs: number }) {
  return layout(brand, {
    subject: `Confirm your email for ${brand.name}`,
    preheader: "Confirm this address so it can receive password resets.",
    heading: "Confirm your email address",
    blocks: [
      { kind: "p", text: `Confirm this is your address for ${brand.name}. Password reset links are only sent to confirmed addresses.` },
      { kind: "button", label: "Confirm email", href: input.link },
      { kind: "note", text: `The link expires in ${minutes(input.ttlMs)}. If you did not ask for this, ignore this email.` },
    ],
    footer: { reason: "You got this because this address was added to an account. Account emails like this one are always sent." },
  });
}

/** Self-service signup (#99): the company is created when this link is used. */
export function signupConfirmEmail(brand: EmailBrand, input: { link: string; ttlMs: number; companyName: string; companyUrl: string; trial: boolean }) {
  return layout(brand, {
    subject: `Confirm your email to create ${input.companyName} on ${PRODUCT_NAME}`,
    preheader: "One click and your workspace is ready.",
    heading: "Confirm your email",
    blocks: [
      { kind: "p", text: `Confirm this address to create ${input.companyName} on ${PRODUCT_NAME}. You will be signed in as its owner.` },
      { kind: "button", label: "Confirm and open my workspace", href: input.link },
      { kind: "facts", rows: [["Workspace", input.companyUrl], ...(input.trial ? ([["Plan", "Business, 14-day free trial, no card"]] as Array<[string, string]>) : [])] },
      { kind: "note", text: `The link works once and expires in ${minutes(input.ttlMs)}. Until then the subdomain is not reserved.` },
      { kind: "note", text: "If you did not sign up, ignore this email and nothing is created." },
    ],
    footer: { reason: `You got this because someone started a ${PRODUCT_NAME} signup with this address. Account emails like this one are always sent.` },
  });
}

export type SecurityEvent =
  | "password_changed"
  | "password_reset"
  | "password_reset_by_admin"
  | "two_step_enabled"
  | "two_step_disabled"
  | "recovery_codes_regenerated"
  | "passkey_added"
  | "passkey_removed"
  | "email_verified";

const SECURITY_COPY: Record<SecurityEvent, { subject: string; line: string }> = {
  password_changed: { subject: "Your password was changed", line: "The password for your account was changed." },
  password_reset: { subject: "Your password was reset", line: "Your password was reset with an emailed link, and your other sessions were signed out." },
  password_reset_by_admin: { subject: "An administrator reset your password", line: "An administrator set a new password for your account. Two-step verification was turned off; you can turn it on again from your profile." },
  two_step_enabled: { subject: "Two-step verification is on", line: "Two-step verification was turned on for your account." },
  two_step_disabled: { subject: "Two-step verification was turned off", line: "Two-step verification was turned off for your account." },
  recovery_codes_regenerated: { subject: "New recovery codes were created", line: "New two-step recovery codes were created. The old ones no longer work." },
  passkey_added: { subject: "A passkey was added", line: "A new passkey was added to your account." },
  passkey_removed: { subject: "A passkey was removed", line: "A passkey was removed from your account." },
  email_verified: { subject: "Your email is confirmed", line: "This email address is now confirmed and can receive password reset links." },
};

export function securityNoticeEmail(brand: EmailBrand, input: { event: SecurityEvent; detail: string | null; occurredAt: number; manageUrl: string | null }) {
  const copy = SECURITY_COPY[input.event];
  const rows: Array<[string, string]> = [["When", new Date(input.occurredAt).toUTCString()]];
  if (input.detail) rows.push(["Detail", input.detail]);
  const blocks: Block[] = [
    { kind: "p", text: copy.line },
    { kind: "facts", rows },
    {
      kind: "note",
      text:
        input.event === "email_verified"
          ? "If this was not you, contact your administrator."
          : "If this was you, there is nothing to do. If it was not, reset your password now and tell your administrator.",
    },
  ];
  if (input.manageUrl) blocks.splice(2, 0, { kind: "button", label: "Review your account", href: input.manageUrl });
  return layout(brand, {
    subject: `${copy.subject} · ${brand.name}`,
    preheader: copy.line,
    heading: copy.subject,
    blocks,
    footer: { reason: "Security notices about your account are always sent, so you can spot changes you did not make." },
  });
}

export function temporaryPasswordEmail(brand: EmailBrand, input: { signInUrl: string | null; slug: string; password: string; reason: "provisioned" | "reset" }) {
  const opening =
    input.reason === "provisioned"
      ? `A ${PRODUCT_NAME} workspace was created for ${brand.name}, and you are its owner.`
      : `A platform operator issued a new temporary password for your ${brand.name} owner account.`;
  return layout(brand, {
    subject: `Finish setting up ${brand.name} on ${PRODUCT_NAME}`,
    preheader: "Sign in with your temporary password, then choose your own.",
    heading: input.reason === "provisioned" ? `Your ${brand.name} workspace is ready` : "Your temporary password",
    blocks: [
      { kind: "p", text: opening },
      ...(input.signInUrl ? [{ kind: "button" as const, label: "Sign in", href: input.signInUrl }] : []),
      { kind: "facts", rows: [["Company", input.slug], ...(input.signInUrl ? [] : [["Sign in at", `the ${PRODUCT_NAME} sign-in page`] as [string, string]])] },
      { kind: "code", label: "Temporary password", value: input.password },
      { kind: "note", text: "You will choose a new password right after you sign in. The temporary password stops working once you do." },
    ],
    footer: { reason: `You got this because you own the ${brand.name} workspace. Account emails like this one are always sent.` },
  });
}

function paragraphBlocks(text: string, fallback: string): Block[] {
  const parts = splitHandoffParagraphs(text);
  const effective = parts.length > 0 ? parts : [fallback];
  return effective.map((part) => ({ kind: "p" as const, text: part }));
}

function renderEmailFields(
  template: EmailHandoffTemplateFields,
  values: HandoffTemplateValues,
  fallbackSubject: string,
  fallbackHeading: string,
) {
  const subject = renderHandoffText(template.subject, values).trim() || fallbackSubject;
  const heading = renderHandoffText(template.heading, values).trim() || fallbackHeading;
  const body = renderHandoffText(template.body, values).trim();
  const footer = renderHandoffText(template.footer, values).trim();
  return { subject, heading, body, footer };
}

export function acknowledgmentEmail(
  brand: EmailBrand,
  input: {
    assetTag: string;
    assetName: string;
    signInUrl: string | null;
    personName?: string | null;
    assignedAt?: number | null;
    issuedByName?: string | null;
    note?: string | null;
    timeZone?: string | null;
    template?: EmailHandoffTemplateFields | null;
  },
) {
  const assets = `${input.assetTag} ${input.assetName}`.trim();
  const values: HandoffTemplateValues = {
    company: brand.name,
    person: input.personName ?? "",
    asset_tag: input.assetTag,
    asset_name: input.assetName,
    assets,
    date: formatHandoffDate(input.assignedAt ?? Date.now(), input.timeZone),
    issued_by: input.issuedByName ?? brand.name,
    note: input.note ?? "",
  };
  const rendered = renderEmailFields(
    input.template ?? DEFAULT_HANDOFF_TEMPLATES.checkout_email,
    values,
    `Acknowledge ${input.assetTag}`,
    `Please acknowledge ${input.assetTag}`,
  );
  const fallbackBody = `${brand.name} assigned ${assets} to you. Sign in to ${PRODUCT_NAME} and acknowledge it.`;
  const blocks: Block[] = [
    ...paragraphBlocks(rendered.body, fallbackBody),
    ...(input.signInUrl ? [{ kind: "button" as const, label: "Open Nidus", href: input.signInUrl }] : []),
    ...(rendered.footer ? [{ kind: "note" as const, text: rendered.footer }] : []),
  ];
  return layout(brand, {
    subject: rendered.subject,
    preheader: (rendered.body || fallbackBody).slice(0, 140),
    heading: rendered.heading,
    blocks,
    footer: { reason: `You got this because ${brand.name} assigned equipment to you.` },
  });
}

/**
 * A staff receipt (#74). The button opens the receipt without a sign-in, so
 * the copy asks the person not to forward it.
 */
export function receiptEmail(
  brand: EmailBrand,
  input: {
    kind?: "handoff" | "sale";
    link: string;
    reference: string;
    recipientName: string;
    itemNames: string[];
    requestedByName: string | null;
    expiresAt: number;
    requestedAt?: number | null;
    note?: string | null;
    timeZone?: string | null;
    template?: EmailHandoffTemplateFields | null;
  },
) {
  const isSale = input.kind === "sale";
  const shown = input.itemNames.slice(0, 8);
  const more = input.itemNames.length - shown.length;
  const expires = formatHandoffDate(input.expiresAt, input.timeZone ?? "UTC");
  const count = input.itemNames.length;
  if (isSale) {
    return layout(brand, {
      subject: `Please sign your sale receipt from ${brand.name}`,
      preheader: `Your sale receipt ${input.reference} is waiting for your signature.`,
      heading: "Please sign your sale receipt",
      blocks: [
        {
          kind: "p",
          text: `Hi ${input.recipientName}, ${input.requestedByName ?? brand.name} recorded the sale of the device below to you. Review the details and sign the sale receipt. You do not need to sign in.`,
        },
        {
          kind: "facts",
          rows: [
            ...shown.map((name): [string, string] => ["Device", name]),
            ...(more > 0 ? ([["More", `${more} more on the receipt`]] as Array<[string, string]>) : []),
            ["Receipt", input.reference],
          ],
        },
        { kind: "button", label: "Review and sign", href: input.link },
        {
          kind: "note",
          text: `This link is for you only and works until ${expires}. Do not forward this email. If something is wrong, open the link and choose "Something is wrong".`,
        },
      ],
      footer: {
        reason: `You got this because ${brand.name} recorded an equipment sale to you.`,
      },
    });
  }

  const values: HandoffTemplateValues = {
    company: brand.name,
    person: input.recipientName,
    assets: input.itemNames.join(", "),
    date: formatHandoffDate(input.requestedAt ?? Date.now(), input.timeZone),
    reference: input.reference,
    issued_by: input.requestedByName ?? brand.name,
    expires,
    note: input.note ?? "",
  };
  const rendered = renderEmailFields(
    input.template ?? DEFAULT_HANDOFF_TEMPLATES.receipt_email,
    values,
    `Please sign for your ${count === 1 ? "item" : "items"} from ${brand.name}`,
    "Please confirm what you received",
  );
  const fallbackBody = `Hi ${input.recipientName}, ${input.requestedByName ?? brand.name} recorded handing you the ${count === 1 ? "item" : "items"} below. Check ${count === 1 ? "it" : "them"} and sign the receipt. You do not need to sign in.`;
  return layout(brand, {
    subject: rendered.subject,
    preheader: `${count} ${count === 1 ? "item is" : "items are"} waiting for your signature (receipt ${input.reference}).`,
    heading: rendered.heading,
    blocks: [
      ...paragraphBlocks(rendered.body, fallbackBody),
      {
        kind: "facts",
        rows: [
          ...shown.map((name): [string, string] => ["Item", name]),
          ...(more > 0 ? ([["More", `${more} more on the receipt`]] as Array<[string, string]>) : []),
          ["Receipt", input.reference],
        ],
      },
      { kind: "button", label: "Review and sign", href: input.link },
      ...(rendered.footer ? [{ kind: "note" as const, text: rendered.footer }] : []),
    ],
    footer: {
      reason: `You got this because ${brand.name} recorded handing you equipment.`,
    },
  });
}

/** The signed copy of a receipt, sent to the recipient after they sign. The PDF is attached. */
export function signedReceiptEmail(
  brand: EmailBrand,
  input: {
    kind?: "handoff" | "sale";
    reference: string;
    recipientName: string;
    itemNames: string[];
    signedAtText: string;
    howSigned: string;
    viewLink: string | null;
    /** Set when someone sent this copy to an address other than the recipient's. */
    sentBy?: string | null;
    signedAt?: number | null;
    requestedByName?: string | null;
    note?: string | null;
    timeZone?: string | null;
    template?: EmailHandoffTemplateFields | null;
  },
) {
  const isSale = input.kind === "sale";
  const shown = input.itemNames.slice(0, 8);
  const more = input.itemNames.length - shown.length;
  const count = input.itemNames.length;
  const kindWord = isSale ? "sale receipt" : "receipt";
  const factsBlock: Block = {
    kind: "facts",
    rows: [
      ...shown.map((name): [string, string] => [isSale ? "Device" : "Item", name]),
      ...(more > 0 ? ([["More", `${more} more in the PDF`]] as Array<[string, string]>) : []),
      ["Receipt", input.reference],
      ["Signed", input.signedAtText],
      ["How", input.howSigned],
    ],
  };

  if (isSale || input.sentBy) {
    return layout(brand, {
      subject: input.sentBy
        ? `Signed ${kindWord} ${input.reference} for ${input.recipientName}`
        : `Your signed ${kindWord} ${input.reference} from ${brand.name}`,
      preheader: input.sentBy
        ? `${input.sentBy} sent you a copy of the ${kindWord} ${input.recipientName} signed.`
        : `A copy of the sale receipt you signed with ${brand.name}.`,
      heading: input.sentBy ? `A signed ${kindWord}` : `Your signed ${kindWord}`,
      blocks: [
        {
          kind: "p",
          text: input.sentBy
            ? `${input.sentBy} at ${brand.name} sent you a copy of the ${kindWord} ${input.recipientName} signed. The signed PDF is attached.`
            : `Hi ${input.recipientName}, here is a copy of the ${kindWord} you signed. The signed PDF is attached; keep it for your records.`,
        },
        factsBlock,
        ...(input.viewLink ? [{ kind: "button" as const, label: "Open the receipt", href: input.viewLink }] : []),
        {
          kind: "note",
          text: input.sentBy
            ? `It is a record kept by ${brand.name}. If you were not expecting it, you can delete this email.`
            : `If you did not sign this, or something on it is wrong, reply to IT at ${brand.name} right away.`,
        },
      ],
      footer: {
        reason: input.sentBy
          ? `You got this because ${input.sentBy} sent it to this address.`
          : `You got this because you signed a sale receipt with ${brand.name}.`,
      },
    });
  }

  const values: HandoffTemplateValues = {
    company: brand.name,
    person: input.recipientName,
    assets: input.itemNames.join(", "),
    date: input.signedAt ? formatHandoffDate(input.signedAt, input.timeZone) : input.signedAtText,
    reference: input.reference,
    issued_by: input.requestedByName ?? brand.name,
    note: input.note ?? "",
  };
  const rendered = renderEmailFields(
    input.template ?? DEFAULT_HANDOFF_TEMPLATES.signed_receipt_email,
    values,
    `Your signed receipt ${input.reference} from ${brand.name}`,
    "Your signed receipt",
  );
  const fallbackBody = `Hi ${input.recipientName}, here is a copy of the receipt you signed. The signed PDF is attached; keep it for your records.`;
  return layout(brand, {
    subject: rendered.subject,
    preheader: `A copy of the receipt you signed for ${count} ${count === 1 ? "item" : "items"}.`,
    heading: rendered.heading,
    blocks: [
      ...paragraphBlocks(rendered.body, fallbackBody),
      factsBlock,
      ...(input.viewLink ? [{ kind: "button" as const, label: "Open the receipt", href: input.viewLink }] : []),
      ...(rendered.footer ? [{ kind: "note" as const, text: rendered.footer }] : []),
    ],
    footer: {
      reason: `You got this because you signed a receipt for equipment from ${brand.name}.`,
    },
  });
}

export function alertEmail(brand: EmailBrand, input: { title: string; body: string; link: string | null; footer?: EmailFooter }) {
  return layout(brand, {
    subject: input.title,
    preheader: input.body.slice(0, 120),
    heading: input.title,
    blocks: [
      ...input.body.split(/\n{2,}/).filter(Boolean).map((text) => ({ kind: "p" as const, text })),
      ...(input.link ? [{ kind: "button" as const, label: `Open in ${PRODUCT_NAME}`, href: input.link }] : []),
    ],
    ...(input.footer ? { footer: input.footer } : {}),
  });
}

/** A timed operator grant (#97) ends in a week. The company falls back to what it pays for; nothing is deleted. */
export function grantEndingEmail(brand: EmailBrand, input: { what: string; endsOn: string; fallback: string; billingUrl: string | null; footer?: EmailFooter }) {
  return layout(brand, {
    subject: `${input.what} from ${PRODUCT_NAME} ends on ${input.endsOn}`,
    preheader: `Your free ${input.what} ends on ${input.endsOn}.`,
    heading: `Your free ${input.what} ends soon`,
    blocks: [
      { kind: "p", text: `${PRODUCT_NAME} gave ${brand.name} ${input.what} for free. That ends on ${input.endsOn}.` },
      { kind: "p", text: `After that, ${brand.name} goes back to ${input.fallback}. Nothing is deleted; anything over that plan's limits stays and you will see a reminder to upgrade.` },
      ...(input.billingUrl ? [{ kind: "button" as const, label: "Open billing", href: input.billingUrl }] : []),
      { kind: "note", text: `Questions? Reply to this email or contact ${PRODUCT_NAME} support.` },
    ],
    footer: { reason: `You got this because you own the ${brand.name} workspace.`, ...input.footer },
  });
}

/** A trial with no payment set up ends soon (#98). Nothing is deleted when it does. */
export function trialEndingEmail(brand: EmailBrand, input: { plan: string; endsOn: string; billingUrl: string | null; footer?: EmailFooter }) {
  return layout(brand, {
    subject: `Your ${PRODUCT_NAME} ${input.plan} trial ends on ${input.endsOn}`,
    preheader: `Add payment before ${input.endsOn} to keep the ${input.plan} plan.`,
    heading: `Your ${input.plan} trial ends soon`,
    blocks: [
      { kind: "p", text: `${brand.name}'s ${input.plan} trial ends on ${input.endsOn}.` },
      {
        kind: "p",
        text: `To keep the ${input.plan} plan, an admin can choose it and pay in Administration → Billing. Otherwise ${brand.name} moves to the Free plan's limits. Nothing is deleted; anything over those limits stays and you will see a reminder to upgrade.`,
      },
      ...(input.billingUrl ? [{ kind: "button" as const, label: "Open billing", href: input.billingUrl }] : []),
      { kind: "note", text: `Questions? Reply to this email or contact ${PRODUCT_NAME} support.` },
    ],
    footer: { reason: `You got this because you own the ${brand.name} workspace.`, ...input.footer },
  });
}

/** Check-in confirmation email (direct return to stock or offboarding return receipt). */
export function checkinEmail(
  brand: EmailBrand,
  input: {
    personName: string;
    issuedByName: string;
    returnedAt: number;
    items: Array<{ assetTag: string; name: string; returnedAt?: number }>;
    reference?: string | null;
    condition?: string | null;
    note?: string | null;
    timeZone?: string | null;
    template?: EmailHandoffTemplateFields | null;
  },
) {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const dateText = formatHandoffDate(input.returnedAt, input.timeZone);
  const assets = input.items.map((item) => `${item.assetTag} ${item.name}`).join(", ");
  const values: HandoffTemplateValues = {
    company: brand.name,
    person: input.personName,
    assets,
    asset_tag: input.items[0]?.assetTag ?? "",
    asset_name: input.items[0]?.name ?? "",
    date: dateText,
    reference: input.reference ?? "",
    issued_by: input.issuedByName,
    condition: input.condition ?? "",
    note: input.note ?? "",
  };
  const rendered = renderEmailFields(
    input.template ?? DEFAULT_HANDOFF_TEMPLATES.checkin_email,
    values,
    input.reference ? `Return receipt ${input.reference}` : `Equipment returned to ${brand.name}`,
    "Your return receipt",
  );
  const fallbackBody = `${input.personName}, ${brand.name} IT confirms it received these items back from you.`;
  const detailRows: Array<[string, string]> = [];
  if (input.reference) detailRows.push(["Receipt", input.reference]);
  detailRows.push([input.reference ? "Issued by" : "Checked in by", input.issuedByName]);
  detailRows.push([input.reference ? "Issued" : "Returned", dateText]);
  if (input.condition) detailRows.push(["Condition", input.condition]);
  if (input.note) detailRows.push(["Note", input.note]);
  return layout(brand, {
    subject: rendered.subject,
    preheader: `${brand.name} received ${input.items.length} item${input.items.length === 1 ? "" : "s"} back from you.`,
    heading: rendered.heading,
    blocks: [
      ...paragraphBlocks(rendered.body, fallbackBody),
      {
        kind: "facts",
        rows: input.items.map(
          (item) =>
            [
              item.assetTag,
              item.returnedAt ? `${item.name} · returned ${day(item.returnedAt)}` : item.name,
            ] as [string, string],
        ),
      },
      { kind: "facts", rows: detailRows },
      ...(rendered.footer ? [{ kind: "note" as const, text: rendered.footer }] : []),
    ],
    footer: { reason: `You got this because you returned equipment to ${brand.name}.` },
  });
}

/** IT's receipt to a leaver for the assets they handed back (offboarding). */
export function returnReceiptEmail(
  brand: EmailBrand,
  input: {
    number: string;
    personName: string;
    issuedByName: string;
    issuedAt: number;
    items: Array<{ assetTag: string; name: string; returnedAt: number }>;
    timeZone?: string | null;
    template?: EmailHandoffTemplateFields | null;
  },
) {
  return checkinEmail(brand, {
    personName: input.personName,
    issuedByName: input.issuedByName,
    returnedAt: input.issuedAt,
    items: input.items,
    reference: input.number,
    timeZone: input.timeZone,
    template: input.template,
  });
}
