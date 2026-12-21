import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import type { ApiRequest } from "./http.ts";
import { requiredEnv } from "./config.ts";
import type { getSupabaseAdmin } from "./supabase.ts";

type SupabaseAdmin = ReturnType<typeof getSupabaseAdmin>;

function headerString(value: string | string[] | undefined): string | null {
  return typeof value === "string" ? value : null;
}

function getClientIp(request: ApiRequest): string {
  const forwardedFor = headerString(request.headers["x-forwarded-for"]);
  const forwardedIp = forwardedFor?.split(",").map((value) => value.trim()).at(-1);
  const realIp = headerString(request.headers["x-real-ip"]);
  const candidates = [realIp, forwardedIp, request.socket.remoteAddress];
  const address = candidates.find((candidate) => candidate && isIP(candidate));

  if (!address) {
    throw new Error("client_ip_unavailable");
  }
  return address;
}

export async function consumeCheckoutRateLimit(
  request: ApiRequest,
  supabase: SupabaseAdmin,
): Promise<boolean> {
  const secret = requiredEnv("RATE_LIMIT_SECRET");
  if (secret.length < 32) {
    throw new Error("rate_limit_secret_too_short");
  }

  const keyHash = createHmac("sha256", secret)
    .update(getClientIp(request))
    .digest("hex");
  const { data, error } = await supabase.rpc("consume_checkout_rate_limit", {
    p_key_hash: keyHash,
    p_max_requests: 6,
    p_window_seconds: 60,
  });

  if (error || typeof data !== "boolean") {
    throw new Error(`checkout_rate_limit_failed:${error?.code ?? "invalid_result"}`);
  }
  return data;
}
