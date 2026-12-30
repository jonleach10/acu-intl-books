import { describe, expect, it } from "vitest";
import {
  chargeItems,
  combineItems,
  type DocumentItems,
  itemsNote,
  parseDocumentItems,
  splitDiscount,
} from "../src/tools/amazon-receipts/invoices/items";
import { parseDocumentTotal } from "../src/tools/amazon-receipts/invoices/parse";

// Made-up documents in the layout the parser reads (unpdf's text, one string per page), cut down to the
// item lines and totals. Names, order numbers, dates and amounts are invented.

const TABLE_HEADER =
  "Bestellinformationen\nBeschreibung Menge Stückpreis\n(ohne USt.)\nUSt. % Stückpreis\n(inkl. USt.)\nZwischensumme\n(inkl. USt.)\n";

/** Page 1 of an Amazon invoice: the header box, then the item table. */
function invoicePage1(number: string, paid: string, table: string): string {
  return (
    "Rechnung\nSeite 1 von 2\nGesamtpreis 99,99 €\nRechnungsdetails\nBestelldatum 01.07.2026\n" +
    "Bestellnummer 302-0000000-0000001\nRechnungsdatum\n/Lieferdatum 02.07.2026\n" +
    `Rechnungsnummer ${number}\nZahlbetrag ${paid} €\nRechnungsadresse\nVerkauft von\n` +
    TABLE_HEADER +
    table
  );
}

/** Page 2: the VAT box only. */
function invoicePage2(number: string): string {
  return `Rechnung\nRechnungsnummer ${number}\nSeite 2 von 2\nUSt. % Zwischensumme\n(ohne USt.)\nUSt.\n19% 28,01 € 5,32 €\nUSt. Gesamt 28,01 € 5,32 €`;
}

// One invoice, one item (name over two lines, ASIN line dropped), free shipping.
const ONE_ITEM = [
  invoicePage1(
    "DE00AAAAAAAAA",
    "33,33",
    "Lampe Beispiel mit einem langen Namen,\nzweite Zeile des Namens\nASIN: B000000001\n1 28,01 € 19% 33,33 € 33,33 €\nVersandkosten 0,00 € 0,00 € 0,00 €",
  ),
  invoicePage2("DE00AAAAAAAAA"),
];

// Several items (one with quantity 2), paid shipping, a promotion and an Amazon-funded share.
// 22.22 + 33.33 + 2.50 - 2.50 - 0.50 = 55.05
const DISCOUNTED = [
  invoicePage1(
    "DE00BBBBBBBBB",
    "55,05",
    [
      "Kabel USB-C, 2 m | B000000002",
      "ASIN: B000000002",
      "2 9,34 € 19% 11,11 € 22,22 €",
      "Lampe Schreibtisch",
      "ASIN: B000000003",
      "1 28,01 € 19% 33,33 € 33,33 €",
      "Versandkosten 2,10 € 2,50 € 2,50 €",
      "Aktionsrabatt -2,10 € -2,50 € -2,50 €",
      "Finanziert von Amazon -0,50 €",
    ].join("\n"),
  ),
  invoicePage2("DE00BBBBBBBBB"),
];

// One PDF that bundles two invoices of one payment: 33.33 + (17.00 - 1.00).
const BUNDLE = [
  ...ONE_ITEM,
  invoicePage1(
    "DE00CCCCCCCCC",
    "16,00",
    "Pappteller 50 Stück | B000000004\nASIN: B000000004\n1 14,29 € 19% 17,00 € 17,00 €\nVersandkosten 0,00 € 0,00 € 0,00 €\nFinanziert von Amazon -1,00 €",
  ),
  invoicePage2("DE00CCCCCCCCC"),
];

const SUMMARY_HEAD =
  "Order Summary\nOrder placed 6 September 2026 Order No. 302-0000000-0000002\nDispatch to\nPayment method\nOrder Summary\n";

// Printable order summary with a promotion, over two pages:
// 2 x 7.77 + 22.22 + 3 x 6.66 = 57.74; minus 3.33 promotion = 54.41.
const SUMMARY = [
  SUMMARY_HEAD +
    [
      "Item(s) Subtotal: €48.52",
      "Postage & Packing: €0.00",
      "Total before VAT: €48.52",
      "Estimated VAT: €9.22",
      "Total: €57.74",
      "Promotion Applied: -€3.33",
      "Grand Total: €54.41",
      "Delivered 9 September",
      "Parcel was handed to a neighbour",
      "2",
      "Wandhaken Holz, 4 Haken, Packung mit 3",
      "Sold by: Beispiel Shop",
      "Return or Withdraw: Eligible until 9 October 2026",
      "€7.77",
      "Klappkiste für Brettspiele",
      "Sold by: Beispiel Haus",
      "Return window closed on 23 September 2026",
      "€22.22",
    ].join("\n"),
  [
    "Delivered 9 September",
    "Your parcel is at the reception.",
    "3",
    "Kniekissen mit Bezug, grün",
    "Sold by: Amazon.de",
    "€6.66",
    "Back to top",
    "Conditions of Use & Sale Privacy Notice Imprint Cookies Notice Interest-Based Ads Notice",
  ].join("\n"),
];

// A Prime fee summary.
const PRIME = [
  "Order Summary\nSubscription charged on 23 May 2026 Order No. D01-0000000-0000009\nRecipient\nOrder Summary\n" +
    "Item(s) Subtotal: €5.21\nTotal Before Tax: €5.21\nMwSt: €0.99\nTotal for this Order: €6.20\nPrime Membership Fee\nSold by: Amazon EU S.à r.l.\n€6.20\nBack to top",
];

describe("parseDocumentItems: Amazon invoice", () => {
  it("reads one item over two lines, and ignores free shipping", () => {
    expect(parseDocumentItems(ONE_ITEM)).toEqual({
      items: [
        { name: "Lampe Beispiel mit einem langen Namen, zweite Zeile des Namens", quantity: 1, grossCents: 3333 },
      ],
      discountCents: 0,
    });
  });

  it("reads several items, quantity, paid shipping and both kinds of discount", () => {
    expect(parseDocumentItems(DISCOUNTED)).toEqual({
      items: [
        { name: "Kabel USB-C, 2 m | B000000002", quantity: 2, grossCents: 2222 },
        { name: "Lampe Schreibtisch", quantity: 1, grossCents: 3333 },
        { name: "Versandkosten", quantity: 1, grossCents: 250 },
      ],
      discountCents: 300,
    });
  });

  it("reads every invoice of a bundled PDF and adds the discounts", () => {
    const parsed = parseDocumentItems(BUNDLE)!;
    expect(parsed.items.map((i) => [i.name, i.grossCents])).toEqual([
      ["Lampe Beispiel mit einem langen Namen, zweite Zeile des Namens", 3333],
      ["Pappteller 50 Stück | B000000004", 1700],
    ]);
    expect(parsed.discountCents).toBe(100);
    expect(parsed.items.reduce((s, i) => s + i.grossCents, 0) - parsed.discountCents).toBe(parseDocumentTotal(BUNDLE));
  });

  it("items minus discount equals the total that parseDocumentTotal reads, for every fixture", () => {
    for (const pages of [ONE_ITEM, DISCOUNTED, BUNDLE, SUMMARY, PRIME]) {
      const parsed = parseDocumentItems(pages)!;
      expect(parsed.items.reduce((s, i) => s + i.grossCents, 0) - parsed.discountCents).toBe(parseDocumentTotal(pages));
    }
  });

  it("returns null when items minus discount is not the total", () => {
    const wrong = [
      invoicePage1("DE00DDDDDDDDD", "40,00", "Lampe\nASIN: B000000001\n1 28,01 € 19% 33,33 € 33,33 €"),
      invoicePage2("DE00DDDDDDDDD"),
    ];
    expect(parseDocumentTotal(wrong)).toBe(4000);
    expect(parseDocumentItems(wrong)).toBeNull();
  });

  it("returns null when one invoice of a bundle does not add up, even if the bundle total does", () => {
    // 33.33 and 16.00 paid; item lines say 20.00 and 29.33: the sum is 49.33 either way.
    const pages = [
      invoicePage1("DE00EEEEEEEEE", "33,33", "A\nASIN: B000000001\n1 16,81 € 19% 20,00 € 20,00 €"),
      invoicePage1("DE00FFFFFFFFF", "16,00", "B\nASIN: B000000002\n1 24,65 € 19% 29,33 € 29,33 €"),
    ];
    expect(parseDocumentTotal(pages)).toBe(4933);
    expect(parseDocumentItems(pages)).toBeNull();
  });

  it("reads a seller's receipt (Quittung), whose table has no VAT columns", () => {
    const receipt = (number: string, paid: string, rows: string[]): string =>
      `Quittung\nSeite 1 von 1\nGesamtpreis ${paid} €\nQuittungsdetails\nQuittungsnummer ${number}\nZahlbetrag ${paid} €\nBestellinformationen\nBeschreibung Menge Zwischensumme\n${rows.join("\n")}`;
    const pages = [
      receipt("XX00AAAAAAAAA", "6,70", [
        "Notizblock kariert, 5 Stücke",
        "ASIN: B000000005",
        "1 6,70 €",
        "Versandkosten 0,00 €",
      ]),
      receipt("XX00BBBBBBBBB", "9,10", [
        "Bastelkleber, 90 g",
        "ASIN: B000000006",
        "2 9,60 €",
        "Versandkosten 0,00 €",
        "Aktionsrabatt -0,50 €",
      ]),
    ];
    expect(parseDocumentTotal(pages)).toBe(1580);
    expect(parseDocumentItems(pages)).toEqual({
      items: [
        { name: "Notizblock kariert, 5 Stücke", quantity: 1, grossCents: 670 },
        { name: "Bastelkleber, 90 g", quantity: 2, grossCents: 960 },
      ],
      discountCents: 50,
    });
  });

  it("reads an item row that follows the last name line on the same line, with a VAT footnote", () => {
    const pages = [
      invoicePage1(
        "DE00HHHHHHHHH",
        "6,60",
        "Zimtsterne klein\nMürbe, 80g 2 3,08 € 7% (1) 3,30 € 6,60 €\nVersandkosten 0,00 € 0,00 € 0,00 €",
      ),
      invoicePage2("DE00HHHHHHHHH"),
    ];
    expect(parseDocumentItems(pages)).toEqual({
      items: [{ name: "Zimtsterne klein Mürbe, 80g", quantity: 2, grossCents: 660 }],
      discountCents: 0,
    });
  });

  it("finds Amazon's financed share on a later page, after the VAT box", () => {
    const pages = [
      invoicePage1(
        "DE00IIIIIIIII",
        "16,00",
        "Pappteller\nASIN: B000000004\n1 14,29 € 19% 17,00 € 17,00 €\nVersandkosten 0,00 € 0,00 € 0,00 €",
      ),
      `${invoicePage2("DE00IIIIIIIII")}\nZahlbetrag 16,00 €\nFinanziert von Amazon -1,00 €`,
    ];
    expect(parseDocumentItems(pages)).toEqual({
      items: [{ name: "Pappteller", quantity: 1, grossCents: 1700 }],
      discountCents: 100,
    });
  });

  it("returns null for an invoice whose table has no items", () => {
    expect(parseDocumentItems([invoicePage1("DE00GGGGGGGGG", "10,00", "")])).toBeNull();
  });

  it("returns null for an unknown layout, a seller's own invoice and an empty document", () => {
    expect(parseDocumentItems(["Rechnung Nr. 1\n1 Stk. Ding 12.35 EUR\n12.35EUREndsumme"])).toBeNull();
    expect(parseDocumentItems(["Hello"])).toBeNull();
    expect(parseDocumentItems([])).toBeNull();
  });

  it("returns null when the same invoice number is read twice", () => {
    expect(parseDocumentItems([...ONE_ITEM, ...ONE_ITEM])).toBeNull();
  });

  it("returns null, not wrong items, for goods and an import fee under one invoice number", () => {
    const sold = (page: string, seller: string): string =>
      page.replace("Rechnungsdatum\n", `Verkauft von ${seller}\nRechnungsdatum\n`);
    const pages = [
      sold(
        invoicePage1("DE00HHHHHHHHH", "5,95", "Einfuhrgebühren 5,00 € 5,95 € 5,95 €"),
        "Beispiel Handel EU S.à r.l.",
      ),
      sold(ONE_ITEM[0]!.replace("DE00AAAAAAAAA", "DE00HHHHHHHHH"), "Beispiel Export LLC"),
      invoicePage2("DE00HHHHHHHHH"),
    ];
    expect(parseDocumentTotal(pages)).toBe(3928);
    expect(parseDocumentItems(pages)).toBeNull();
  });
});

describe("parseDocumentItems: English order summary", () => {
  it("reads items with quantities across pages, skipping delivery notes, and the promotion", () => {
    expect(parseDocumentItems(SUMMARY)).toEqual({
      items: [
        { name: "Wandhaken Holz, 4 Haken, Packung mit 3", quantity: 2, grossCents: 1554 },
        { name: "Klappkiste für Brettspiele", quantity: 1, grossCents: 2222 },
        { name: "Kniekissen mit Bezug, grün", quantity: 3, grossCents: 1998 },
      ],
      discountCents: 333,
    });
  });

  it("reads a Prime fee", () => {
    expect(parseDocumentItems(PRIME)).toEqual({
      items: [{ name: "Prime Membership Fee", quantity: 1, grossCents: 620 }],
      discountCents: 0,
    });
  });

  it("returns null when the item prices do not add up (import charges)", () => {
    const imports = [
      "Order Summary\nOrder placed 26 June 2026 Order No. 028-0000000-0000003\nOrder Summary\n" +
        "Item(s) Subtotal: €100.00\nPostage & Packing: €10.00\nTotal: €110.00\nImport Charges: €5.00\nGrand Total: €115.00\n" +
        "Delivered 1 July\nReceived by or left at: A NAME.\nLehrbuch\nSold by: Amazon US\nReturn window closed on 15 July 2026\nImport Charges Included\n€112.00\nBack to top",
    ];
    expect(parseDocumentTotal(imports)).toBe(11500);
    expect(parseDocumentItems(imports)).toBeNull();
  });

  it("counts postage as an item when it is charged", () => {
    const pages = [
      "Order Summary\nOrder placed 6 September 2026 Order No. 302-0000000-0000004\nOrder Summary\n" +
        "Item(s) Subtotal: €10.00\nPostage & Packing: €3.50\nTotal: €15.00\nGrand Total: €15.00\n" +
        "Delivered 9 September\nParcel was handed to a neighbour\nBuch\nSold by: Shop\n€11.50\nBack to top",
    ];
    expect(parseDocumentItems(pages)).toEqual({
      items: [
        { name: "Buch", quantity: 1, grossCents: 1150 },
        { name: "Postage & Packing", quantity: 1, grossCents: 350 },
      ],
      discountCents: 0,
    });
  });
});

describe("splitDiscount", () => {
  it("shares the discount in proportion to gross, and the shares sum to it", () => {
    const shares = splitDiscount([{ grossCents: 2222 }, { grossCents: 3333 }, { grossCents: 250 }], 300);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(300);
    expect(shares).toEqual([115, 172, 13]);
  });

  it("gives the rounding cents to the largest remainders, the earlier item on a tie", () => {
    expect(splitDiscount([{ grossCents: 1000 }, { grossCents: 1000 }, { grossCents: 1000 }], 100)).toEqual([
      34, 33, 33,
    ]);
    // 7 over 5:3:2 = 3.5, 2.1, 1.4 -> 3, 2, 1 and one left for the .5
    expect(splitDiscount([{ grossCents: 5000 }, { grossCents: 3000 }, { grossCents: 2000 }], 7)).toEqual([4, 2, 1]);
    // 1 cent over 5:3:2 goes to the biggest remainder only
    expect(splitDiscount([{ grossCents: 2000 }, { grossCents: 5000 }, { grossCents: 3000 }], 1)).toEqual([0, 1, 0]);
  });

  it("gives zero shares for a zero discount, and for no items", () => {
    expect(splitDiscount([{ grossCents: 500 }, { grossCents: 700 }], 0)).toEqual([0, 0]);
    expect(splitDiscount([], 0)).toEqual([]);
  });

  it("keeps the sign of a negative discount", () => {
    expect(splitDiscount([{ grossCents: 1000 }, { grossCents: 2000 }], -100)).toEqual([-33, -67]);
  });

  it("refuses a discount it cannot share", () => {
    expect(() => splitDiscount([], 100)).toThrow(/cannot be shared/);
    expect(() => splitDiscount([{ grossCents: 0 }], 100)).toThrow(/cannot be shared/);
  });
});

describe("chargeItems and itemsNote", () => {
  const discounted = parseDocumentItems(DISCOUNTED)!;

  it("adds each item's discount share", () => {
    expect(chargeItems(discounted).map((i) => [i.name, i.grossCents, i.discountShareCents])).toEqual([
      ["Kabel USB-C, 2 m | B000000002", 2222, 115],
      ["Lampe Schreibtisch", 3333, 172],
      ["Versandkosten", 250, 13],
    ]);
  });

  it("writes a short note: name, quantity, gross, and the discount at the end", () => {
    expect(
      itemsNote({
        items: [
          { name: "Kabel", quantity: 2, grossCents: 2222 },
          { name: "Lampe", quantity: 1, grossCents: 3333 },
        ],
        discountCents: 333,
      }),
    ).toBe("Items: Kabel x2 22.22, Lampe 33.33 (-3.33)");
  });

  it("leaves out the discount when there is none", () => {
    expect(itemsNote({ items: [{ name: "Lampe", quantity: 1, grossCents: 3333 }], discountCents: 0 })).toBe(
      "Items: Lampe 33.33",
    );
  });

  it("shortens long names and cuts the whole note under 200 characters with an ellipsis", () => {
    const one = itemsNote({ items: [{ name: "x".repeat(300), quantity: 1, grossCents: 100 }], discountCents: 0 })!;
    expect(one.length).toBeLessThan(200);
    expect(one).toContain("…");

    const many: DocumentItems = {
      items: Array.from({ length: 30 }, (_, i) => ({ name: `Artikel ${i}`, quantity: 1, grossCents: 1000 + i })),
      discountCents: 0,
    };
    const note = itemsNote(many)!;
    expect(note.length).toBeLessThan(200);
    expect(note.endsWith("…")).toBe(true);
    expect(note.startsWith("Items: Artikel 0 10.00, Artikel 1 10.01")).toBe(true);
  });

  it("returns null for no items", () => {
    expect(itemsNote({ items: [], discountCents: 0 })).toBeNull();
  });
});

describe("combineItems", () => {
  it("joins the items and adds the discounts; null if any part is unknown", () => {
    const a: DocumentItems = { items: [{ name: "A", quantity: 1, grossCents: 100 }], discountCents: 10 };
    const b: DocumentItems = { items: [{ name: "B", quantity: 1, grossCents: 200 }], discountCents: 5 };
    expect(combineItems([a, b])).toEqual({ items: [...a.items, ...b.items], discountCents: 15 });
    expect(combineItems([a, null])).toBeNull();
    expect(combineItems([a, undefined])).toBeNull();
    expect(combineItems([])).toBeNull();
  });
});
