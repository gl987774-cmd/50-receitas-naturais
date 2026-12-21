import { getMercadoPagoOrder, MercadoPagoError } from "../../src/server/mercadopago.ts";
import {
  persistProviderOrderState,
  type StoredOrder,
} from "../../src/server/order-state.ts";
import {
  getQuery,
  isUuid,
  methodNotAllowed,
  sendJson,
  type ApiHandler,
} from "../../src/server/http.ts";
import { getSupabaseAdmin } from "../../src/server/supabase.ts";

const handler: ApiHandler = async (request, response) => {
  if (request.method !== "GET") {
    methodNotAllowed(response, "GET");
    return;
  }

  const publicToken = getQuery(request, "token");
  if (!isUuid(publicToken)) {
    sendJson(response, 400, { error: "invalid_order_token" });
    return;
  }

  let supabase: ReturnType<typeof getSupabaseAdmin>;
  try {
    supabase = getSupabaseAdmin();
  } catch (error) {
    const code = error instanceof Error ? error.message : "unknown";
    console.error("checkout_status_database_configuration_failed", code);
    sendJson(response, 503, { error: "payment_status_temporarily_unavailable" });
    return;
  }
  let orderResult;
  try {
    orderResult = await supabase
      .from("orders")
      .select(
        "id,public_token,external_reference,total_cents,payment_method,mp_order_id,status,product_id",
      )
      .eq("public_token", publicToken)
      .maybeSingle();
  } catch (error) {
    const code = error instanceof Error ? error.message : "unknown";
    console.error("checkout_status_lookup_request_failed", code);
    sendJson(response, 503, { error: "payment_status_temporarily_unavailable" });
    return;
  }
  const { data: order, error } = orderResult;

  if (error) {
    console.error("checkout_status_lookup_failed", error.code);
    sendJson(response, 503, { error: "payment_status_temporarily_unavailable" });
    return;
  }

  if (!order) {
    sendJson(response, 404, { error: "order_not_found" });
    return;
  }

  let productResult;
  try {
    productResult = await supabase
      .from("products")
      .select("slug,name")
      .eq("id", order.product_id)
      .maybeSingle();
  } catch (requestError) {
    const code = requestError instanceof Error ? requestError.message : "unknown";
    console.error("checkout_status_product_lookup_request_failed", code);
    sendJson(response, 503, { error: "payment_status_temporarily_unavailable" });
    return;
  }
  const { data: product, error: productError } = productResult;

  if (productError || !product) {
    console.error("checkout_status_product_lookup_failed", productError?.code ?? "not_found");
    sendJson(response, 503, { error: "payment_status_temporarily_unavailable" });
    return;
  }

  if (!order.mp_order_id || order.status === "approved") {
    try {
      const deliveries =
        order.status === "approved"
          ? await getDeliveryLinks(supabase, order.id, order.product_id)
          : [];
      sendJson(response, 200, {
        status: order.status,
        deliveries,
        productName: product.name,
        productSlug: product.slug,
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : "unknown";
      console.error("checkout_delivery_link_creation_failed", code);
      sendJson(response, 503, { error: "delivery_temporarily_unavailable" });
    }
    return;
  }

  try {
    const providerOrder = await getMercadoPagoOrder(order.mp_order_id);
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
      console.error("checkout_status_provider_response_mismatch");
      sendJson(response, 502, { error: "payment_status_temporarily_unavailable" });
      return;
    }

    const deliveries =
      state.status === "approved"
        ? await getDeliveryLinks(supabase, order.id, order.product_id)
        : [];
    sendJson(response, 200, {
      status: state.status,
      deliveries,
      productName: product.name,
      productSlug: product.slug,
      pix:
        order.payment_method === "pix"
          ? {
              code:
                providerOrder.transactions?.payments?.[0]?.payment_method
                  ?.qr_code ?? null,
              qrCodeBase64:
                providerOrder.transactions?.payments?.[0]?.payment_method
                  ?.qr_code_base64 ?? null,
            }
          : null,
    });
  } catch (error) {
    if (error instanceof MercadoPagoError) {
      console.error(
        "checkout_status_provider_lookup_failed",
        error.statusCode,
        error.errorCode,
        error.causeCodes,
        error.validationCodes,
        error.responseKeys,
        error.requestId,
      );
    } else {
      const code = error instanceof Error ? error.message : "unknown";
      console.error("checkout_status_reconciliation_failed", code);
    }
    sendJson(response, 502, { error: "payment_status_temporarily_unavailable" });
  }
};

interface DeliveryLink {
  productName: string;
  deliveryUrl: string;
}

async function getDeliveryLinks(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  orderId: string,
  primaryProductId: string,
): Promise<DeliveryLink[]> {
  const { data: items, error: itemsError } = await supabase
    .from("order_items")
    .select("product_id,product_name")
    .eq("order_id", orderId)
    .order("created_at", { ascending: true });

  if (itemsError) {
    throw new Error(`delivery_order_items_lookup_failed:${itemsError.code}`);
  }

  const productsToDeliver = items?.length
    ? items
    : [{ product_id: primaryProductId, product_name: null }];
  const productIds = [...new Set(productsToDeliver.map((item) => item.product_id))];
  const { data: products, error: productsError } = await supabase
    .from("products")
    .select("id,name,delivery_object_path")
    .in("id", productIds);

  if (productsError) {
    throw new Error(`delivery_products_lookup_failed:${productsError.code}`);
  }

  const productById = new Map((products ?? []).map((product) => [product.id, product]));
  const links: DeliveryLink[] = [];

  for (const item of productsToDeliver) {
    const product = productById.get(item.product_id);
    if (!product?.delivery_object_path) {
      throw new Error(`delivery_product_not_deliverable:${item.product_id}`);
    }

    const { data, error: signingError } = await supabase.storage
      .from("digital-products")
      .createSignedUrl(product.delivery_object_path, 300);
    if (signingError || !data?.signedUrl) {
      throw new Error(`delivery_link_creation_failed:${signingError?.name ?? "unknown"}`);
    }

    links.push({
      productName: item.product_name ?? product.name,
      deliveryUrl: data.signedUrl,
    });
  }

  return links;
}

export default handler;
