/// <reference types="vite/client" />
import { CONTACT_GLOBAL_LIMIT, CONTACT_PER_EMAIL_LIMIT, validateContact } from "@itam/shared";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import { totpCode } from "./lib/totp";
import schema from "./schema";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./auth.ts", "!./auth.config.ts", "!./convex.config.ts", "!./http.ts", "!./entra.ts"]);

const OPERATOR = "ops@nidus.example";
let savedAdmin: string | undefined;

beforeEach(() => {
  savedAdmin = process.env.ITAM_PLATFORM_ADMIN_EMAIL;
  process.env.ITAM_PLATFORM_ADMIN_EMAIL = OPERATOR;
});
afterEach(() => {
  if (savedAdmin === undefined) delete process.env.ITAM_PLATFORM_ADMIN_EMAIL;
  else process.env.ITAM_PLATFORM_ADMIN_EMAIL = savedAdmin;
});

const base = { name: "Ada Lovelace", email: "Ada@Contoso.example", company: "Contoso", teamSize: "6", message: "We track 400 laptops." };

async function readyOperator(t: ReturnType<typeof convexTest<typeof schema.tables>>) {
  await t.mutation(api.platform.bootstrap, { email: OPERATOR, displayName: "Jonathen", bootstrapCode: "test-bootstrap-code-0123456789" });
  const operator = t.withIdentity({ subject: "op-1", email: OPERATOR, name: "Jonathen", sessionId: "sess-op-1" });
  await operator.mutation(api.platform.linkSession, {});
  const started = await operator.mutation(api.platform.beginTotpEnrollment, {});
  await operator.mutation(api.platform.confirmTotp, { code: await totpCode(started.secret, Date.now()) });
  return operator;
}

describe("validateContact", () => {
  test("normalizes fields", () => {
    const result = validateContact({ ...base, name: "  Ada \n Lovelace ", message: " line one\r\nline two ", ssoInterest: true });
    expect(result).toEqual({
      ok: true,
      value: { name: "Ada Lovelace", email: "ada@contoso.example", company: "Contoso", teamSize: "6", message: "line one\nline two", ssoInterest: true },
    });
  });

  test("rejects missing and oversized fields and bad email", () => {
    expect(validateContact({ ...base, name: " " })).toMatchObject({ ok: false, field: "name" });
    expect(validateContact({ ...base, email: "not-an-email" })).toMatchObject({ ok: false, field: "email" });
    expect(validateContact({ ...base, email: "a@b" })).toMatchObject({ ok: false, field: "email" });
    expect(validateContact({ ...base, company: "" })).toMatchObject({ ok: false, field: "company" });
    expect(validateContact({ ...base, name: "x".repeat(101) })).toMatchObject({ ok: false, field: "name" });
    expect(validateContact({ ...base, message: "x".repeat(4001) })).toMatchObject({ ok: false, field: "message" });
    expect(validateContact({ ...base, teamSize: "x".repeat(21) })).toMatchObject({ ok: false, field: "teamSize" });
    expect(validateContact({ ...base, name: 42 })).toMatchObject({ ok: false, field: "name" });
  });
});

describe("contact submissions", () => {
  test("stores a normalized submission and records delivery once", async () => {
    const t = convexTest(schema, modules);
    const { id, deliveryToken } = await t.mutation(internal.contact.submit, base);
    const row = await t.run(async (ctx) => await ctx.db.get(id));
    expect(row).toMatchObject({ email: "ada@contoso.example", company: "Contoso", emailStatus: "pending", ssoInterest: false });

    expect(await t.mutation(internal.contact.recordDelivery, { id, deliveryToken: "wrong", sent: true })).toEqual({ updated: false });
    expect(await t.mutation(internal.contact.recordDelivery, { id, deliveryToken, sent: false, error: "E_RECIPIENT_NOT_ALLOWED" })).toEqual({
      updated: true,
    });
    expect(await t.mutation(internal.contact.recordDelivery, { id, deliveryToken, sent: true })).toEqual({ updated: false });
    const after = await t.run(async (ctx) => await ctx.db.get(id));
    expect(after).toMatchObject({ emailStatus: "failed", emailError: "E_RECIPIENT_NOT_ALLOWED" });
    expect(after?.deliveryToken).toBeUndefined();
  });

  test("rejects invalid input server-side", async () => {
    const t = convexTest(schema, modules);
    await expect(t.mutation(internal.contact.submit, { ...base, email: "nope" })).rejects.toThrow(/valid email/);
  });

  test("limits submissions per email address", async () => {
    const t = convexTest(schema, modules);
    for (let i = 0; i < CONTACT_PER_EMAIL_LIMIT; i += 1) {
      await t.mutation(internal.contact.submit, base);
    }
    await expect(t.mutation(internal.contact.submit, { ...base, email: "ada@contoso.example" })).rejects.toThrow(/try again in an hour/);
    await t.mutation(internal.contact.submit, { ...base, email: "grace@contoso.example" });
  });

  test("caps submissions site-wide", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (let i = 0; i < CONTACT_GLOBAL_LIMIT; i += 1) {
        await ctx.db.insert("contactSubmissions", {
          name: "Bot",
          email: `bot${i}@spam.example`,
          company: "Spam",
          teamSize: "",
          message: "",
          ssoInterest: false,
          createdAt: Date.now(),
          emailStatus: "pending",
        });
      }
    });
    await expect(t.mutation(internal.contact.submit, base)).rejects.toThrow(/a lot of messages/);
  });

  test("only a ready operator can list submissions", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.contact.submit, base);
    await expect(t.query(api.contact.listForOperator, {})).rejects.toThrow();
    const operator = await readyOperator(t);
    const list = await operator.query(api.contact.listForOperator, {});
    expect(list.capped).toBe(false);
    expect(list.submissions).toHaveLength(1);
    expect(list.submissions[0]).toMatchObject({ name: "Ada Lovelace", email: "ada@contoso.example", emailStatus: "pending" });
    expect(list.submissions[0]).not.toHaveProperty("deliveryToken");
  });
});
