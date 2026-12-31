// @ts-check
const test = require("node:test");
const assert = require("node:assert/strict");
const urls = require("../src/urls");

test("Nidus pages and company subdomains stay in the window", () => {
  assert.ok(urls.staysInWindow("https://nidus.sh/sign-in"));
  assert.ok(urls.staysInWindow("https://acme.nidus.sh/assets"));
  assert.ok(urls.staysInWindow("https://login.microsoftonline.com/common/oauth2/v2.0/authorize"));
  assert.ok(!urls.staysInWindow("http://acme.nidus.sh/assets"), "plain http is not trusted");
  assert.ok(!urls.staysInWindow("https://nidus.sh.evil.com/"));
  assert.ok(!urls.staysInWindow("https://evilnidus.sh/"));
  assert.ok(!urls.staysInWindow("https://checkout.stripe.com/pay"));
});

test("only web and mail links open externally", () => {
  assert.ok(urls.opensExternally("https://example.com"));
  assert.ok(urls.opensExternally("mailto:help@nidus.sh"));
  assert.ok(!urls.opensExternally("file:///etc/passwd"));
  assert.ok(!urls.opensExternally("javascript:alert(1)"));
  assert.ok(!urls.opensExternally("ms-settings:privacy"));
});

test("the window starts on the last Nidus page or sign-in", () => {
  assert.equal(urls.startUrl(undefined), "https://nidus.sh/sign-in");
  assert.equal(urls.startUrl("https://acme.nidus.sh/assets"), "https://acme.nidus.sh/assets");
  assert.equal(urls.startUrl("https://example.com/"), "https://nidus.sh/sign-in");
  assert.equal(urls.startUrl(undefined, "http://acme.nidus.localhost:3000"), "http://acme.nidus.localhost:3000/sign-in");
  assert.ok(urls.staysInWindow("http://other.nidus.localhost:3000/x", "http://acme.nidus.localhost:3000"));
});

test("sign-in and one-time pages are not remembered", () => {
  assert.ok(urls.worthRemembering("https://acme.nidus.sh/assets/abc"));
  assert.ok(!urls.worthRemembering("https://acme.nidus.sh/sign-in"));
  assert.ok(!urls.worthRemembering("https://acme.nidus.sh/reset-password?token=x"));
  assert.ok(!urls.worthRemembering("https://acme.nidus.sh/api/auth/callback/microsoft"));
  assert.ok(!urls.worthRemembering("https://login.microsoftonline.com/x"));
});

test("sign-in flows may pass through other identity providers", () => {
  assert.ok(urls.keepsNavigation("https://login.microsoftonline.com/x", "https://sso.contoso.com/adfs/ls"));
  assert.ok(urls.keepsNavigation("https://sso.contoso.com/adfs/ls", "https://acme.nidus.sh/api/auth/callback/microsoft"));
  assert.ok(!urls.keepsNavigation("https://acme.nidus.sh/assets", "https://example.com/"), "links from Nidus go to the browser");
  assert.ok(!urls.keepsNavigation("https://login.microsoftonline.com/x", "http://insecure.example.com/"));
  assert.ok(urls.keepsRedirect("https://sso.contoso.com/saml"));
  assert.ok(!urls.keepsRedirect("ms-settings:privacy"));
});

test("marketing pages never show in the app", () => {
  assert.equal(urls.marketingTarget("https://nidus.sh/"), "sign-in");
  assert.equal(urls.marketingTarget("https://nidus.sh"), "sign-in");
  assert.equal(urls.marketingTarget("https://nidus.sh/pricing"), "browser");
  assert.equal(urls.marketingTarget("https://acme.nidus.sh/doc/assets"), "browser");
  assert.equal(urls.marketingTarget("https://acme.nidus.sh/privacy"), "browser");
  assert.equal(urls.marketingTarget("https://acme.nidus.sh/"), null, "a company host's home is the app");
  assert.equal(urls.marketingTarget("https://acme.nidus.sh/dashboard"), null);
  assert.equal(urls.marketingTarget("https://acme.nidus.sh/documents"), null);
  assert.equal(urls.marketingTarget("http://127.0.0.1:43123/", "http://127.0.0.1:43123"), "sign-in");
});

test("a dev server on an IP or workers.dev is a single host", () => {
  const local = "http://127.0.0.1:43123";
  assert.ok(urls.isAppUrl("http://127.0.0.1:43123/assets", local));
  assert.ok(!urls.isAppUrl("http://10.0.0.1:43123/assets", local));
  const preview = "https://preview-nidus-assets.dev-4ba.workers.dev";
  assert.ok(urls.isAppUrl(`${preview}/files/x`, preview));
  assert.ok(!urls.isAppUrl("https://evil.workers.dev/", preview));
});

test("only Nidus-sh/nidus-assets GitHub release asset links are allowed for updates", () => {
  assert.equal(urls.GITHUB_REPO, "Nidus-sh/nidus-assets");
  assert.ok(urls.isGitHubReleaseUrl("https://github.com/Nidus-sh/nidus-assets/releases/download/desktop-v2.0.1/nidus-desktop-2.0.1-mac-arm64.dmg"));
  assert.ok(!urls.isGitHubReleaseUrl("https://github.com/Nidus-sh/Nidus/releases/download/desktop-v2.0.1/nidus-desktop-2.0.1-mac-arm64.dmg"), "old repo name must be rejected");
  assert.ok(!urls.isGitHubReleaseUrl("http://github.com/Nidus-sh/nidus-assets/releases/download/desktop-v2.0.1/app.dmg"));
  assert.ok(!urls.isGitHubReleaseUrl("https://github.com/other/repo/releases/download/v1.0.0/app.dmg"));
  assert.ok(!urls.isGitHubReleaseUrl("https://github.com/Nidus-sh/nidus-assets/releases/tag/desktop-v2.0.1"));
  assert.ok(!urls.isGitHubReleaseUrl("https://github.com/Nidus-sh/nidus-assets/releases/download/../../other/repo/releases/download/v1/app.dmg"));
  assert.ok(!urls.isGitHubReleaseUrl("https://github.com.evil.example/Nidus-sh/nidus-assets/releases/download/desktop-v2.0.1/app.dmg"));
});

test("isUpdateUrl accepts only verified GitHub releases and installer-only /files/ prefixes", () => {
  // Allowed: GitHub Releases for Nidus-sh/nidus-assets
  assert.ok(urls.isUpdateUrl("https://github.com/Nidus-sh/nidus-assets/releases/download/desktop-v2.0.3/nidus-desktop-2.0.3-win-x64.exe"));
  // Allowed: dedicated installer prefixes on Nidus origins
  assert.ok(urls.isUpdateUrl("https://nidus.sh/files/app/nidus-desktop-2.0.3-win-x64.exe?sig=abc"));
  assert.ok(urls.isUpdateUrl("https://nidus.sh/files/t/platform/app/12345678-1234-1234-1234-1234567890ab?exp=123&sig=abc"));
  assert.ok(urls.isUpdateUrl("https://acme.nidus.sh/files/github-release/desktop-v2.0.3/nidus-desktop-2.0.3-win-x64.exe"));
  // Allowed in dev with DEV_FILES origin
  const preview = "https://preview-nidus-assets.dev-4ba.workers.dev";
  assert.ok(urls.isUpdateUrl(`${preview}/files/t/platform/app/12345678-1234-1234-1234-1234567890ab?sig=abc`, "http://127.0.0.1:43123", preview));
  assert.ok(urls.isUpdateUrl(`${preview}/files/app/nidus.exe`, "http://127.0.0.1:43123", preview));

  // Rejected: arbitrary /files/* URLs including tenant uploads
  assert.ok(!urls.isUpdateUrl("https://nidus.sh/files/t/k17abc123/photo/12345678-1234-1234-1234-1234567890ab?sig=abc"));
  assert.ok(!urls.isUpdateUrl("https://nidus.sh/files/t/k17abc123/invoice/12345678-1234-1234-1234-1234567890ab?sig=abc"));
  assert.ok(!urls.isUpdateUrl("https://nidus.sh/files/t/k17abc123/branding/12345678-1234-1234-1234-1234567890ab?sig=abc"));
  assert.ok(!urls.isUpdateUrl("https://nidus.sh/files/t/k17abc123/export/12345678-1234-1234-1234-1234567890ab?sig=abc"));
  assert.ok(!urls.isUpdateUrl("https://nidus.sh/files/t/k17abc123/app/12345678-1234-1234-1234-1234567890ab?sig=abc"));
  assert.ok(!urls.isUpdateUrl("https://acme.nidus.sh/files/anything.exe"));
  assert.ok(!urls.isUpdateUrl("https://nidus.sh/files/app/../t/k17abc123/photo/12345678-1234-1234-1234-1234567890ab"));
  assert.ok(!urls.isUpdateUrl("https://nidus.sh/files/app/..%2ft%2fk17abc123%2fphoto%2f12345678"));
  assert.ok(!urls.isUpdateUrl("https://nidus.sh/files/github-release/v1.0.0/evil.exe"));
  assert.ok(!urls.isUpdateUrl(`${preview}/files/t/k17abc123/invoice/12345678-1234-1234-1234-1234567890ab`, "http://127.0.0.1:43123", preview));
  assert.ok(!urls.isUpdateUrl("https://evil.example/files/app/nidus.exe"));
  assert.ok(!urls.isUpdateUrl("http://nidus.sh/files/app/nidus.exe"));
});

test("notificationUrl sanitizes protocol-relative paths and safely resolves when window is on data: offline page", () => {
  assert.equal(
    urls.notificationUrl("/assets/a1", "https://acme.nidus.sh/dashboard", undefined),
    "https://acme.nidus.sh/assets/a1",
  );
  assert.equal(
    urls.notificationUrl("//evil.com/phish", "https://acme.nidus.sh/dashboard", undefined),
    "https://acme.nidus.sh/inbox",
  );
  assert.equal(
    urls.notificationUrl("/\\evil.com/phish", "https://acme.nidus.sh/dashboard", undefined),
    "https://acme.nidus.sh/inbox",
  );
  assert.equal(
    urls.notificationUrl("https://evil.com/phish", "https://acme.nidus.sh/dashboard", undefined),
    "https://acme.nidus.sh/inbox",
  );
  assert.equal(
    urls.notificationUrl("/inbox", "data:text/html;charset=utf-8,%3C!doctype%20html%3E", "https://acme.nidus.sh/assets"),
    "https://acme.nidus.sh/inbox",
  );
});
