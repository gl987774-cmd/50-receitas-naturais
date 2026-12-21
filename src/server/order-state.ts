import type { Database } from "./database.types.ts";
import type { MercadoPagoOrder } from "./mercadopago.ts";
import { getSupabaseAdmin } from "./supabase.ts";

type OrderStatus = Database["public"]["Tables"]["orders"]["Row"]["status"];
type SupabaseAdmin = ReturnType<typeof getSupabaseAdmin>;

export interface StoredOrder {
  id: string;
  external_reference: string;
  total_cents: number;
  payment_method: "pix" | "card";
}

export interface ProviderOrderState {
  status: OrderStatus;
  statusDetail: string | null;
  paymentId: string | null;
  paymentStatusDetail: string | null;
}

function amountFromCents(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

function mapNonfinalStatus(status: unknown): OrderStatus {
  if (status === "cancelled") return "cancelled";
  if (status === "expired") return "expired";
  if (status === "failed") return "rejected";
  return "pending";
}

export function readProviderOrderState(
  providerOrder: MercadoPagoOrder,
  order: StoredOrder,
): ProviderOrderState | null {
  const expectedAmount = amountFromCents(order.total_cents);
  if (
    providerOrder.external_reference !== order.external_reference ||
    providerOrder.total_amount !== expectedAmount
  ) {
    return null;
  }

  const payment = providerOrder.transactions?.payments?.[0];
  if (
    payment &&
    typeof payment.amount === "string" &&
    payment.amount !== expectedAmount
  ) {
    return null;
  }

  let status: OrderStatus = mapNonfinalStatus(providerOrder.status);
  if (
    providerOrder.status === "processed" &&
    payment?.status === "processed" &&
    payment.amount === expectedAmount &&
    providerOrder.total_paid_amount === expectedAmount
  ) {
    status = "approved";
  } else if (
    payment?.status === "refunded" ||
    payment?.status === "charged_back"
  ) {
    status = "refunded";
  }

  return {
    status,
    statusDetail:
      typeof providerOrder.status_detail === "string"
        ? providerOrder.status_detail
        : null,
    paymentId: typeof payment?.id === "string" ? payment.id : null,
    paymentStatusDetail:
      typeof payment?.status_detail === "string"
        ? payment.status_detail
        : null,
  };
}

export async function persistProviderOrderState(
  supabase: SupabaseAdmin,
  order: StoredOrder,
  providerOrder: MercadoPagoOrder,
): Promise<ProviderOrderState | null> {
  const state = readProviderOrderState(providerOrder, order);
  if (!state || typeof providerOrder.id !== "string") {
    return null;
  }

  const now = new Date().toISOString();
  const { error: orderError } = await supabase
    .from("orders")
    .update({
      mp_order_id: providerOrder.id,
      mp_status:
        typeof providerOrder.status === "string" ? providerOrder.status : null,
      mp_status_detail: state.statusDetail,
      status: state.status,
      paid_at: state.status === "approved" ? now : null,
      updated_at: now,
    })
    .eq("id", order.id);

  if (orderError) {
    throw new Error(`order_state_save_failed:${orderError.code}`);
  }

  if (state.paymentId) {
    const { error: paymentError } = await supabase
      .from("payments")
      .upsert(
        {
          order_id: order.id,
          payment_method: order.payment_method,
          mp_payment_id: state.paymentId,
          status: state.status,
          status_detail: state.paymentStatusDetail,
          amount_cents: order.total_cents,
          updated_at: now,
        },
        { onConflict: "mp_payment_id" },
      );

    if (paymentError) {
      throw new Error(`payment_state_save_failed:${paymentError.code}`);
    }
  }

  return state;
}
