export function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`missing_environment_variable:${name}`);
  }
  return value;
}

export function optionalEnv(name: string): string | null {
  const value = process.env[name]?.trim();
  return value || null;
}

export function mercadoPagoAccessToken(): string {
  const paymentEnvironment = requiredEnv("PAYMENT_ENVIRONMENT");
  if (
    paymentEnvironment !== "test" &&
    paymentEnvironment !== "production"
  ) {
    throw new Error("invalid_payment_environment");
  }

  const vercelEnvironment = process.env.VERCEL_ENV;
  if (
    (vercelEnvironment === "production" && paymentEnvironment !== "production") ||
    (vercelEnvironment !== "production" &&
      paymentEnvironment === "production")
  ) {
    throw new Error("payment_environment_mismatch");
  }

  return requiredEnv("MERCADOPAGO_ACCESS_TOKEN");
}
