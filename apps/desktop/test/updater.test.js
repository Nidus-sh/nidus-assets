// @ts-check
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const updater = require("../src/updater");
const urls = require("../src/urls");

function generateEd25519Keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

/** @param {Buffer} sumsBuffer @param {string} privateKeyPem */
function signSums(sumsBuffer, privateKeyPem) {
  return crypto.sign(null, sumsBuffer, privateKeyPem).toString("base64");
}

const RELEASE_BASE = "https://github.com/Nidus-sh/nidus-assets/releases/download/desktop-v2.0.4";
const EXE_NAME = "nidus-desktop-2.0.4-win-x64.exe";
const EXE_URL = `${RELEASE_BASE}/${EXE_NAME}`;

test("manifestUrlsForRelease derives SHA256SUMS.txt and SHA256SUMS.txt.sig from the same GitHub release tag", () => {
  assert.deepEqual(updater.manifestUrlsForRelease(EXE_URL), {
    sumsUrl: `${RELEASE_BASE}/SHA256SUMS.txt`,
    sigUrl: `${RELEASE_BASE}/SHA256SUMS.txt.sig`,
  });
  assert.throws(
    () => updater.manifestUrlsForRelease("https://github.com/Nidus-sh/Nidus/releases/download/desktop-v2.0.4/app.exe"),
    /verified GitHub release/i,
  );
  assert.throws(
    () => updater.manifestUrlsForRelease("https://nidus.sh/files/app/nidus.exe"),
    /verified GitHub release/i,
  );
});

test("verifySignedManifest accepts valid Ed25519 signatures and rejects tampered manifests, bad signatures, and hash mismatches", () => {
  const { publicKeyPem, privateKeyPem } = generateEd25519Keypair();
  const other = generateEd25519Keypair();
  const exeHash = crypto.createHash("sha256").update("real-installer").digest("hex");
  const otherHash = crypto.createHash("sha256").update("tampered-installer").digest("hex");
  const sumsBuffer = Buffer.from(`${exeHash}  ${EXE_NAME}\n`, "utf8");
  const validSig = signSums(sumsBuffer, privateKeyPem);

  // Valid manifest + signature + matching hash
  assert.doesNotThrow(() => updater.verifySignedManifest(sumsBuffer, validSig, EXE_NAME, exeHash, publicKeyPem));

  // Tampered manifest after signing
  const tamperedSums = Buffer.from(`${otherHash}  ${EXE_NAME}\n`, "utf8");
  assert.throws(
    () => updater.verifySignedManifest(tamperedSums, validSig, EXE_NAME, otherHash, publicKeyPem),
    /signature isn't valid/i,
  );

  // Signature created by a different key
  const wrongKeySig = signSums(sumsBuffer, other.privateKeyPem);
  assert.throws(
    () => updater.verifySignedManifest(sumsBuffer, wrongKeySig, EXE_NAME, exeHash, publicKeyPem),
    /signature isn't valid/i,
  );

  // Malformed signature
  assert.throws(
    () => updater.verifySignedManifest(sumsBuffer, "not-valid-base64!!!", EXE_NAME, exeHash, publicKeyPem),
    /signature isn't valid/i,
  );

  // Downloaded .exe digest does not match signed manifest entry
  assert.throws(
    () => updater.verifySignedManifest(sumsBuffer, validSig, EXE_NAME, otherHash, publicKeyPem),
    /signed release checksum/i,
  );

  // File not present in signed manifest
  assert.throws(
    () => updater.verifySignedManifest(sumsBuffer, validSig, "other-file.exe", exeHash, publicKeyPem),
    /signed release manifest/i,
  );

  // Missing / placeholder public key fails closed
  assert.throws(
    () => updater.verifySignedManifest(sumsBuffer, validSig, EXE_NAME, exeHash, ""),
    /not configured|isn't configured/i,
  );

  // Hardcoded UPDATE_PUBLIC_KEY parses as a valid Ed25519 public key
  const loadedKey = crypto.createPublicKey(updater.UPDATE_PUBLIC_KEY);
  assert.equal(loadedKey.asymmetricKeyType, "ed25519");
});

test("isWindowsStoreBuild detects Electron windowsStore flag, Store package stamp, and WindowsApps path", () => {
  assert.equal(updater.isWindowsStoreBuild({ windowsStore: true, platform: "win32", execPath: "C:\\App\\nidus.exe" }, {}), true);
  assert.equal(
    updater.isWindowsStoreBuild({ platform: "win32", execPath: "C:\\App\\nidus.exe" }, { nidusDistribution: "microsoft-store" }),
    true,
  );
  assert.equal(
    updater.isWindowsStoreBuild(
      { platform: "win32", execPath: "C:\\Program Files\\WindowsApps\\NidusAssets.NidusforIT_2.1.0.0_x64\\app\\nidus-desktop.exe" },
      {},
    ),
    true,
  );
  assert.equal(
    updater.isWindowsStoreBuild({ platform: "win32", execPath: "C:\\Users\\alice\\AppData\\Local\\Programs\\Nidus for IT\\nidus-desktop.exe" }, {}),
    false,
  );
  assert.equal(
    updater.isWindowsStoreBuild({ platform: "darwin", execPath: "/Applications/Nidus for IT.app/Contents/MacOS/Nidus for IT" }, {}),
    false,
  );
  assert.equal(
    updater.isWindowsStoreBuild({ platform: "linux", execPath: "/app/bin/nidus-desktop" }, {}),
    false,
  );
});

test("install returns Microsoft Store message when process.windowsStore is true", async () => {
  let fetched = false;
  const descriptor = Object.getOwnPropertyDescriptor(process, "windowsStore");
  Object.defineProperty(process, "windowsStore", { value: true, configurable: true });
  try {
    const result = await updater.install(
      {
        url: EXE_URL,
        fileName: EXE_NAME,
        sha256: "a".repeat(64),
        size: 100,
      },
      (url) => urls.isGitHubReleaseUrl(url),
      () => undefined,
      {
        isPackaged: true,
        platform: "win32",
        fetchImpl: async () => {
          fetched = true;
          return new Response("noop", { status: 200 });
        },
      },
    );
    assert.deepEqual(result, {
      ok: false,
      message: "Updates are handled automatically by the Microsoft Store.",
    });
    assert.equal(fetched, false);
  } finally {
    if (descriptor) Object.defineProperty(process, "windowsStore", descriptor);
    else delete /** @type {{ windowsStore?: boolean }} */ (process).windowsStore;
  }
});

test("install on Windows rejects non-GitHub /files/* URLs before downloading", async () => {
  let fetched = false;
  const result = await updater.install(
    {
      url: "https://nidus.sh/files/t/k17abc123/photo/12345678-1234-1234-1234-1234567890ab?sig=abc",
      fileName: "evil.exe",
      sha256: "a".repeat(64),
      size: 100,
    },
    (url) => urls.isGitHubReleaseUrl(url),
    () => undefined,
    {
      isPackaged: true,
      platform: "win32",
      fetchImpl: async () => {
        fetched = true;
        return new Response("evil", { status: 200 });
      },
    },
  );
  assert.equal(result.ok, false);
  assert.equal(fetched, false);
});

test("install on Windows verifies Ed25519-signed SHA256SUMS.txt before spawning", async () => {
  const { publicKeyPem, privateKeyPem } = generateEd25519Keypair();
  const payload = Buffer.from("signed-windows-installer-bytes");
  const sha256 = crypto.createHash("sha256").update(payload).digest("hex");
  const sumsBuffer = Buffer.from(`${sha256}  ${EXE_NAME}\n`, "utf8");
  const sigText = `${signSums(sumsBuffer, privateKeyPem)}\n`;

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nidus-updater-ok-"));
  try {
    /** @type {{ file: string, args: string[] } | null} */
    let spawned = null;
    let quitCalled = false;

    const result = await updater.install(
      { url: EXE_URL, fileName: EXE_NAME, sha256, size: payload.byteLength },
      (url) => urls.isGitHubReleaseUrl(url),
      () => undefined,
      {
        isPackaged: true,
        platform: "win32",
        windowsStore: false,
        tmpDir: tmpRoot,
        publicKey: publicKeyPem,
        fetchImpl: async (input) => {
          const url = String(input);
          if (url === EXE_URL) return new Response(payload, { status: 200 });
          if (url === `${RELEASE_BASE}/SHA256SUMS.txt`) return new Response(sumsBuffer, { status: 200 });
          if (url === `${RELEASE_BASE}/SHA256SUMS.txt.sig`) return new Response(sigText, { status: 200 });
          return new Response("not found", { status: 404 });
        },
        spawnImpl: /** @type {any} */ ((/** @type {string} */ file, /** @type {string[]} */ args) => {
          spawned = { file, args };
          return { unref() {} };
        }),
        quit: () => {
          quitCalled = true;
        },
      },
    );

    assert.equal(result.ok, true);
    assert.deepEqual(spawned?.args, ["/S", "--force-run"]);
    assert.ok(spawned?.file.endsWith(EXE_NAME));
    assert.equal(quitCalled, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("install on Windows fails closed, deletes temp folder, and never spawns on tampered manifest, bad signature, or hash mismatch", async () => {
  const { publicKeyPem, privateKeyPem } = generateEd25519Keypair();
  const wrongKey = generateEd25519Keypair();
  const payload = Buffer.from("attacker-windows-installer-bytes");
  const attackerHash = crypto.createHash("sha256").update(payload).digest("hex");
  const legitimateHash = crypto.createHash("sha256").update("legitimate-installer-bytes").digest("hex");

  const validLegitSums = Buffer.from(`${legitimateHash}  ${EXE_NAME}\n`, "utf8");
  const validLegitSig = signSums(validLegitSums, privateKeyPem);
  const tamperedSums = Buffer.from(`${attackerHash}  ${EXE_NAME}\n`, "utf8");
  const badSigForAttackerSums = signSums(tamperedSums, wrongKey.privateKeyPem);

  const cases = [
    {
      name: "tampered manifest with signature from original manifest",
      sums: tamperedSums,
      sig: validLegitSig,
      expectedError: /signature isn't valid/i,
    },
    {
      name: "bad signature signed by untrusted key",
      sums: tamperedSums,
      sig: badSigForAttackerSums,
      expectedError: /signature isn't valid/i,
    },
    {
      name: "mismatched hash against valid signed manifest despite matching renderer release.sha256",
      sums: validLegitSums,
      sig: validLegitSig,
      expectedError: /signed release checksum/i,
    },
  ];

  for (const scenario of cases) {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nidus-updater-fail-"));
    try {
      let spawned = false;
      let quitCalled = false;

      const result = await updater.install(
        { url: EXE_URL, fileName: EXE_NAME, sha256: attackerHash, size: payload.byteLength },
        (url) => urls.isGitHubReleaseUrl(url),
        () => undefined,
        {
          isPackaged: true,
          platform: "win32",
          windowsStore: false,
          tmpDir: tmpRoot,
          publicKey: publicKeyPem,
          fetchImpl: async (input) => {
            const url = String(input);
            if (url === EXE_URL) return new Response(payload, { status: 200 });
            if (url === `${RELEASE_BASE}/SHA256SUMS.txt`) return new Response(scenario.sums, { status: 200 });
            if (url === `${RELEASE_BASE}/SHA256SUMS.txt.sig`) return new Response(scenario.sig, { status: 200 });
            return new Response("not found", { status: 404 });
          },
          spawnImpl: /** @type {any} */ (() => {
            spawned = true;
            return { unref() {} };
          }),
          quit: () => {
            quitCalled = true;
          },
        },
      );

      assert.equal(result.ok, false, scenario.name);
      assert.match(result.message ?? "", scenario.expectedError, scenario.name);
      assert.equal(spawned, false, `${scenario.name}: spawn must not be called`);
      assert.equal(quitCalled, false, `${scenario.name}: app.quit must not be called`);
      assert.deepEqual(fs.readdirSync(tmpRoot), [], `${scenario.name}: temp folder must be deleted`);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
});

test("compareSemver rejects downgrades and install handles null release payloads safely", async () => {
  assert.equal(updater.compareSemver("2.0.5", "2.0.4") > 0, true);
  assert.equal(updater.compareSemver("2.0.4", "2.0.4"), 0);
  assert.equal(updater.compareSemver("2.0.3", "2.0.4") < 0, true);
  assert.equal(updater.compareSemver("1.9.9", "2.0.0") < 0, true);

  const badNull = await updater.install(
    /** @type {any} */ (null),
    () => true,
    () => undefined,
    { isPackaged: true, platform: "darwin" },
  );
  assert.equal(badNull.ok, false);
  assert.match(badNull.message ?? "", /isn't valid/i);
});
