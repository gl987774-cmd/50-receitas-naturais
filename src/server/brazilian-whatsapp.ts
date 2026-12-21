export interface BrazilianWhatsApp {
  area_code: string;
  number: string;
  e164: string;
}

export type BrazilianWhatsAppParseResult =
  | { valid: true; phone: BrazilianWhatsApp }
  | { valid: false };

export function parseBrazilianWhatsApp(
  value: unknown,
): BrazilianWhatsAppParseResult {
  if (typeof value !== "string") {
    return { valid: false };
  }

  const digits = value.replace(/\D/g, "");
  const nationalNumber =
    digits.startsWith("55") && (digits.length === 12 || digits.length === 13)
      ? digits.slice(2)
      : digits;
  if (!/^[1-9]\d{9,10}$/.test(nationalNumber)) {
    return { valid: false };
  }

  return {
    valid: true,
    phone: {
      area_code: nationalNumber.slice(0, 2),
      number: nationalNumber.slice(2),
      e164: `+55${nationalNumber}`,
    },
  };
}
