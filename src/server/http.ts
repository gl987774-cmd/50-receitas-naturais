import type { IncomingMessage, ServerResponse } from "node:http";

export interface ApiRequest extends IncomingMessage {
  body?: unknown;
}

export type ApiHandler = (
  request: ApiRequest,
  response: ServerResponse,
) => void | Promise<void>;

export function sendJson(
  response: ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  response.statusCode = statusCode;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.end(JSON.stringify(body));
}

export function getQuery(request: ApiRequest, key: string): string | null {
  const url = new URL(request.url ?? "/", "http://localhost");
  return url.searchParams.get(key);
}

export async function readJsonBody(request: ApiRequest): Promise<unknown> {
  if (request.body !== undefined) {
    if (typeof request.body === "string") {
      return JSON.parse(request.body) as unknown;
    }
    if (Buffer.isBuffer(request.body)) {
      return JSON.parse(request.body.toString("utf8")) as unknown;
    }
    return request.body;
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.length;
    if (totalBytes > 16_384) {
      throw new Error("request_body_too_large");
    }
    chunks.push(buffer);
  }

  if (totalBytes === 0) {
    throw new Error("request_body_empty");
  }

  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

export function methodNotAllowed(
  response: ServerResponse,
  allowed: string,
): void {
  response.setHeader("Allow", allowed);
  sendJson(response, 405, { error: "method_not_allowed" });
}
