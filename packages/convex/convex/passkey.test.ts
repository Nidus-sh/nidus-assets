/// <reference types="vite/client" />
import {
  base64UrlToBytes,
  bytesToBase64Url,
  defaultTenets,
  operatorAuthOriginPatterns,
  resolvePasskeyCeremony,
} from "@itam/shared";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import { createAuth } from "./auth";
import { cborEncode, type CborValue } from "./lib/cbor";
import { clearPlatformTotp, emailCredentialRejection } from "./lib/platformAuth";
import { totpCode } from "./lib/totp";
import schema from "./schema";

const modules = import.meta.glob([
  "./**/*.ts",
  "!./**/*.test.ts",
  "!./auth.ts",
  "!./auth.config.ts",
  "!./convex.config.ts",
  "!./http.ts",
  "!./entra.ts",
]);

const OPERATOR = "ops@nidus.example";
const TENANT = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const SECRET = "northwind-client-secret";
const ORIGIN = "http://platform.nidus.localhost:43123";
const UP = 0x01;
const UV = 0x04;
const BE = 0x08;
const BS = 0x10;
const AT = 0x40;

const ENV_KEYS = ["ITAM_LOCAL_DEV_BYPASS", "ITAM_PLATFORM_ADMIN_EMAIL", "ITAM_SIGNUP_ENABLED", "SITE_URL", "ITAM_APEX_DOMAIN"] as const;

function restoreEnv() {
  const saved = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    saved.set(key, process.env[key]);
  }
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
}

async function withEnv(run: () => Promise<void>) {
  const restore = restoreEnv();
  try {
    await run();
  } finally {
    restore();
  }
}

function openOperatorEnv() {
  delete process.env.ITAM_LOCAL_DEV_BYPASS;
  process.env.ITAM_PLATFORM_ADMIN_EMAIL = OPERATOR;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  process.env.ITAM_APEX_DOMAIN = "nidus.localhost";
  process.env.SITE_URL = "http://127.0.0.1:43123";
}

function copyBytes(bytes: Uint8Array) {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

async function sha256(bytes: Uint8Array) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", copyBytes(bytes)));
}

function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function utf8(value: string) {
  return new TextEncoder().encode(value);
}

class SoftwarePasskey {
  signCount = 0;

  private constructor(
    private readonly key: CryptoKeyPair,
    private readonly credentialId: Uint8Array,
  ) {}

  static async create() {
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    return new SoftwarePasskey(key, crypto.getRandomValues(new Uint8Array(16)));
  }

  private async coseKey() {
    const jwk = await crypto.subtle.exportKey("jwk", this.key.publicKey);
    const map = new Map<CborValue, CborValue>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, base64UrlToBytes(jwk.x ?? "")],
      [-3, base64UrlToBytes(jwk.y ?? "")],
    ]);
    return cborEncode(map);
  }

  private async authData(rpId: string, signCount: number, flags: number, cose?: Uint8Array) {
    const counter = new Uint8Array(4);
    new DataView(counter.buffer).setUint32(0, signCount);
    const parts: Uint8Array[] = [await sha256(utf8(rpId)), Uint8Array.of(flags), counter];
    if (cose) {
      const idLength = new Uint8Array(2);
      new DataView(idLength.buffer).setUint16(0, this.credentialId.length);
      parts.push(new Uint8Array(16), idLength, this.credentialId, cose);
    }
    return concat(parts);
  }

  async register(options: { challenge: string; rpId: string; origin: string }, nickname = "Laptop") {
    const cose = await this.coseKey();
    const authData = await this.authData(options.rpId, 0, UP | UV | BE | BS | AT, cose);
    const clientData = utf8(
      JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin: options.origin, crossOrigin: false }),
    );
    const attestation = cborEncode(
      new Map<CborValue, CborValue>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]),
    );
    return {
      clientDataJSON: bytesToBase64Url(clientData),
      attestationObject: bytesToBase64Url(attestation),
      nickname,
    };
  }

  async assert(options: { challenge: string; rpId: string; origin: string }, signCount?: number) {
    const count = signCount ?? this.signCount + 1;
    this.signCount = count;
    const authData = await this.authData(options.rpId, count, UP | UV | BE | BS);
    const clientData = utf8(
      JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin: options.origin, crossOrigin: false }),
    );
    const signature = new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        this.key.privateKey,
        copyBytes(concat([authData, await sha256(clientData)])),
      ),
    );
    return {
      credentialId: bytesToBase64Url(this.credentialId),
      clientDataJSON: bytesToBase64Url(clientData),
      authenticatorData: bytesToBase64Url(authData),
      signature: bytesToBase64Url(signature),
    };
  }
}

async function readyOperator(t: ReturnType<typeof convexTest<typeof schema.tables>>) {
  await t.mutation(api.platform.bootstrap, { email: OPERATOR, displayName: "Jonathen", bootstrapCode: "test-bootstrap-code-0123456789" });
  const operator = t.withIdentity({ subject: "op-1", email: OPERATOR, name: "Jonathen", sessionId: "sess-op-1" });
  await operator.mutation(api.platform.linkSession, {});
  const started = await operator.mutation(api.platform.beginTotpEnrollment, {});
  // Previous time step, so the test can still use the current code once later.
  await operator.mutation(api.platform.confirmTotp, { code: await totpCode(started.secret, Date.now() - 30_000) });
  return { operator, secret: started.secret };
}

describe("passkey origins", () => {
  test("allows apex, platform, and admin hosts and fails closed", () => {
    expect(resolvePasskeyCeremony({ origin: "https://nidus.example", apexDomain: "nidus.example" })).toMatchObject({
      ok: true,
      rpId: "nidus.example",
      hostKind: "apex",
    });
    expect(resolvePasskeyCeremony({ origin: "https://platform.nidus.example", apexDomain: "nidus.example" })).toMatchObject({
      ok: true,
      rpId: "nidus.example",
      hostKind: "platform",
    });
    expect(resolvePasskeyCeremony({ origin: "https://admin.nidus.example", apexDomain: "nidus.example" })).toMatchObject({
      ok: true,
      hostKind: "platform",
    });
    expect(resolvePasskeyCeremony({ origin: "https://www.nidus.example", apexDomain: "nidus.example" }).ok).toBe(true);
    expect(resolvePasskeyCeremony({ origin: ORIGIN, apexDomain: "nidus.localhost" })).toMatchObject({
      ok: true,
      rpId: "nidus.localhost",
      hostKind: "platform",
    });
    expect(
      resolvePasskeyCeremony({
        origin: "http://localhost:43123",
        search: "?previewHost=platform.nidus.localhost",
        apexDomain: "nidus.localhost",
      }),
    ).toMatchObject({ ok: true, rpId: "localhost", hostKind: "platform" });
    expect(
      resolvePasskeyCeremony({
        origin: "http://localhost:43123",
        search: "?previewHost=acme.nidus.localhost",
        apexDomain: "nidus.localhost",
      }).ok,
    ).toBe(false);
    expect(resolvePasskeyCeremony({ origin: "https://northwind.nidus.example", apexDomain: "nidus.example" }).ok).toBe(false);
    expect(resolvePasskeyCeremony({ origin: "http://platform.nidus.example", apexDomain: "nidus.example" }).ok).toBe(false);
    expect(resolvePasskeyCeremony({ origin: "https://evil.example", apexDomain: "nidus.example" }).ok).toBe(false);
    expect(resolvePasskeyCeremony({ origin: "http://localhost:43123", apexDomain: "nidus.example" }).ok).toBe(false);
    expect(resolvePasskeyCeremony({ origin: "https://platform.nidus.example.evil", apexDomain: "nidus.example" }).ok).toBe(false);
    const patterns = operatorAuthOriginPatterns("nidus.example");
    expect(patterns).toContain("https://platform.nidus.example");
    expect(patterns).toContain("https://admin.nidus.example");
    expect(patterns.some((pattern) => pattern.includes("northwind"))).toBe(false);
    expect(operatorAuthOriginPatterns("nidus.localhost").some((pattern) => pattern.startsWith("http://localhost"))).toBe(true);
  });
});

describe("platform operator passkeys", () => {
  test("enrolls and asserts a passkey, then still requires TOTP after a password sign-in", async () => {
    await withEnv(async () => {
      openOperatorEnv();
      const t = convexTest(schema, modules);
      const { operator, secret } = await readyOperator(t);
      const passkey = await SoftwarePasskey.create();
      const started = await operator.mutation(api.platform.beginPasskeyRegistration, { origin: ORIGIN });
      expect(started.rpId).toBe("nidus.localhost");
      const registered = await passkey.register({ ...started, origin: ORIGIN });
      const saved = await operator.mutation(api.platform.finishPasskeyRegistration, registered);
      expect(saved.nickname).toBe("Laptop");

      const stored = await t.run(async (ctx) => {
        const row = await ctx.db.query("platformPasskeys").take(1);
        return row[0];
      });
      expect(stored?.publicKeyCose.length).toBeGreaterThan(20);
      const listed = await operator.query(api.platform.listPasskeys, {});
      expect(listed.passkeys).toHaveLength(1);
      expect(listed.suggestAnother).toBe(true);
      expect(JSON.stringify(listed)).not.toContain(stored?.publicKeyCose);
      expect(JSON.stringify(listed)).not.toContain(stored?.credentialId);

      await t.run(async (ctx) => {
        const row = await ctx.db.query("platformOperators").take(1);
        await ctx.db.patch(row[0]!._id, { totpVerifiedAt: undefined, passkeyVerifiedAt: undefined });
        for (const factor of await ctx.db.query("operatorSessionFactors").take(20)) {
          await ctx.db.delete(factor._id);
        }
      });
      expect((await operator.query(api.platform.session, {})).state).toBe("needs_totp");
      await expect(operator.query(api.platform.getTenets, {})).rejects.toThrow(/two-factor/i);

      const authOptions = await t.mutation(api.platform.beginPasskeyAuthentication, { origin: ORIGIN });
      const assertion = await passkey.assert({ ...authOptions, origin: ORIGIN }, 1);
      // Flip the first character. The last character of a raw P-256 signature can
      // be unused base64 padding, so changing it does not always change the bytes.
      const flipped = `${assertion.signature.startsWith("A") ? "B" : "A"}${assertion.signature.slice(1)}`;
      await expect(
        t.mutation(internal.platform.consumePasskeyAssertion, { ...assertion, signature: flipped }),
      ).rejects.toThrow(/passkey sign-in failed/i);
      const signedIn = await t.mutation(internal.platform.consumePasskeyAssertion, assertion);
      expect(signedIn).toEqual({ betterAuthUserId: "op-1", email: OPERATOR });
      // The assertion unlocks only the session the passkey route creates next.
      expect((await operator.query(api.platform.session, {})).state).toBe("needs_totp");
      expect(
        await t.mutation(internal.platform.recordPasskeySession, { betterAuthUserId: "op-1", sessionId: "sess-op-1" }),
      ).toEqual({ recorded: true });
      expect((await operator.query(api.platform.session, {})).state).toBe("ready");
      const otherDevice = t.withIdentity({ subject: "op-1", email: OPERATOR, name: "Jonathen", sessionId: "sess-other" });
      expect((await otherDevice.query(api.platform.session, {})).state).toBe("needs_totp");
      await expect(otherDevice.query(api.platform.getTenets, {})).rejects.toThrow(/two-factor/i);
      expect(await operator.query(api.platform.getTenets, {})).toMatchObject({ tenets: defaultTenets() });
      await expect(t.mutation(internal.platform.consumePasskeyAssertion, assertion)).rejects.toThrow(/passkey sign-in failed/i);

      const replayOptions = await t.mutation(api.platform.beginPasskeyAuthentication, { origin: ORIGIN });
      await expect(
        t.mutation(internal.platform.consumePasskeyAssertion, await passkey.assert({ ...replayOptions, origin: ORIGIN }, 1)),
      ).rejects.toThrow(/passkey sign-in failed/i);
      const again = await t.mutation(api.platform.beginPasskeyAuthentication, { origin: ORIGIN });
      await t.mutation(internal.platform.consumePasskeyAssertion, await passkey.assert({ ...again, origin: ORIGIN }, 2));

      const audits = await t.run(async (ctx) => ctx.db.query("auditEvents").take(20));
      const enrolled = audits.find((event) => event.action === "platform.passkey_enrolled");
      const signed = audits.find((event) => event.action === "platform.passkey_signed_in");
      expect(enrolled?.actorOperatorId).toBeTruthy();
      expect(signed?.actorOperatorId).toBe(enrolled?.actorOperatorId);
      expect(JSON.stringify(audits)).not.toContain(stored?.publicKeyCose);

      await t.run(async (ctx) => {
        await clearPlatformTotp(ctx, OPERATOR);
      });
      expect((await operator.query(api.platform.session, {})).state).toBe("needs_totp");
      await expect(operator.query(api.platform.listCompanies, {})).rejects.toThrow(/two-factor/i);
      const currentCode = await totpCode(secret, Date.now());
      await operator.mutation(api.platform.verifyTotp, { code: currentCode });
      expect((await operator.query(api.platform.session, {})).state).toBe("ready");
      // A code that already unlocked a session cannot unlock another one.
      const stolen = t.withIdentity({ subject: "op-1", email: OPERATOR, name: "Jonathen", sessionId: "sess-stolen" });
      expect((await stolen.mutation(api.platform.verifyTotp, { code: currentCode })).verified).toBe(false);
      expect((await stolen.query(api.platform.session, {})).state).toBe("needs_totp");

      const passkeyId = listed.passkeys[0]!.id;
      await operator.mutation(api.platform.renamePasskey, { passkeyId, nickname: "Travel laptop" });
      await operator.mutation(api.platform.revokePasskey, { passkeyId });
      expect((await operator.query(api.platform.listPasskeys, {})).passkeys).toHaveLength(0);
      const afterRevoke = await t.mutation(api.platform.beginPasskeyAuthentication, { origin: ORIGIN });
      await expect(
        t.mutation(internal.platform.consumePasskeyAssertion, await passkey.assert({ ...afterRevoke, origin: ORIGIN }, 3)),
      ).rejects.toThrow(/passkey sign-in failed/i);
      expect(await operator.query(api.platform.getTenets, {})).toMatchObject({ signupEnabled: true });

      const revokeAudit = await t.run(async (ctx) =>
        ctx.db
          .query("auditEvents")
          .withIndex("by_action", (q) => q.eq("action", "platform.passkey_revoked"))
          .take(1),
      );
      expect(revokeAudit[0]?.actorOperatorId).toBeTruthy();
      expect(revokeAudit[0]?.afterJson).toContain("Travel laptop");
    });
  });

  test("rejects unknown origins, customer emails, and company admins", async () => {
    await withEnv(async () => {
      delete process.env.ITAM_LOCAL_DEV_BYPASS;
      delete process.env.ITAM_PLATFORM_ADMIN_EMAIL;
      const disabled = createAuth({} as never);
      void disabled.$context.catch(() => undefined);
      expect(disabled.options.emailAndPassword?.enabled).toBe(false);
      expect(disabled.options.plugins?.map((plugin) => plugin.id)).toContain("operator-passkey");
      expect(disabled.options.socialProviders).toHaveProperty("microsoft");
      expect(await emailCredentialRejection({}, "/sign-in/email", "ada@northwind.example")).toMatch(/disabled/i);
      expect(await emailCredentialRejection({}, "/callback/microsoft", "ada@northwind.example")).toBeNull();

      openOperatorEnv();
      const enabled = createAuth({} as never);
      void enabled.$context.catch(() => undefined);
      expect(enabled.options.emailAndPassword?.enabled).toBe(true);
      expect(await emailCredentialRejection({}, "/sign-in/email", "ada@northwind.example")).toMatch(/platform operator/i);
      // The first operator comes from platform.bootstrap with the bootstrap code, not Better Auth sign-up.
      expect(await emailCredentialRejection({}, "/sign-up/email", OPERATOR)).toMatch(/platform operator/i);
      expect(await emailCredentialRejection({}, "/callback/microsoft", "ada@northwind.example")).toBeNull();

      const t = convexTest(schema, modules);
      const { operator } = await readyOperator(t);
      await expect(
        operator.mutation(api.platform.beginPasskeyRegistration, { origin: "https://evil.example" }),
      ).rejects.toThrow(/origin is not allowed/i);
      await expect(
        t.mutation(api.platform.beginPasskeyAuthentication, {
          origin: "http://localhost:43123",
          search: "?previewHost=acme.nidus.localhost",
        }),
      ).rejects.toThrow(/origin is not allowed/i);
      await expect(
        t.mutation(api.platform.beginPasskeyAuthentication, { origin: "https://northwind.nidus.localhost" }),
      ).rejects.toThrow(/origin is not allowed/i);

      await t.mutation(api.authz.ensureSystemRoles, {});
      await t.mutation(internal.tenants.provision, {
        name: "Northwind",
        slug: "northwind",
        entraDirectoryId: TENANT,
        clientId: CLIENT,
        clientSecret: SECRET,
      });
      await t.mutation(internal.authz.applyDirectorySync, {
        betterAuthUserId: "ba-admin",
        entraObjectId: ADMIN_OID,
        entraTenantId: TENANT,
        displayName: "Ada Admin",
        email: "ada@northwind.example",
        groupIds: [],
        source: "graph",
      });
      const admin = t.withIdentity({ subject: "ba-admin", email: "ada@northwind.example" });
      await expect(admin.query(api.platform.listPasskeys, {})).rejects.toThrow(/not a platform operator/i);
      await expect(admin.mutation(api.platform.beginPasskeyRegistration, { origin: ORIGIN })).rejects.toThrow(
        /not a platform operator/i,
      );
      const tenets = defaultTenets();
      tenets.signup.apexDomain = "nidus.example";
      await operator.mutation(api.platform.updateTenets, { tenets });
      const production = await operator.mutation(api.platform.beginPasskeyRegistration, {
        origin: "https://admin.nidus.example",
      });
      expect(production.rpId).toBe("nidus.example");
      await expect(
        t.mutation(api.platform.beginPasskeyAuthentication, { origin: "https://northwind.nidus.example" }),
      ).rejects.toThrow(/origin is not allowed/i);
    });
  });
});
