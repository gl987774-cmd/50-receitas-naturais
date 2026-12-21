import assert from "node:assert/strict";
import test from "node:test";
import {
  readProviderOrderState,
  type StoredOrder,
} from "../src/server/order-state.ts";
import type { MercadoPagoOrder } from "../src/server/mercadopago.ts";

const order: StoredOrder = {
  id: "006a3f16-8f24-43e0-8d56-59a0e3508d93",
  external_reference: "006a3f16-8f24-43e0-8d56-59a0e3508d93",
  total_cents: 3490,
  payment_method: "pix",
};

function providerOrder(overrides: Partial<MercadoPagoOrder> = {}): MercadoPagoOrder {
  return {
    id: "ORD01JABCDEF",
    external_reference: order.external_reference,
    total_amount: "34.90",
    total_paid_amount: "34.90",
    status: "processed",
    transactions: {
      payments: [
        {
          id: "PAY01JABCDEF",
          amount: "34.90",
          status: "processed",
        },
      ],
    },
    ...overrides,
  };
}

test("marks an order approved only when the provider confirms the full amount", () => {
  assert.equal(readProviderOrderState(providerOrder(), order)?.status, "approved");
  assert.equal(
    readProviderOrderState(
      providerOrder({ total_paid_amount: "0.00" }),
      order,
    )?.status,
    "pending",
  );
  assert.equal(
    readProviderOrderState(
      providerOrder({
        transactions: { payments: [{ amount: "34.90", status: "pending" }] },
      }),
      order,
    )?.status,
    "pending",
  );
});

test("rejects provider orders with mismatched references or amounts", () => {
  assert.equal(
    readProviderOrderState(
      providerOrder({ external_reference: "another-order" }),
      order,
    ),
    null,
  );
  assert.equal(
    readProviderOrderState(providerOrder({ total_amount: "99.99" }), order),
    null,
  );
});
