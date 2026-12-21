import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import createOrder from "../../api/checkout/create-order.ts";
import product from "../../api/checkout/product.ts";
import checkoutStatus from "../../api/checkout/status.ts";
import mercadopagoWebhook from "../../api/webhooks/mercadopago.ts";
import type { ApiHandler } from "./http.ts";

const apiHandlers = new Map<string, ApiHandler>([
  ["/api/checkout/create-order", createOrder],
  ["/api/checkout/product", product],
  ["/api/checkout/status", checkoutStatus],
  ["/api/webhooks/mercadopago", mercadopagoWebhook],
]);

const staticPages = new Map<string, string>([
  ["/", "/index.html"],
  ["/checkout.html", "checkout.html"],
  ["/pedido.html", "pedido.html"],
]);

function rewritePath(pathname: string, url: URL): string | null {
  const checkoutMatch = pathname.match(/^\/checkout\/([a-z0-9-]{1,80})$/);
  if (checkoutMatch) {
    url.searchParams.set("slug", checkoutMatch[1]);
    return "/checkout.html";
  }

  const orderMatch = pathname.match(/^\/pedido\/([0-9a-f-]{36})$/i);
  if (orderMatch) {
    url.searchParams.set("token", orderMatch[1]);
    return "/pedido.html";
  }

  return staticPages.get(pathname) ?? null;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const apiHandler = apiHandlers.get(url.pathname);

  if (apiHandler) {
    try {
      await apiHandler(request, response);
    } catch (error) {
      const code = error instanceof Error ? error.message : "unknown";
      console.error("local_api_handler_failed", url.pathname, code);
      if (!response.headersSent) {
        response.statusCode = 500;
        response.setHeader("Content-Type", "application/json; charset=utf-8");
        response.end(JSON.stringify({ error: "internal_server_error" }));
      }
    }
    return;
  }

  const staticPath = rewritePath(url.pathname, url);
  if (!staticPath) {
    response.statusCode = 404;
    response.end("Not found");
    return;
  }

  try {
    const content = await readFile(resolve(process.cwd(), staticPath.slice(1)));
    response.statusCode = 200;
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.end(content);
  } catch (error) {
    const code = error instanceof Error ? error.message : "unknown";
    console.error("local_static_page_read_failed", code);
    response.statusCode = 500;
    response.end("Page unavailable");
  }
});

const configuredPort = Number.parseInt(process.env.PORT ?? "3000", 10);
if (!Number.isInteger(configuredPort) || configuredPort < 1 || configuredPort > 65535) {
  throw new Error("PORT must be a valid TCP port");
}

server.listen(configuredPort, "127.0.0.1", () => {
  console.log(`Beyond Checkout local server listening on http://127.0.0.1:${configuredPort}`);
});
