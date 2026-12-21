import assert from "node:assert/strict";
import test from "node:test";
import { mercadoPagoAccessToken } from "../src/server/config.ts";

test("keeps live Mercado Pago credentials out of local and preview environments", () => {
  const previous = {
    token: process.env.MERCADOPAGO_ACCESS_TOKEN,
    paymentEnvironment: process.env.PAYMENT_ENVIRONMENT,
    vercelEnvironment: process.env.VERCEL_ENV,
  };

  try {
    process.env.MERCADOPAGO_ACCESS_TOKEN = "test-token";
    process.env.PAYMENT_ENVIRONMENT = "test";
    delete process.env.VERCEL_ENV;
    assert.equal(mercadoPagoAccessToken(), "test-token");

    process.env.PAYMENT_ENVIRONMENT = "production";
    assert.throws(() => mercadoPagoAccessToken(), /payment_environment_mismatch/);

    process.env.VERCEL_ENV = "preview";
    assert.throws(() => mercadoPagoAccessToken(), /payment_environment_mismatch/);

    process.env.VERCEL_ENV = "production";
    assert.equal(mercadoPagoAccessToken(), "test-token");
    process.env.PAYMENT_ENVIRONMENT = "test";
    assert.throws(() => mercadoPagoAccessToken(), /payment_environment_mismatch/);
  } finally {
    if (previous.token === undefined) delete process.env.MERCADOPAGO_ACCESS_TOKEN;
    else process.env.MERCADOPAGO_ACCESS_TOKEN = previous.token;
    if (previous.paymentEnvironment === undefined) delete process.env.PAYMENT_ENVIRONMENT;
    else process.env.PAYMENT_ENVIRONMENT = previous.paymentEnvironment;
    if (previous.vercelEnvironment === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previous.vercelEnvironment;
  }
});
