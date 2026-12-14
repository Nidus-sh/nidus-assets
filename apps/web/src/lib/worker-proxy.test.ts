import assert from "node:assert/strict";
import test from "node:test";
import {
  applyWorkerProof,
  buildWorkerProofHeaders,
  WORKER_CLIENT_IP_HEADER,
  WORKER_PROOF_HEADER,
} from "./worker-proxy.ts";

test("applyWorkerProof strips spoofed proof and client IP headers and stamps real Cloudflare IP", () => {
  const incoming = new Request("https://acme.nidus.sh/api/auth/sign-in/email", {
    method: "POST",
    headers: {
      [WORKER_PROOF_HEADER]: "forged-proof",
      [WORKER_CLIENT_IP_HEADER]: "1.2.3.4",
      "cf-connecting-ip": " 203.0.113.9 ",
    },
    body: JSON.stringify({ email: "ada@acme.example" }),
  });

  const stamped = applyWorkerProof(incoming, "real-proof");
  assert.equal(stamped.headers.get(WORKER_PROOF_HEADER), "real-proof");
  assert.equal(stamped.headers.get(WORKER_CLIENT_IP_HEADER), "203.0.113.9");
  assert.equal(stamped.method, "POST");
});

test("applyWorkerProof strips spoofed headers even when no proof secret is configured", () => {
  const incoming = new Request("https://acme.nidus.sh/api/auth/get-session", {
    headers: {
      [WORKER_PROOF_HEADER]: "forged",
      [WORKER_CLIENT_IP_HEADER]: "10.0.0.1",
      "cf-connecting-ip": "203.0.113.9",
    },
  });

  const cleaned = applyWorkerProof(incoming, null);
  assert.equal(cleaned.headers.get(WORKER_PROOF_HEADER), null);
  assert.equal(cleaned.headers.get(WORKER_CLIENT_IP_HEADER), null);
});

test("buildWorkerProofHeaders returns empty object without proof and includes IP when present", () => {
  const withIp = new Request("https://nidus.sh/api/v1/assets", {
    headers: { "cf-connecting-ip": "198.51.100.4" },
  });
  assert.deepEqual(buildWorkerProofHeaders(withIp, null), {});
  assert.deepEqual(buildWorkerProofHeaders(withIp, "tok"), {
    [WORKER_PROOF_HEADER]: "tok",
    [WORKER_CLIENT_IP_HEADER]: "198.51.100.4",
  });

  const withoutIp = new Request("https://nidus.sh/api/v1/assets");
  assert.deepEqual(buildWorkerProofHeaders(withoutIp, "tok"), {
    [WORKER_PROOF_HEADER]: "tok",
  });
});
