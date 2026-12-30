import { describe, expect, it } from "vitest";
import { parseDocumentTotal } from "../src/tools/amazon-receipts/invoices/parse";

// Text in the layout unpdf extracts from Amazon's documents, one string per page, with synthetic
// order, invoice and payment numbers and a synthetic name. Amazon's invoice layout puts
// "Rechnungsnummer" and "Zahlbetrag" together in the header box of each invoice; one downloaded
// PDF can bundle several invoices of one payment.

/** Order 302-5550003-0000003, "Invoice 2": two invoices, 22,61 € + 14,25 € (charged €36.86). */
const twoInvoices = [
  `Rechnung
Seite 1 von 2
USt. Gesamt 19,00 € 3,61 €
Gesamtpreis 22,61 €
Rechnungsdetails
Zahlungsreferenznummer 3SYNTHETICREF001
Rechnungsnummer DE00SYNT1AEUD
Zahlbetrag 22,61 €ALEX MUSTER
Versandkosten 0,00 € 0,00 € 0,00 €`,
  `Rechnung
Rechnungsnummer DE00SYNT1AEUD
Seite 2 von 2`,
  `Rechnung
Seite 1 von 2
Zahlbetrag 14,25 €
Zwischensumme 14,88 €
Rechnungsdetails
Zahlungsreferenznummer 3SYNTHETICREF001
Rechnungsnummer DE00SYNT2AEUD
Zahlbetrag 14,25 €ALEX MUSTER
Versandkosten 0,00 € 0,00 € 0,00 €
Finanziert von Amazon -0,63 €`,
  `Rechnung
Rechnungsnummer DE00SYNT2AEUD
Seite 2 von 2
USt. Gesamt 12,50 € 2,38 €`,
];

/** Order 302-5550006-0000006: a seller's receipt (Quittung) 54,30 € bundled with an invoice 17,43 € (charged €71.73). */
const receiptAndInvoice = [
  `Quittung
Seite 1 von 1
Gesamtpreis 54,30 €
Quittungsdetails
Zahlungsreferenznummer 6SYNTHETICREF002
Quittungsnummer XX600SYNTQUIT1
Zahlbetrag 54,30 €
ALEX MUSTER`,
  `Rechnung
Seite 1 von 2
Zahlbetrag 17,43 €
Zwischensumme 17,85 €
Zahlungsreferenznummer 6SYNTHETICREF002
Rechnungsnummer DE00SYNT3AEUD
Zahlbetrag 17,43 €ALEX MUSTER
Finanziert von Amazon -0,42 €`,
  `Rechnung
Rechnungsnummer DE00SYNT3AEUD
Seite 2 von 2`,
];

/** "Invoice 4": Amazon paid part, so Zwischensumme (63,07) is not what was charged (59,92). */
const financedByAmazon = [
  `Zwischensumme 63,07 €
Rechnungsnummer DE00SYNT4AEUD
Zahlbetrag 59,92 €
ALEX MUSTER`,
  `Rechnung
Rechnungsnummer DE00SYNT4AEUD
USt. Gesamt 53,00 € 10,07 €
Zahlbetrag 59,92 €
Finanziert von Amazon -3,15 €`,
];

/**
 * An order from a seller abroad: Amazon's import fee (5,95 €) and the goods (67,83 €) are two invoices
 * under one invoice number, each naming its own seller in the header box (charged €73.78). The fee's
 * page comes first. The address block repeats "Verkauft von" with the seller on the next line.
 */
const goodsAndImportFee = [
  `Rechnung
Seite 1 von 1
USt. Gesamt 5,00 € 0,95 €
Gesamtpreis 5,95 €
Rechnungsdetails
Zahlungsreferenznummer 7SYNTHETICREF003
Verkauft von Beispiel Handel EU S.à r.l.
Rechnungsdatum
/Lieferdatum 21.10.2026
Rechnungsnummer DE00SYNT5AEUD
Zahlbetrag 5,95 € ALEX MUSTER
Verkauft von
Beispiel Handel EU S.à r.l.
Einfuhrgebühren 5,00 € 5,95 € 5,95 €`,
  `Rechnung
Seite 1 von 2
Gesamtpreis 67,83 €
Rechnungsdetails
Zahlungsreferenznummer 7SYNTHETICREF003
Verkauft von Beispiel Export LLC
Rechnungsdatum
/Lieferdatum 21.10.2026
Rechnungsnummer DE00SYNT5AEUD
Zahlbetrag 67,83 € ALEX MUSTER
Verkauft von
Beispiel Export LLC
Versandkosten 9,00 € 10,71 € 10,71 €
Aktionsrabatt -9,00 € -10,71 € -10,71 €`,
  `Rechnung
Rechnungsnummer DE00SYNT5AEUD
Seite 2 von 2
USt. Gesamt 57,00 € 10,83 €`,
];

/** A seller's own layout; the total line comes out reversed. */
const sellerCreditNote = [
  `Gutschrift
Nummer 2026-0001
Demo-Heft 12.35
Porto 0.00
12.35EURZwischensumme
Zwischensumme 12.35
Steuer 19 % 1.97
12.35EUREndsumme`,
];

const primeSummary = [
  `Order Summary
Subscription charged on 12 September 2026 Order No. D01-5550001-0000001
Item(s) Subtotal: €10.00
Total Before Tax: €10.00
MwSt: €1.90
Total for this Order: €11.90
Prime Membership Fee
€11.90`,
];

describe("parseDocumentTotal", () => {
  it("adds up every invoice bundled in one PDF, each once", () => {
    expect(parseDocumentTotal(twoInvoices)).toBe(3686);
  });

  it("counts a seller's receipt (Quittung) bundled with an invoice", () => {
    expect(parseDocumentTotal(receiptAndInvoice)).toBe(7173);
  });

  it("takes Zahlbetrag, what was charged, over Zwischensumme", () => {
    expect(parseDocumentTotal(financedByAmazon)).toBe(5992);
  });

  it("reads a single invoice", () => {
    expect(parseDocumentTotal([twoInvoices[0]!, twoInvoices[1]!])).toBe(2261);
  });

  it("reads German amounts with thousands separators", () => {
    expect(parseDocumentTotal(["Rechnungsnummer DE1\nZahlbetrag 1.234,56 €"])).toBe(123456);
  });

  it("reads the Endsumme of a seller's own layout, in either order", () => {
    expect(parseDocumentTotal(sellerCreditNote)).toBe(1235);
    expect(parseDocumentTotal(["Endsumme EUR 1234.50"])).toBe(123450);
  });

  it("reads the total of an Amazon order summary", () => {
    expect(parseDocumentTotal(primeSummary)).toBe(1190);
    expect(parseDocumentTotal(["Total for this Order: €1,234.56"])).toBe(123456);
    expect(parseDocumentTotal(["Total before VAT: €94.20\nGrand Total: €112.10"])).toBe(11210);
  });

  it("returns null when no total can be read", () => {
    expect(parseDocumentTotal(["Rechnung\nGesamtpreis 22,61 €"])).toBeNull();
    expect(parseDocumentTotal([""])).toBeNull();
  });

  it("returns null when one invoice shows two different amounts", () => {
    expect(
      parseDocumentTotal(["Rechnungsnummer DE1\nZahlbetrag 22,61 €", "Rechnungsnummer DE1\nZahlbetrag 23,61 €"]),
    ).toBeNull();
  });

  it("adds the goods and the import fee under one invoice number when each names its own seller", () => {
    expect(parseDocumentTotal(goodsAndImportFee)).toBe(7378);
    expect(parseDocumentTotal([goodsAndImportFee[1]!, goodsAndImportFee[2]!, goodsAndImportFee[0]!])).toBe(7378);
  });

  it("counts one invoice seen twice with its seller once", () => {
    const box = "Verkauft von Beispiel Export LLC\nRechnungsnummer DE1\nZahlbetrag 22,61 €";
    expect(parseDocumentTotal([box, box])).toBe(2261);
  });

  it("returns null when one invoice number has two amounts and a box names no seller", () => {
    expect(
      parseDocumentTotal([
        goodsAndImportFee[0]!.replace("Verkauft von Beispiel Handel EU S.à r.l.\n", ""),
        goodsAndImportFee[1]!,
      ]),
    ).toBeNull();
  });

  it("returns null when one invoice number has two amounts from the same seller", () => {
    expect(
      parseDocumentTotal([
        goodsAndImportFee[0]!.replaceAll("Beispiel Handel EU S.à r.l.", "Beispiel Export LLC"),
        goodsAndImportFee[1]!,
      ]),
    ).toBeNull();
  });

  it("returns null when two of three sellers under one invoice number share an amount", () => {
    const box = (seller: string, amount: string): string =>
      `Verkauft von ${seller}\nRechnungsnummer DE1\nZahlbetrag ${amount} €`;
    expect(
      parseDocumentTotal([box("Beispiel A", "10,00"), box("Beispiel B", "10,00"), box("Beispiel C", "5,00")]),
    ).toBeNull();
  });

  it("counts boxes of one invoice number that all show one amount once, whatever sellers they name", () => {
    const box = (seller: string): string => `Verkauft von ${seller}\nRechnungsnummer DE1\nZahlbetrag 22,61 €`;
    expect(parseDocumentTotal([box("Beispiel Export LLC"), box("Beispiel Handel EU")])).toBe(2261);
  });

  it("does not lend one invoice's seller to the next invoice's box", () => {
    const named = "Verkauft von Beispiel Export LLC\nRechnungsnummer DE1\nZahlbetrag 22,61 €";
    expect(parseDocumentTotal([named, "Rechnungsnummer DE1\nZahlbetrag 23,61 €"])).toBeNull();
  });

  it("never takes the address block's seller, on the next line, as a box's seller", () => {
    const named =
      "Verkauft von Beispiel Export LLC\nRechnungsnummer DE1\nZahlbetrag 22,61 €\nVerkauft von\nBeispiel Handel EU";
    expect(parseDocumentTotal([named, "Rechnungsnummer DE1\nZahlbetrag 23,61 €"])).toBeNull();
  });

  it("returns null when a seller's layout shows two different totals", () => {
    expect(parseDocumentTotal(["12.35EUREndsumme\n14.35EUREndsumme"])).toBeNull();
  });
});
