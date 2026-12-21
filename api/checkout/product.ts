import { getSupabaseAdmin } from "../../src/server/supabase.ts";
import {
  getQuery,
  methodNotAllowed,
  sendJson,
  type ApiHandler,
} from "../../src/server/http.ts";
import { optionalEnv } from "../../src/server/config.ts";

interface PublicProduct {
  slug: string;
  name: string;
  description: string;
  image_url: string | null;
  price_cents: number;
  original_price_cents: number | null;
  currency: string;
  delivery_object_path: string | null;
}

interface PublicOrderBump {
  slug: string;
  name: string;
  description: string;
  price_cents: number;
  delivery_object_path: string | null;
}

const ORDER_BUMP_SLUG = "lista-de-compras-receitas";

const handler: ApiHandler = async (request, response) => {
  if (request.method !== "GET") {
    methodNotAllowed(response, "GET");
    return;
  }

  const slug = getQuery(request, "slug");
  if (!slug || !/^[a-z0-9-]{1,80}$/.test(slug)) {
    sendJson(response, 400, { error: "invalid_product" });
    return;
  }

  try {
    const { data, error } = await getSupabaseAdmin()
      .from("products")
      .select(
        "slug,name,description,image_url,price_cents,original_price_cents,currency,delivery_object_path",
      )
      .eq("slug", slug)
      .eq("active", true)
      .maybeSingle<PublicProduct>();

    if (error) {
      console.error("checkout_product_lookup_failed", error.code);
      sendJson(response, 503, { error: "checkout_temporarily_unavailable" });
      return;
    }

    if (!data) {
      sendJson(response, 404, { error: "product_not_available" });
      return;
    }

    if (!data.delivery_object_path) {
      sendJson(response, 404, { error: "product_not_available" });
      return;
    }

    let orderBump: PublicOrderBump | null = null;
    if (slug === "50-remedios-naturais") {
      const { data: bumpData, error: bumpError } = await getSupabaseAdmin()
        .from("products")
        .select("slug,name,description,price_cents,delivery_object_path")
        .eq("slug", ORDER_BUMP_SLUG)
        .eq("active", true)
        .maybeSingle<PublicOrderBump>();

      if (bumpError) {
        console.error("checkout_order_bump_lookup_failed", bumpError.code);
        sendJson(response, 503, { error: "checkout_temporarily_unavailable" });
        return;
      }

      if (bumpData?.delivery_object_path) {
        orderBump = bumpData;
      }
    }

    sendJson(response, 200, {
      product: {
        slug: data.slug,
        name: data.name,
        description: data.description,
        image_url: data.image_url,
        price_cents: data.price_cents,
        original_price_cents: data.original_price_cents,
        currency: data.currency,
      },
      orderBump: orderBump
        ? {
            slug: orderBump.slug,
            name: orderBump.name,
            description: orderBump.description,
            price_cents: orderBump.price_cents,
          }
        : null,
      mercadoPagoPublicKey: optionalEnv("MERCADOPAGO_PUBLIC_KEY"),
      pixReceiverName: optionalEnv("PIX_RECEIVER_NAME"),
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : "unknown";
    console.error("checkout_product_configuration_failed", code);
    sendJson(response, 503, { error: "checkout_temporarily_unavailable" });
  }
};

export default handler;
