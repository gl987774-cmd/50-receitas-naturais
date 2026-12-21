export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

type Table<Row, Insert, Update> = {
  Row: Row;
  Insert: Insert;
  Update: Update;
  Relationships: [];
};

type ProductRow = {
  id: string;
  slug: string;
  name: string;
  description: string;
  image_url: string | null;
  price_cents: number;
  original_price_cents: number | null;
  currency: string;
  active: boolean;
  delivery_object_path: string | null;
  created_at: string;
  updated_at: string;
};

type OrderRow = {
  id: string;
  public_token: string;
  idempotency_key: string;
  external_reference: string;
  product_id: string;
  buyer_name: string;
  buyer_email: string;
  buyer_whatsapp: string | null;
  currency: string;
  total_cents: number;
  payment_method: "pix" | "card";
  status:
    | "pending"
    | "approved"
    | "rejected"
    | "cancelled"
    | "expired"
    | "refunded"
    | "failed";
  mp_order_id: string | null;
  mp_status: string | null;
  mp_status_detail: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
};

type OrderItemRow = {
  id: string;
  order_id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  unit_price_cents: number;
  line_total_cents: number;
  created_at: string;
};

type PaymentRow = {
  id: string;
  order_id: string;
  payment_method: "pix" | "card";
  mp_payment_id: string | null;
  status: OrderRow["status"];
  status_detail: string | null;
  amount_cents: number;
  created_at: string;
  updated_at: string;
};

type WebhookEventRow = {
  id: string;
  topic: string;
  resource_id: string;
  processed_at: string | null;
  received_at: string;
};

type SiteSettingRow = {
  key: string;
  value: string;
  updated_at: string;
};

export interface Database {
  public: {
    Tables: {
      products: Table<
        ProductRow,
        Omit<ProductRow, "id" | "created_at" | "updated_at"> &
          Partial<Pick<ProductRow, "id" | "created_at" | "updated_at">>,
        Partial<ProductRow>
      >;
      orders: Table<
        OrderRow,
        Omit<OrderRow, "id" | "public_token" | "status" | "mp_order_id" | "mp_status" | "mp_status_detail" | "paid_at" | "created_at" | "updated_at"> &
          Partial<Pick<OrderRow, "id" | "public_token" | "status" | "mp_order_id" | "mp_status" | "mp_status_detail" | "paid_at" | "created_at" | "updated_at">>,
        Partial<OrderRow>
      >;
      order_items: Table<
        OrderItemRow,
        Omit<OrderItemRow, "id" | "created_at"> &
          Partial<Pick<OrderItemRow, "id" | "created_at">>,
        Partial<OrderItemRow>
      >;
      payments: Table<
        PaymentRow,
        Omit<PaymentRow, "id" | "status" | "mp_payment_id" | "status_detail" | "created_at" | "updated_at"> &
          Partial<Pick<PaymentRow, "id" | "status" | "mp_payment_id" | "status_detail" | "created_at" | "updated_at">>,
        Partial<PaymentRow>
      >;
      webhook_events: Table<
        WebhookEventRow,
        Omit<WebhookEventRow, "received_at" | "processed_at"> &
          Partial<Pick<WebhookEventRow, "received_at" | "processed_at">>,
        Partial<WebhookEventRow>
      >;
      site_settings: Table<
        SiteSettingRow,
        Omit<SiteSettingRow, "updated_at"> &
          Partial<Pick<SiteSettingRow, "updated_at">>,
        Partial<SiteSettingRow>
      >;
    };
    Views: { [_ in never]: never };
    Functions: {
      create_pending_checkout_order: {
        Args: {
          p_idempotency_key: string;
          p_product_slug: string;
          p_buyer_name: string;
          p_buyer_email: string;
          p_buyer_whatsapp: string;
          p_payment_method: "pix" | "card";
          p_include_order_bump: boolean;
        };
        Returns: OrderRow;
      };
      consume_checkout_rate_limit: {
        Args: {
          p_key_hash: string;
          p_max_requests: number;
          p_window_seconds: number;
        };
        Returns: boolean;
      };
    };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
}
