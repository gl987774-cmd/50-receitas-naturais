import assert from "node:assert/strict";
import test from "node:test";
import { parseBrazilianWhatsApp } from "../src/server/brazilian-whatsapp.ts";

test("normalizes WhatsApp numbers with and without the Brazil country code", () => {
  const expected = {
    valid: true,
    phone: {
      area_code: "11",
      number: "999999999",
      e164: "+5511999999999",
    },
  };

  assert.deepEqual(parseBrazilianWhatsApp("(11) 99999-9999"), expected);
  assert.deepEqual(parseBrazilianWhatsApp("+55 11 99999-9999"), expected);
});

test("rejects WhatsApp numbers without a valid Brazilian DDD and local number", () => {
  assert.deepEqual(parseBrazilianWhatsApp("12345"), { valid: false });
  assert.deepEqual(parseBrazilianWhatsApp(""), { valid: false });
  assert.deepEqual(parseBrazilianWhatsApp(undefined), { valid: false });
});
