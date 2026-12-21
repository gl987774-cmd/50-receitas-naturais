import { getMercadoPagoOrder, MercadoPagoError } from "../../src/server/mercadopago.ts";
import {
  persistProviderOrderState,
  type StoredOrder,
} from "../../src/server/order-state.ts";
import {
  getQuery,
  isRecord,
  readJsonBody,
  sendJson,
  type ApiHandler,
} from "../../src/server/http.ts";
import { requiredEnv } from "../../src/server/config.ts";
import { getSupabaseAdmin } from "../../src/server/supabase.ts";
import { verifyWebhookSignature } from "../../src/server/webhook-signature.ts";

function headerValue(
  value: string | string[] | undefined,
): string | undefined {
  return typeof value === "string" ? value : undefined;
}

const handler: ApiHandler = async (request, response) => {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    response.statusCode = 405;
    response.end();
    return;
  }

  let body: unknown;
  try {
    body = await readJsonBody(request);
  } catch {
    sendJson(response, 400, { error: "invalid_notification" });
    return;
  }

  if (!isRecord(body) || !isRecord(body.data)) {
    sendJson(response, 400, { error: "invalid_notification" });
    return;
  }

  const bodyDataId = body.data.id;
  const queryDataId = getQuery(request, "data.id") ?? getQuery(request, "data_id");
  const dataId = typeof bodyDataId === "string" ? bodyDataId : null;
  if (
    !dataId ||
    !queryDataId ||
    dataId.toLowerCase() !== queryDataId.toLowerCase()
  ) {
    sendJson(response, 400, { error: "invalid_notification" });
    return;
  }

  let signatureIsValid = false;
  try {
    signatureIsValid = verifyWebhookSignature(
      headerValue(request.headers["x-signature"]),
      headerValue(request.headers["x-request-id"]),
      queryDataId,
      requiredEnv("MERCADOPAGO_WEBHOOK_SECRET"),
    );
  } catch (error) {
    const code = error instanceof Error ? error.message : "unknown";
    console.error("mercado_pago_webhook_configuration_failed", code);
    sendJson(response, 503, { error: "webhook_temporarily_unavailable" });
    return;
  }

  if (!signatureIsValid) {
    sendJson(response, 401, { error: "invalid_webhook_signature" });
    return;
  }

  const eventId =
    typeof body.id === "string" || typeof body.id === "number"
      ? String(body.id)
      : null;
  if (!eventId || eventId.length > 128) {
    sendJson(response, 400, { error: "invalid_notification" });
    return;
  }

  const topic =
    getQuery(request, "topic") ??
    (typeof body.type === "string" ? body.type : null);
  const isOrderNotification = topic === "orders" || topic === "order";
  if (!isOrderNotification) {
    sendJson(response, 200, { received: true });
    return;
  }

  let supabase: ReturnType<typeof getSupabaseAdmin>;
  try {
    supabase = getSupabaseAdmin();
  } catch (error) {
    const code = error instanceof Error ? error.message : "unknown";
    console.error("webhook_database_configuration_failed", code);
    sendJson(response, 503, { error: "webhook_temporarily_unavailable" });
    return;
  }
  const normalizedDataId = queryDataId.toLowerCase();
  let insertError;
  let eventResult;
  try {
    const result = await supabase
      .from("webhook_events")
      .upsert(
        {
          id: eventId,
          topic: "orders",
          resource_id: normalizedDataId,
          processed_at: null,
        },
        { onConflict: "id", ignoreDuplicates: true },
      );
    insertError = result.error;
    eventResult = await supabase
      .from("webhook_events")
      .select("topic,resource_id,processed_at")
      .eq("id", eventId)
      .maybeSingle();
  } catch (error) {
    const code = error instanceof Error ? error.message : "unknown";
    console.error("webhook_event_reservation_failed", code);
    sendJson(response, 503, { error: "webhook_temporarily_unavailable" });
    return;
  }

  if (insertError) {
    console.error("webhook_event_record_failed", insertError.code);
    sendJson(response, 503, { error: "webhook_temporarily_unavailable" });
    return;
  }

  const { data: event, error: eventError } = eventResult;

  if (eventError || !event) {
    console.error("webhook_event_lookup_failed", eventError?.code ?? "not_found");
    sendJson(response, 503, { error: "webhook_temporarily_unavailable" });
    return;
  }

  if (event.topic !== "orders" || event.resource_id !== normalizedDataId) {
    sendJson(response, 409, { error: "webhook_event_conflict" });
    return;
  }

  if (event.processed_at) {
    sendJson(response, 200, { received: true });
    return;
  }

  try {
    const providerOrder = await getMercadoPagoOrder(queryDataId);
    if (providerOrder.id?.toLowerCase() !== normalizedDataId) {
      console.error("webhook_provider_order_id_mismatch");
      sendJson(response, 200, { received: true });
      return;
    }
    const externalReference = providerOrder.external_reference;
    if (typeof externalReference !== "string") {
      console.error("webhook_provider_order_missing_reference");
      sendJson(response, 200, { received: true });
      return;
    }

    const { data: order, error: orderError } = await supabase
      .from("orders")
      .select("id,external_reference,total_cents,payment_method")
      .eq("external_reference", externalReference)
      .maybeSingle();

    if (orderError) {
      console.error("webhook_order_lookup_failed", orderError.code);
      sendJson(response, 503, { error: "webhook_temporarily_unavailable" });
      return;
    }

    if (order) {
      const storedOrder: StoredOrder = {
        id: order.id,
        external_reference: order.external_reference,
        total_cents: order.total_cents,
        payment_method: order.payment_method,
      };
      const state = await persistProviderOrderState(
        supabase,
        storedOrder,
        providerOrder,
      );
      if (!state) {
        console.error("webhook_provider_order_mismatch");
        sendJson(response, 200, { received: true });
        return;
      }
    }

    const { error: markProcessedError } = await supabase
      .from("webhook_events")
      .update({ processed_at: new Date().toISOString() })
      .eq("id", eventId);

    if (markProcessedError) {
      console.error("webhook_event_completion_failed", markProcessedError.code);
      sendJson(response, 503, { error: "webhook_temporarily_unavailable" });
      return;
    }

    sendJson(response, 200, { received: true });
  } catch (error) {
    if (error instanceof MercadoPagoError) {
      console.error(
        "webhook_provider_lookup_failed",
        error.statusCode,
        error.errorCode,
      );
    } else {
      const code = error instanceof Error ? error.message : "unknown";
      console.error("webhook_order_reconciliation_failed", code);
    }
    sendJson(response, 503, { error: "webhook_temporarily_unavailable" });
  }
};

export default handler;
