import { describe, expect, it } from "vitest";
import { type CalendarDate, formatDate } from "../src/shared/dates";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { parseFreeReading, type FreeParse } from "../src/shared/reading/free/parse";

// Synthetic receipts only: made-up vendors, amounts and DE00 IBANs.
const TODAY: CalendarDate = { year: 2026, month: 11, day: 19 };
const rules = parseAliasTable({
  vendors: [
    { match: "BEISPIEL BAECKEREI", vendor: "Beispiel Bäckerei" },
    { match: "MUSTER CAFE", vendor: "Muster Café" },
    { match: "FIKTIV STROM", vendor: "Fiktiv Strom" },
    { match: "FIKTIV STROM GMBH", vendor: "Fiktiv Strom" },
    { match: "MUSTERPAY", vendor: "Musterpay" },
    { match: "XYZ", vendor: "XYZ" },
    { match: "AMAZON", vendor: "Amazon" },
  ],
  credits: [],
  creditDefault: "PAYMENT",
});
const parse = (...pages: string[]): FreeParse =>
  parseFreeReading(pages, { rules, personalCards: ["0007"], today: TODAY, oldestYear: null, amazonVendor: "Amazon" });

const TILL = [
  "Beispiel Bäckerei",
  "Musterweg 12, Musterstadt",
  "",
  "16.10.2026  08:14",
  "Einkauf  3,20 EUR",
  "SUMME EUR  3,20",
  "Kartenzahlung  Karte **** 1234",
  "",
  "Vielen Dank für Ihren Einkauf",
].join("\n");

describe("parseFreeReading: a till receipt", () => {
  it("finds one total, one date, one vendor, the card and paid by card", () => {
    const p = parse(TILL);
    expect(p.totals).toEqual([320]);
    expect(p.dates.map(formatDate)).toEqual(["16.10.2026"]);
    expect(p.vendors).toEqual(["Beispiel Bäckerei"]);
    expect(p.cards).toEqual(["1234"]);
    expect(p.personalCard).toBe(false);
    expect(p.paidBy).toBe("card");
    expect(p.kind).toBe("receipt");
  });

  it("reads several pages as one text", () => {
    const p = parse("Beispiel Bäckerei\n16.10.2026", "SUMME EUR  3,20");
    expect(p.totals).toEqual([320]);
    expect(p.vendors).toEqual(["Beispiel Bäckerei"]);
  });
});

describe("parseFreeReading: totals", () => {
  it("takes the SUMME, not tax, net, money given or change", () => {
    const text = [
      "Muster Café",
      "Kaffee 2,50",
      "Kuchen 10,00",
      "SUMME 12,50",
      "MwSt 19% 1,99",
      "Netto 10,51",
      "Gegeben 20,00",
      "Rückgeld 7,50",
    ].join("\n");
    expect(parse(text).totals).toEqual([1250]);
  });

  it("a total word on a tax line doesn't make it a total line", () => {
    expect(parse("Summe 12,50\nSumme MwSt 1,99\nGesamt Netto 10,51").totals).toEqual([1250]);
  });

  it("two different amounts on total lines are both kept", () => {
    expect(parse("Summe 12,50\nGesamtbetrag 14,00").totals).toEqual([1250, 1400]);
  });

  it("one amount on two total lines is one total", () => {
    expect(parse("Zwischen 12,50\nGesamtbetrag 12,50 €\nZu zahlen 12,50 €").totals).toEqual([1250]);
  });

  it("takes the amount on the next non-empty line when the total line holds none", () => {
    expect(parse("Muster Café\nGesamtbetrag\n\n12,50 €\nDanke").totals).toEqual([1250]);
  });

  it("reads a whole-euro total", () => {
    expect(parse("Fiktiv Strom\nRechnungsbetrag 45,- €").totals).toEqual([4500]);
  });

  it("takes an invoice's whole-euro total printed with a no-break space, not the tax amount", () => {
    const text = [
      "Fiktiv Strom",
      "Rechnungsdatum 16.10.2026",
      "Gesamtbetrag 250\u00a0€",
      "enthaltene MwSt 19%: 39,92\u00a0€",
    ];
    expect(parse(text.join("\n")).totals).toEqual([25000]);
  });

  it("with no total line, takes the one amount printed, even twice", () => {
    expect(parse("Muster Fahrkarte\nTicket 12,00 EUR\nBezahlt 12,00 EUR").totals).toEqual([1200]);
  });

  it("with no total line and two amounts, has no total", () => {
    expect(parse("Kaffee 2,50\nKuchen 10,00").totals).toEqual([]);
  });

  it("a ticket with two prices has two totals, never one guessed", () => {
    expect(parse("Fahrkarte A Preis 5,00 EUR\nFahrkarte B Preis 7,00 EUR").totals).toEqual([500, 700]);
  });

  it("a negative total is never a total, and the item lines aren't taken in its place", () => {
    expect(parse("Gutschrift\nArtikel 15,00\nSumme -15,00").totals).toEqual([]);
  });

  it("a tip line's amount isn't added", () => {
    expect(parse("Summe 12,50\nTrinkgeld 1,50\nTip 1,50").totals).toEqual([1250]);
  });

  it("Preis inside a longer word isn't a total word", () => {
    expect(parse("Einzelpreis 2,50\nKaffee 2,50\nKuchen 4,00").totals).toEqual([]);
  });
});

describe("parseFreeReading: vendors", () => {
  it.each([
    ["the bank's spelling", "BEISPIEL BAECKEREI"],
    ["the sheet's spelling", "Beispiel Bäckerei"],
    ["the umlaut dropped", "Beispiel Backerei"],
    ["split over a line", "Beispiel\nBäckerei"],
  ])("finds the rule in %s", (_, text) => {
    expect(parse(text).vendors).toEqual(["Beispiel Bäckerei"]);
  });

  it.each([["MUSTER CAFE"], ["Muster Café"], ["muster-cafe"]])("finds Café as %s", (text) => {
    expect(parse(text).vendors).toEqual(["Muster Café"]);
  });

  it("rules that share one vendor count once", () => {
    expect(parse("Fiktiv Strom GmbH").vendors).toEqual(["Fiktiv Strom"]);
  });

  it("a name inside a longer word isn't found", () => {
    expect(parse("Fiktivstromnetz Musterpayment").vendors).toEqual([]);
  });

  it("a rule name under 4 letters and digits isn't searched", () => {
    expect(parse("XYZ Laden").vendors).toEqual([]);
  });

  it("the Amazon vendor's rule isn't searched", () => {
    expect(parse("Amazon Bestellung").vendors).toEqual([]);
  });

  it("two rules named gives both", () => {
    expect(parse("Muster Café\nbezahlt mit Musterpay").vendors).toEqual(["Muster Café", "Musterpay"]);
  });
});

describe("parseFreeReading: cards", () => {
  it("a personal card's last four sets personalCard", () => {
    const p = parse("Kartenzahlung Karte **** 0007");
    expect(p.cards).toEqual(["0007"]);
    expect(p.personalCard).toBe(true);
  });

  it.each([
    ["XXXX1234"],
    ["############1234"],
    ["**** **** **** 1234"],
    ["XXXX-XXXX-XXXX-1234"],
    ["Kartennr. •••• 1234"],
  ])("reads the last four of %s", (text) => {
    const p = parse(text);
    expect(p.cards).toEqual(["1234"]);
    expect(p.personalCard).toBe(false);
  });

  it("a single mark or no mark is no card", () => {
    expect(parse("Bon * 1234\nFiliale 1234").cards).toEqual([]);
  });

  it("nothing but cards holds the digits", () => {
    const { cards, ...rest } = parse(`${TILL.replace("1234", "0007")}\nBeleg 4711`);
    expect(cards).toEqual(["0007"]);
    expect(JSON.stringify(rest)).not.toContain("0007");
  });
});

describe("parseFreeReading: how paid, and kind", () => {
  it("an invoice with Rechnungsnummer is an invoice", () => {
    expect(parse("Fiktiv Strom\nRechnungsnummer 2026-0042\nGesamtbetrag 45,00 €").kind).toBe("invoice");
  });

  it("a restaurant's Rechnung paid Bar is a receipt, in cash", () => {
    const p = parse("Muster Café\nRechnung\nTisch 4\nSumme 23,00\nBar");
    expect(p.kind).toBe("receipt");
    expect(p.paidBy).toBe("cash");
  });

  it("a Rechnung with Lastschrift is an invoice, by transfer", () => {
    const p = parse(
      "Fiktiv Strom\nRechnung 2026-0042\nGesamtbetrag 45,00 €\nDer Betrag wird per Lastschrift eingezogen.",
    );
    expect(p.kind).toBe("invoice");
    expect(p.paidBy).toBe("transfer");
  });

  it("a Rechnung with a due date is an invoice", () => {
    expect(parse("Rechnung 17\nFällig am 30.11.2026").kind).toBe("invoice");
  });

  it("money given and change is cash", () => {
    expect(parse("Summe 7,50\nGegeben 10,00\nRückgeld 2,50").paidBy).toBe("cash");
  });

  it.each([["girocard"], ["EC-Karte"], ["VISA"], ["Mastercard kontaktlos"]])("%s is card", (text) => {
    expect(parse(text).paidBy).toBe("card");
  });

  it("no word gives null", () => {
    expect(parse("Summe 7,50").paidBy).toBeNull();
  });

  it("two kinds of word give null", () => {
    expect(parse("Bar\nKartenzahlung").paidBy).toBeNull();
  });

  it("Bar inside a word isn't cash", () => {
    expect(parse("Barcode 123\nMuster Barista").paidBy).toBeNull();
  });
});

describe("parseFreeReading: bank details", () => {
  it("no part of an IBAN footer is in the result", () => {
    const json = JSON.stringify(parse("Fiktiv Strom\nGesamtbetrag 45,00 €\nIBAN: DE00 1234 5678 9012 3456 78"));
    expect(json).not.toContain("DE00");
    expect(json).not.toContain("5678");
  });
});

describe("parseFreeReading: what stands against a value", () => {
  interface Parts {
    head: string[];
    when: string[];
    total: string[];
    foot: string[];
  }
  const receipt = (over: Partial<Parts> = {}): string => {
    const parts: Parts = {
      head: ["Beispiel Bäckerei", "Musterweg 12, Musterstadt"],
      when: ["16.10.2026 08:14"],
      total: ["Kaffee 4,50 EUR", "Kuchen 20,00 EUR", "SUMME EUR 24,50"],
      foot: ["Kartenzahlung Karte **** 1234"],
      ...over,
    };
    return [...parts.head, ...parts.when, ...parts.total, ...parts.foot].join("\n");
  };
  const doubts = (over: Partial<Parts>) => parse(receipt(over)).doubts;

  it.each<[string, Partial<Parts>]>([
    ["a plain receipt, its total printed once", {}],
    [
      "a tax table with two rates",
      { foot: ["girocard", "MwSt% Netto MwSt Brutto", "A 19,00% 16,81 3,19 20,00", "B 7,00% 4,21 0,29 4,50"] },
    ],
    [
      "the tax inside the total, with its rate or its net",
      { foot: ["girocard", "inkl. MwSt 19% 3,91", "Netto 20,59"] },
    ],
    ["a subtotal above it", { total: ["Kaffee 4,50", "Zwischensumme 4,50", "Versand 20,00", "Gesamt 24,50"] }],
    ["a discount above it", { total: ["Kaffee 26,50", "Rabatt -2,00", "Summe 24,50"] }],
    ["no items, and the payment's own line", { total: ["Summe (3) 24,50"], foot: ["Kartenzahlung 24,50 EUR"] }],
    ["all its pages", { foot: ["girocard", "Seite 1 von 1"] }],
    ["the small print about returns", { foot: ["girocard", "Umtausch nur mit Kassenbon"] }],
    ["the date in two forms", { when: ["16/10/2026", "2026-10-16"] }],
    ["a label above the date", { when: ["Datum:", "16.10.2026"] }],
    ["a legal form", { head: ["Beispiel Bäckerei GmbH & Co. KG", "Musterweg 12, 05432 Musterstadt"] }],
    ["the address on the vendor's line", { head: ["BEISPIEL BAECKEREI, Musterweg 12, 05432 Musterstadt"] }],
    [
      "the document's name, the branch's number and the telephone",
      {
        head: ["Kundenbeleg", "Beispiel Bäckerei", "Filiale 12", "Musterweg 12", "05432 Musterstadt", "Tel. 0999 000"],
      },
    ],
  ])("nothing, for %s", (_, over) => {
    expect(doubts(over)).toEqual([]);
  });

  const total: [string, Partial<Parts>][] = [
    ["items that add up to something else", { total: ["Kaffee 4,50", "Summe 24,50"] }],
    ["no items, and printed once", { total: ["Summe 24,50"] }],
    ["another amount below it", { foot: ["girocard", "Coupon 2,00"] }],
    ["a discount that comes to the tax", { total: ["Kaffee 2,15", "Summe 2,15"], foot: ["girocard", "10% 0,34"] }],
    ["a payment with a dash for its minus", { foot: ["Kartenzahlung \u201324,50"] }],
    ["a payment of another amount", { foot: ["Kartenzahlung 26,50"] }],
    ["an amount below it that can't be read", { foot: ["Kartenzahlung 26, 50"] }],
    ["a letter for a digit", { foot: ["Kartenzahlung 26,5O"] }],
    ["a total of one part", { total: ["Speisen 24,50", "Summe Speisen 24,50"] }],
    ["only a price", { total: ["Fahrkarte 24,50", "Preis 24,50"] }],
    ["no total line at all", { total: ["Einkauf 24,50", "Bezahlt 24,50"] }],
    ["a total left blank", { foot: ["girocard", "Endbetrag ______"] }],
    ["a number on its line that can't be read", { total: ["Kaffee 234,50", "Summe 1 234,50"] }],
    ["brackets", { total: ["Kaffee (24,50)", "Summe (24,50)"] }],
    ["tax on top", { foot: ["girocard", "+ 19% 4,66"] }],
    ["a tax table of another total", { foot: ["girocard", "A 19,00% 18,07 3,43 21,50"] }],
    ["a word about prices that isn't known", { foot: ["girocard", "Alle Preise ohne Steuer"] }],
    ["net prices", { foot: ["girocard", "Preis netto"] }],
    ["one page of two", { foot: ["girocard", "Seite 1 von 2"] }],
    ["a stamp it doesn't know", { foot: ["girocard", "*** Muster Stempel ***"] }],
    ["such a stamp with a number", { foot: ["girocard", "Muster Stempel Nr. 0815"] }],
    ["such a stamp with a time", { foot: ["girocard", "Stempel 10:05"] }],
    ["such a stamp with a date", { foot: ["girocard", "Stempel 16.10.2026"] }],
    ["a stamp with a digit for a letter", { foot: ["girocard", "R0CKGABE"] }],
  ];
  const date: [string, Partial<Parts>][] = [
    ["another day", { when: ["Datum 16.10.2026", "Druckdatum 17.10.2026"] }],
    ["a day in the future", { when: ["Datum 16.10.2026", "Datum 14.12.2026"] }],
    ["a day with a letter in it", { when: ["16.10.2026", "17.1O.2026"] }],
    ["a day with no year", { when: ["16.10.2026", "17.10."] }],
    ["a day in English", { when: ["16.10.2026", "17 October 2026"] }],
    ["a day and a month that can change places", { when: ["03/04/2026"] }],
    ["the day of printing alone", { when: ["Gedruckt am 17.10.2026"] }],
  ];
  const vendor: [string, Partial<Parts>][] = [
    ["another name above it", { head: ["Fiktiv Grill", "Beispiel Bäckerei"] }],
    ["another name beside it", { head: ["Fiktiv Grill im Beispiel Bäckerei"] }],
    ["another name after it", { head: ["Beispiel Bäckerei Grill"] }],
    ["another name below it", { head: ["Beispiel Bäckerei", "Musterweg 12, Musterstadt", "Fiktiv Grill"] }],
    ["another name before the street", { head: ["Beispiel Bäckerei", "Fiktiv Grill Musterweg 12"] }],
    ["another name after Filiale", { head: ["Beispiel Bäckerei", "Filiale Fiktiv Grill"] }],
    ["another name after the telephone", { head: ["Beispiel Bäckerei", "Tel. 0999 000 Fiktiv Grill"] }],
  ];
  it.each([
    ...total.map(([what, over]) => ["total-unclear", what, over] as const),
    ...date.map(([what, over]) => ["date-unclear", what, over] as const),
    ...vendor.map(([what, over]) => ["vendor-unclear", what, over] as const),
  ])("%s: %s", (doubt, _, over) => {
    expect(doubts(over)).toContain(doubt);
  });

  it.each(["24,50 USD", "CHF 24,50", "$24.50"])("another currency: %s", (line) => {
    expect(doubts({ foot: [line] })).toContain("other-currency");
  });

  it.each([
    "Gutschrift",
    "Umtausch 24,50",
    "Dieser Kauf wurde am Schalter storniert",
    "Storno nur dieses Artikels durch die Leitung",
    "Umtausch nur heute 24,50",
  ])("a refund: %s", (line) => {
    expect(doubts({ foot: [line] })).toContain("refund");
  });

  it("a personal card's last four, however it's printed, and never a year or an amount", () => {
    for (const line of ["VISA 0007", "AMEX ending in 0007", "4000000000000007", "Karte **** OOO7", "XXXX0007"])
      expect(parse(receipt({ foot: [line] })).personalCard).toBe(true);
    const years = parseFreeReading([receipt({ foot: ["Betrag 2026,00"] })], {
      rules,
      personalCards: ["2026"],
      today: TODAY,
      oldestYear: null,
      amazonVendor: "Amazon",
    });
    expect(years.personalCard).toBe(false);
  });
});
