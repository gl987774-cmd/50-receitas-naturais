import { mercadoPagoAccessToken } from "./config.ts";

export interface MercadoPagoPayment {
  id?: string;
  amount?: string;
  status?: string;
  status_detail?: string;
  payment_method?: {
    qr_code?: string;
    qr_code_base64?: string;
    ticket_url?: string;
  };
}

export interface MercadoPagoOrder {
  id?: string;
  external_reference?: string;
  status?: string;
  status_detail?: string;
  total_amount?: string;
  total_paid_amount?: string;
  transactions?: {
    payments?: MercadoPagoPayment[];
  };
}

export class MercadoPagoError extends Error {
  readonly statusCode: number;
  readonly errorCode: string;
  readonly causeCodes: string[];
  readonly validationCodes: string[];
  readonly responseKeys: string[];
  readonly requestId: string | null;

  constructor(
    statusCode: number,
    errorCode: string,
    diagnostics: {
      causeCodes: string[];
      validationCodes: string[];
      responseKeys: string[];
      requestId: string | null;
    } = {
      causeCodes: [],
      validationCodes: [],
      responseKeys: [],
      requestId: null,
    },
  ) {
    super("mercado_pago_request_failed");
    this.name = "MercadoPagoError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.causeCodes = diagnostics.causeCodes;
    this.validationCodes = diagnostics.validationCodes;
    this.responseKeys = diagnostics.responseKeys;
    this.requestId = diagnostics.requestId;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringCodes(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .flatMap((entry) => {
      if (!isRecord(entry)) {
        return [];
      }
      const code =
        typeof entry.code === "string"
          ? entry.code
          : typeof entry.error_code === "string"
            ? entry.error_code
            : null;
      return code ? [code.slice(0, 100)] : [];
    })
    .slice(0, 10);
}

async function requestMercadoPago(
  url: string,
  init: RequestInit,
): Promise<MercadoPagoOrder> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${mercadoPagoAccessToken()}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
    signal: AbortSignal.timeout(10_000),
  });

  const responseBody: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const errorCode =
      isRecord(responseBody)
        ? typeof responseBody.error === "string"
          ? responseBody.error.slice(0, 100)
          : isRecord(responseBody.error) &&
              typeof responseBody.error.code === "string"
            ? responseBody.error.code.slice(0, 100)
            : "unknown"
        : "unknown";
    const causeCodes =
      isRecord(responseBody) && Array.isArray(responseBody.cause)
        ? stringCodes(responseBody.cause).slice(0, 5)
        : [];
    throw new MercadoPagoError(response.status, errorCode, {
      causeCodes,
      validationCodes:
        isRecord(responseBody) && Array.isArray(responseBody.errors)
          ? stringCodes(responseBody.errors)
          : [],
      responseKeys: isRecord(responseBody)
        ? Object.keys(responseBody).slice(0, 20)
        : [],
      requestId: response.headers.get("x-request-id"),
    });
  }

  if (typeof responseBody !== "object" || responseBody === null) {
    throw new MercadoPagoError(502, "invalid_provider_response");
  }

  return responseBody as MercadoPagoOrder;
}

export function createMercadoPagoOrder(
  idempotencyKey: string,
  body: Record<string, unknown>,
): Promise<MercadoPagoOrder> {
  return requestMercadoPago("https://api.mercadopago.com/v1/orders", {
    method: "POST",
    headers: { "X-Idempotency-Key": idempotencyKey },
    body: JSON.stringify(body),
  });
}

export function getMercadoPagoOrder(
  orderId: string,
): Promise<MercadoPagoOrder> {
  return requestMercadoPago(
    `https://api.mercadopago.com/v1/orders/${encodeURIComponent(orderId)}`,
    { method: "GET" },
  );
}
