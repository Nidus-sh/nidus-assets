// @ts-check
const test = require("node:test");
const assert = require("node:assert/strict");
const networkScanner = require("../src/network-scanner");

test("sanitizeScanInput validates CIDRs, deduplicates, clamps limits, and rejects bad subnets", () => {
  const valid = networkScanner.sanitizeScanInput({
    subnets: ["10.0.10.0/24", "10.0.10.0/24", " 192.168.1.0/24 "],
    snmpCommunity: "  private  ",
    snmpPort: 99999,
    snmpTimeoutMs: 50,
    mdnsWaitMs: 25000,
    concurrency: 500,
    exclude: ["10.0.10.1", ""],
    enableArp: true,
    enableSnmp: false,
  });
  assert.equal(valid.ok, true);
  if (!valid.ok) return;
  assert.deepEqual(valid.options, {
    subnets: ["10.0.10.0/24", "192.168.1.0/24"],
    snmpCommunity: "private",
    snmpPort: 65535,
    snmpTimeoutMs: 300,
    mdnsWaitMs: 10000,
    concurrency: 64,
    enableArp: true,
    enableSnmp: false,
    enableMdns: true,
    enableReverseDns: true,
    exclude: ["10.0.10.1"],
  });

  const badCidr = networkScanner.sanitizeScanInput({ subnets: ["10.0.0.0/8"] });
  assert.equal(badCidr.ok, false);

  const tooMany = networkScanner.sanitizeScanInput({
    subnets: Array.from({ length: 17 }, (_, i) => `10.0.${i}.0/24`),
  });
  assert.equal(tooMany.ok, false);
});

test("status reads the built network-scanner bundle when present", () => {
  const info = networkScanner.status();
  assert.equal(info.available, true);
  assert.equal(typeof info.hostName, "string");
  assert.ok(Array.isArray(info.detectedSubnets));

  const missing = networkScanner.status(null);
  assert.equal(missing.available, false);
});

test("scan enforces single-flight locking, streams progress, and supports cancel", async () => {
  /** @type {Array<{ stage: string, message: string }>} */
  const events = [];
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = () => resolve(undefined);
  });

  const fakeBundle = {
    detectLocalSubnets: () => ["10.0.10.0/24"],
    runNetworkScan: async (/** @type {Record<string, unknown>} */ opts) => {
      const onProgress = /** @type {(e: { stage: string, message: string }) => void} */ (opts.onProgress);
      const signal = /** @type {AbortSignal} */ (opts.signal);
      onProgress({ stage: "init", message: "Starting" });
      await new Promise((resolve, reject) => {
        const onAbort = () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        };
        if (signal.aborted) return onAbort();
        signal.addEventListener("abort", onAbort, { once: true });
        void gate.then(() => {
          signal.removeEventListener("abort", onAbort);
          resolve(undefined);
        });
      });
      return { subnets: ["10.0.10.0/24"], durationMs: 5, devices: [] };
    },
  };

  const first = networkScanner.scan({ subnets: ["10.0.10.0/24"] }, (e) => events.push(e), { bundle: fakeBundle });
  // Give the async scan a tick to enter runNetworkScan
  await new Promise((resolve) => setTimeout(resolve, 10));

  // Second concurrent scan is rejected
  const second = await networkScanner.scan({ subnets: ["10.0.10.0/24"] }, undefined, { bundle: fakeBundle });
  assert.equal(second.ok, false);
  if (!second.ok) assert.match(second.message, /already running/i);

  // Cancel aborts the active scan cleanly
  const cancelled = networkScanner.cancel();
  assert.deepEqual(cancelled, { ok: true, cancelled: true });

  const firstResult = await first;
  assert.equal(firstResult.ok, false);
  if (!firstResult.ok) assert.equal(firstResult.cancelled, true);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.stage, "init");

  // Next scan can run normally once unlocked
  release();
  const third = await networkScanner.scan({ subnets: ["10.0.10.0/24"] }, undefined, { bundle: fakeBundle });
  assert.equal(third.ok, true);
});
