import assert from "node:assert/strict";
import test from "node:test";
import {
  createMercadoPagoOrder,
  MercadoPagoError,
} from "../src/server/mercadopago.ts";

test("records safe Mercado Pago error codes and request ID", async () => {
  const previous = {
    token: process.env.MERCADOPAGO_ACCESS_TOKEN,
    paymentEnvironment: process.env.PAYMENT_ENVIRONMENT,
    vercelEnvironment: process.env.VERCEL_ENV,
    fetch: globalThis.fetch,
  };

  try {
    process.env.MERCADOPAGO_ACCESS_TOKEN = "test-token";
    process.env.PAYMENT_ENVIRONMENT = "test";
    delete process.env.VERCEL_ENV;
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          error: { code: "bad_request" },
          cause: [{ code: "account_not_authorized" }],
          errors: [
            { code: "missing_field", message: "Sensitive field value" },
          ],
        }),
        {
          status: 400,
          headers: { "x-request-id": "request-123" },
        },
      );

    await assert.rejects(
      createMercadoPagoOrder("idempotency-key", {}),
      (error: unknown) => {
        assert.ok(error instanceof MercadoPagoError);
        assert.equal(error.statusCode, 400);
        assert.equal(error.errorCode, "bad_request");
        assert.deepEqual(error.causeCodes, ["account_not_authorized"]);
        assert.deepEqual(error.validationCodes, ["missing_field"]);
        assert.deepEqual(error.responseKeys, ["error", "cause", "errors"]);
        assert.equal(error.requestId, "request-123");
        return true;
      },
    );
  } finally {
    if (previous.token === undefined) delete process.env.MERCADOPAGO_ACCESS_TOKEN;
    else process.env.MERCADOPAGO_ACCESS_TOKEN = previous.token;
    if (previous.paymentEnvironment === undefined) delete process.env.PAYMENT_ENVIRONMENT;
    else process.env.PAYMENT_ENVIRONMENT = previous.paymentEnvironment;
    if (previous.vercelEnvironment === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previous.vercelEnvironment;
    globalThis.fetch = previous.fetch;
  }
});
