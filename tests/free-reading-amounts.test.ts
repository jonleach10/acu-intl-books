import { describe, expect, it } from "vitest";
import { moneyTokens, withoutMoney } from "../src/shared/reading/free/amounts";

// Synthetic text only.
const cents = (text: string): number[] => moneyTokens(text).map((t) => t.cents);

describe("moneyTokens: the forms that are money", () => {
  it.each([
    ["24,50", 2450],
    ["1.234,56", 123456],
    ["250,-", 25000],
    ["250,–", 25000],
    ["5.250,-€", 525000],
    ["250€", 25000],
    ["250 €", 25000],
    ["EUR 250", 25000],
    ["€24.50", 2450],
    ["24.50 EUR", 2450],
    ["SUMME EUR  24,50", 2450],
    ["Einkauf  24,50 EUR", 2450],
    ["Preis 12 Euro", 1200],
  ])("%s gives %i cents", (text, expected) => {
    expect(cents(text)).toEqual([expected]);
  });

  // Typesetting, HTML emails (&nbsp;) and PDF generators often put a no-break space (U+00A0) or a narrow one
  // (U+202F) between the number and its currency mark.
  it.each([
    ["250\u00a0€", 25000],
    ["EUR\u00a0250", 25000],
    ["€\u00a024.50", 2450],
    ["24,50\u00a0EUR", 2450],
    ["250\u202f€", 25000],
    ["€\u202f24.50", 2450],
  ])("a no-break space beside the currency mark counts like a space: %j gives %i cents", (text, expected) => {
    expect(cents(text)).toEqual([expected]);
  });
});

describe("moneyTokens: what is not money", () => {
  it.each([
    ["a year", "2026"],
    ["a house number", "Musterweg 12, Musterstadt"],
    ["a date", "13.10.2026"],
    ["a short date", "13.10.26"],
    ["a time", "12:31"],
    ["an IBAN", "IBAN DE00 1234 5678 9012 3456 78"],
    ["a grouped number with no currency mark", "1.234"],
    ["a dot decimal with no currency mark", "24.50"],
    ["an order number", "Bestellnr. 123-4567890"],
    ["a percentage", "MwSt 19%"],
    ["a percentage with decimals", "MwSt 19,00 %"],
    ["a percentage after a no-break space", "MwSt 19,00\u00a0%"],
    ["a currency word inside another word", "EUROPA 250"],
  ])("%s: %s", (_, text) => {
    expect(cents(text)).toEqual([]);
  });

  it("finds the amounts between the numbers that aren't", () => {
    expect(cents("16.10.2026 12:35 Musterweg 12 SUMME EUR 24,50 Bon 4711")).toEqual([2450]);
  });
});

describe("moneyTokens: a minus", () => {
  it.each([
    ["-15,00", -1500],
    ["15,00-", -1500],
    ["-€15.00", -1500],
    ["€-15.00", -1500],
  ])("%s is negative", (text, expected) => {
    expect(cents(text)).toEqual([expected]);
  });

  it("a whole-euro dash is not a minus", () => {
    expect(cents("250,- €")).toEqual([25000]);
  });

  it.each([
    ["Gesamtbetrag 250,-- €", 25000],
    ["Honorar 5.250,--", 525000],
  ])("a whole-euro double dash is not a minus: %s gives %i cents", (text, expected) => {
    expect(cents(text)).toEqual([expected]);
  });
});

describe("moneyTokens: where each token is", () => {
  it("gives each token's line, column and length", () => {
    expect(moneyTokens("Muster Laden\nEinkauf 3,20 EUR\nSUMME 3,20")).toEqual([
      { cents: 320, line: 1, column: 8, length: 8 },
      { cents: 320, line: 2, column: 6, length: 4 },
    ]);
  });

  it("withoutMoney leaves what a line says beside its amounts, and every line", () => {
    expect(withoutMoney("Muster 24\r\n2 x 3,20 6,40 EUR\n\nSUMME (6,40)")).toBe("Muster 24\n2 x    \n\nSUMME ( )");
  });
});
