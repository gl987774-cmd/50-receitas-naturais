import {
  createMercadoPagoOrder,
  MercadoPagoError,
} from "../../src/server/mercadopago.ts";
import { parseBrazilianWhatsApp } from "../../src/server/brazilian-whatsapp.ts";
import type { Database } from "../../src/server/database.types.ts";
import { persistProviderOrderState } from "../../src/server/order-state.ts";
import { consumeCheckoutRateLimit } from "../../src/server/rate-limit.ts";
import { getSupabaseAdmin } from "../../src/server/supabase.ts";
import {
  isRecord,
  isUuid,
  methodNotAllowed,
  readJsonBody,
  sendJson,
  type ApiHandler,
} from "../../src/server/http.ts";

interface CheckoutOrder {
  id: string;
  public_token: string;
  external_reference: string;
  total_cents: number;
  payment_method: "pix" | "card";
}

interface CardTokenData {
  token: string;
  paymentMethodId: string;
  paymentTypeId: "credit_card";
  installments: number;
  identificationType: string;
  identificationNumber: string;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isCheckoutOrder(value: unknown): value is CheckoutOrder {
  return (
    isRecord(value) &&
    isUuid(value.id) &&
    isUuid(value.public_token) &&
    typeof value.external_reference === "string" &&
    typeof value.total_cents === "number" &&
    Number.isInteger(value.total_cents) &&
    (value.payment_method === "pix" || value.payment_method === "card")
  );
}

function parseCardToken(value: unknown): CardTokenData | null {
  if (!isRecord(value)) {
    return null;
  }

  const {
    token,
    paymentMethodId,
    paymentTypeId,
    installments,
    identificationType,
    identificationNumber,
  } = value;
  const validIdentification =
    (identificationType === "CPF" &&
      typeof identificationNumber === "string" &&
      /^\d{11}$/.test(identificationNumber)) ||
    (identificationType === "CNPJ" &&
      typeof identificationNumber === "string" &&
      /^\d{14}$/.test(identificationNumber));
  if (
    typeof token !== "string" ||
    token.length < 8 ||
    token.length > 2048 ||
    typeof paymentMethodId !== "string" ||
    !/^[a-z0-9_-]{2,40}$/i.test(paymentMethodId) ||
    paymentTypeId !== "credit_card" ||
    !Number.isInteger(installments) ||
    typeof installments !== "number" ||
    installments < 1 ||
    installments > 24 ||
    !validIdentification
  ) {
    return null;
  }

  return {
    token,
    paymentMethodId,
    paymentTypeId,
    installments,
    identificationType,
    identificationNumber,
  };
}

function moneyFromCents(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

function splitName(fullName: string): { firstName: string; lastName: string } {
  const [firstName, ...rest] = fullName.trim().split(/\s+/);
  return { firstName, lastName: rest.join(" ") || firstName };
}

const handler: ApiHandler = async (request, response) => {
  if (request.method !== "POST") {
    methodNotAllowed(response, "POST");
    return;
  }

  let body: unknown;
  try {
    body = await readJsonBody(request);
  } catch {
    sendJson(response, 400, { error: "invalid_request_body" });
    return;
  }

  if (!isRecord(body) || !isRecord(body.buyer)) {
    sendJson(response, 400, { error: "invalid_checkout_details" });
    return;
  }

  if (
    "cardNumber" in body ||
    "cvv" in body ||
    "securityCode" in body ||
    "expirationDate" in body
  ) {
    sendJson(response, 400, { error: "raw_card_data_not_accepted" });
    return;
  }

  const slug = body.slug;
  const idempotencyKey = body.idempotencyKey;
  const paymentMethod = body.paymentMethod;
  const includeOrderBump = body.includeOrderBump === true;
  const buyerName =
    typeof body.buyer.name === "string" ? body.buyer.name.trim() : "";
  const buyerEmail =
    typeof body.buyer.email === "string"
      ? body.buyer.email.trim().toLowerCase()
      : "";
  const whatsapp = parseBrazilianWhatsApp(body.buyer.whatsapp);

  if (
    typeof slug !== "string" ||
    !/^[a-z0-9-]{1,80}$/.test(slug) ||
    !isUuid(idempotencyKey) ||
    (paymentMethod !== "pix" && paymentMethod !== "card") ||
    ("includeOrderBump" in body && typeof body.includeOrderBump !== "boolean") ||
    buyerName.length < 2 ||
    buyerName.length > 120 ||
    buyerEmail.length > 254 ||
    !EMAIL_PATTERN.test(buyerEmail) ||
    !whatsapp.valid
  ) {
    sendJson(response, 400, { error: "invalid_checkout_details" });
    return;
  }

  const card = paymentMethod === "card" ? parseCardToken(body.card) : null;
  if (paymentMethod === "card" && !card) {
    sendJson(response, 400, { error: "invalid_card_details" });
    return;
  }

  if (isRecord(body.card)) {
    const allowedCardFields = new Set([
      "token",
      "paymentMethodId",
      "paymentTypeId",
      "installments",
      "identificationType",
      "identificationNumber",
    ]);
    if (Object.keys(body.card).some((key) => !allowedCardFields.has(key))) {
      sendJson(response, 400, { error: "raw_card_data_not_accepted" });
      return;
    }
  }

  let supabase: ReturnType<typeof getSupabaseAdmin>;
  try {
    supabase = getSupabaseAdmin();
  } catch (error) {
    const code = error instanceof Error ? error.message : "unknown";
    console.error("checkout_database_configuration_failed", code);
    sendJson(response, 503, { error: "checkout_temporarily_unavailable" });
    return;
  }

  let withinRateLimit: boolean;
  try {
    withinRateLimit = await consumeCheckoutRateLimit(request, supabase);
  } catch (error) {
    const code = error instanceof Error ? error.message : "unknown";
    console.error("checkout_rate_limit_unavailable", code);
    sendJson(response, 503, { error: "checkout_temporarily_unavailable" });
    return;
  }

  if (!withinRateLimit) {
    response.setHeader("Retry-After", "60");
    sendJson(response, 429, { error: "too_many_requests" });
    return;
  }

  let orderData:
    | Database["public"]["Functions"]["create_pending_checkout_order"]["Returns"]
    | null = null;
  let orderError: { message: string; code: string } | null = null;
  try {
    const result = await supabase.rpc("create_pending_checkout_order", {
      p_idempotency_key: idempotencyKey,
      p_product_slug: slug,
      p_buyer_name: buyerName,
      p_buyer_email: buyerEmail,
      p_buyer_whatsapp: whatsapp.phone.e164,
      p_payment_method: paymentMethod,
      p_include_order_bump: includeOrderBump,
    });
    orderData = result.data;
    orderError = result.error;
  } catch (error) {
    const code = error instanceof Error ? error.message : "unknown";
    console.error("checkout_order_reservation_request_failed", code);
    sendJson(response, 503, { error: "checkout_temporarily_unavailable" });
    return;
  }

  if (orderError) {
    if (
      orderError.message.includes("product_not_available") ||
      orderError.message.includes("product_not_deliverable") ||
      orderError.message.includes("order_bump_not_available")
    ) {
      sendJson(response, 404, { error: "product_not_available" });
      return;
    }
    if (orderError.message.includes("idempotency_key_conflict")) {
      sendJson(response, 409, { error: "checkout_session_conflict" });
      return;
    }
    console.error("checkout_order_reservation_failed", orderError.code);
    sendJson(response, 503, { error: "checkout_temporarily_unavailable" });
    return;
  }

  if (!isCheckoutOrder(orderData)) {
    console.error("checkout_order_reservation_returned_invalid_data");
    sendJson(response, 503, { error: "checkout_temporarily_unavailable" });
    return;
  }

  const amount = moneyFromCents(orderData.total_cents);
  const payer: Record<string, unknown> =
    paymentMethod === "pix"
      ? { email: buyerEmail }
      : {
          email: buyerEmail,
          ...splitName(buyerName),
          phone: {
            area_code: whatsapp.phone.area_code,
            number: whatsapp.phone.number,
          },
        };
  const paymentMethodPayload: Record<string, unknown> =
    paymentMethod === "pix"
      ? { id: "pix", type: "bank_transfer" }
      : {
          id: card?.paymentMethodId,
          type: card?.paymentTypeId,
          token: card?.token,
          installments: card?.installments,
        };

  if (card) {
    payer.identification = {
      type: card.identificationType,
      number: card.identificationNumber,
    };
  }

  let providerOrder;
  try {
    providerOrder = await createMercadoPagoOrder(orderData.id, {
      type: "online",
      processing_mode: "automatic",
      total_amount: amount,
      external_reference: orderData.external_reference,
      payer,
      transactions: {
        payments: [
          {
            amount,
            payment_method: paymentMethodPayload,
          },
        ],
      },
    });
  } catch (error) {
    if (error instanceof MercadoPagoError) {
      console.error(
        "mercado_pago_order_creation_failed",
        error.statusCode,
        error.errorCode,
        error.causeCodes,
        error.validationCodes,
        error.responseKeys,
        error.requestId,
      );
      sendJson(response, 502, { error: "payment_provider_unavailable" });
      return;
    }
    const code = error instanceof Error ? error.message : "unknown";
    console.error("mercado_pago_order_configuration_failed", code);
    sendJson(response, 503, { error: "checkout_temporarily_unavailable" });
    return;
  }

  let state;
  try {
    state = await persistProviderOrderState(supabase, orderData, providerOrder);
  } catch (error) {
    const code = error instanceof Error ? error.message : "unknown";
    console.error("checkout_provider_order_state_save_failed", code);
    sendJson(response, 503, { error: "payment_status_temporarily_unavailable" });
    return;
  }

  if (!state) {
    console.error("mercado_pago_order_response_mismatch");
    sendJson(response, 502, { error: "payment_provider_invalid_response" });
    return;
  }

  sendJson(response, 201, {
    publicToken: orderData.public_token,
    status: state.status,
    ...(paymentMethod === "pix"
      ? {
          pix: {
            code:
              providerOrder.transactions?.payments?.[0]?.payment_method
                ?.qr_code ?? null,
            qrCodeBase64:
              providerOrder.transactions?.payments?.[0]?.payment_method
                ?.qr_code_base64 ?? null,
            ticketUrl:
              providerOrder.transactions?.payments?.[0]?.payment_method
                ?.ticket_url ?? null,
          },
        }
      : {}),
  });
};

export default handler;
