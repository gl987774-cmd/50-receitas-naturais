import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { verifyWebhookSignature } from "../src/server/webhook-signature.ts";

const secret = "local-test-secret";
const requestId = "request-123";
const dataId = "ORD01JABCDEF";
const timestamp = "1704908010";

function signatureFor(id: string): string {
  const manifest = `id:${id.toLowerCase()};request-id:${requestId};ts:${timestamp};`;
  const hash = createHmac("sha256", secret).update(manifest).digest("hex");
  return `ts=${timestamp},v1=${hash}`;
}

test("validates the signed Mercado Pago webhook manifest", () => {
  assert.equal(
    verifyWebhookSignature(
      signatureFor(dataId),
      requestId,
      dataId,
      secret,
    ),
    true,
  );
});

test("rejects altered, incomplete, and ambiguous signatures", () => {
  assert.equal(
    verifyWebhookSignature(
      signatureFor(dataId),
      requestId,
      `${dataId}X`,
      secret,
    ),
    false,
  );
  assert.equal(
    verifyWebhookSignature(`ts=${timestamp}`, requestId, dataId, secret),
    false,
  );
  assert.equal(
    verifyWebhookSignature(
      `${signatureFor(dataId)},v1=${"0".repeat(64)}`,
      requestId,
      dataId,
      secret,
    ),
    false,
  );
});
