// The blackout before reading (src/shared/blackout.ts): the pure check that decides whether a scan's text
// may go to Claude. Synthetic documents only: DE00 IBANs, the standard example IBAN and invented vendors.

import { describe, expect, it } from "vitest";
import { scrubBankIds } from "../src/shared/bank-ids";
import { bankDetailTriggers, cleanForReading, holdMessage, isUsableText, routeScan } from "../src/shared/blackout";

const kinds = (text: string) => bankDetailTriggers(text).map((t) => t.kind);

const RECEIPT = ["Kaufmuster Bäckerei", "Brötchen 2 x 0,55", "Kaffee 2,85", "Summe EUR 3,95", "18.03.2026 08:35"].join(
  "\n",
);

/** A made-up TSE serial number as a German till prints it (KassenSichV): 64 hex characters, here lower case. */
const TSE_SERIAL = "9c4be27d1f05aa38e6b0d4c97f12e3a8b5d06c2f9e1a7b43d8c05f6e2a9b17d4";

describe("bankDetailTriggers: IBAN shapes", () => {
  it("fires on an IBAN in one piece and in groups of four", () => {
    expect(kinds("Überweisung an DE00123456780000009876")).toEqual(["iban"]);
    expect(kinds("Zahlung an DE89 3704 0044 0532 0130 00 erbeten")).toEqual(["iban"]);
  });

  it("fires on an IBAN split over two lines after its label", () => {
    expect(kinds("Empfänger:\nDE00 1234 5678\n0000 0098 76")).toEqual(["iban"]);
  });

  it("fires on an IBAN in lower case", () => {
    expect(kinds("an de00123456780000009876")).toEqual(["iban"]);
    expect(kinds("an de89 3704 0044 0532 0130 00")).toEqual(["iban"]);
  });

  it("fires on a German IBAN with OCR slips: O for 0, I or l for 1", () => {
    expect(kinds("an DEOO 1234 5678 0000 0098 76")).toEqual(["iban"]);
    expect(kinds("an DE00 I234 5678 0000 0098 76")).toEqual(["iban"]);
    expect(kinds("an DE89 37O4 0044 0532 0l30 00")).toEqual(["iban"]);
  });

  it("fires on a German IBAN split over two lines with an OCR slip in its check digits", () => {
    expect(kinds("Empfänger:\nDEOO 1234 5678\n0000 0098 76")).toEqual(["iban"]);
    expect(kinds("Empfänger:\nDEOO 1234 5678 \n 0000 0098 76")).toEqual(["iban"]);
    expect(kinds("Empfänger:\nDE\nOO 1234 5678 0000 0098 76")).toEqual(["iban"]);
  });

  it("fires on DE and 20 digits in odd groupings, with spaces or dots between them", () => {
    expect(kinds("an DE00 12 345 678 000 000 987 6")).toEqual(["iban"]);
    expect(kinds("an DE 00 123456 78 0000 009876")).toEqual(["iban"]);
    expect(kinds("an DE00.1234.5678.0000.0098.76")).toEqual(["iban"]);
    expect(kinds("an DE00  1234  5678  0000  0098  76")).toEqual(["iban"]);
  });

  it("finds nothing on an ordinary till receipt", () => {
    expect(kinds(RECEIPT)).toEqual([]);
  });
});

describe("bankDetailTriggers: bank-details keywords", () => {
  const KEYWORDS = [
    "IBAN",
    "BIC",
    "Bankverbindung",
    "Kontonummer",
    "Gläubiger-ID",
    "Mandatsreferenz",
    "SWIFT",
    "Konto-Nr",
    "Konto-Nummer",
    "Kto. Nr.",
    "Account no.",
    "account number",
    "SORT CODE",
    "BLZ",
    "Bankleitzahl",
    "Gläubiger-Identifikationsnummer",
  ];

  it.each(KEYWORDS)("fires on %s alone and inside a sentence", (word) => {
    expect(kinds(word)).toEqual(["keyword"]);
    expect(kinds(`Bitte überweisen Sie, ${word} siehe unten.`)).toEqual(["keyword"]);
  });

  it("ignores case", () => {
    expect(kinds("iban: siehe unten")).toEqual(["keyword"]);
    expect(kinds("BANKVERBINDUNG")).toEqual(["keyword"]);
    expect(kinds("Konto Nr. siehe unten")).toEqual(["keyword"]);
  });

  it("fires on OCR slips and on umlauts written out", () => {
    expect(kinds("1BAN: siehe unten")).toEqual(["keyword"]);
    expect(kinds("lBAN: siehe unten")).toEqual(["keyword"]);
    expect(kinds("Glaubiger-ID siehe unten")).toEqual(["keyword"]);
    expect(kinds("Glaeubiger-ID siehe unten")).toEqual(["keyword"]);
    expect(kinds("Glaeubiger-Identifikationsnummer siehe unten")).toEqual(["keyword"]);
  });

  it("doesn't fire on words that only hold the letters", () => {
    expect(kinds("Libanon Imbiss, Kontoauszug, Bicycle, Swiftly, Ablzug, Account notes, Resort codes")).toEqual([]);
  });
});

describe("bankDetailTriggers: invoice words (Q2-B)", () => {
  it.each(["Rechnungsnummer", "Invoice number", "Zahlungsziel", "zahlbar bis"])("fires on %s", (words) => {
    expect(kinds(`Musterfirma GmbH\n${words}: 14 Tage\nSumme 120,00 EUR`)).toEqual(["invoice"]);
  });

  it("ignores case and the spacing between two words", () => {
    expect(kinds("RECHNUNGSNUMMER 2026-0042")).toEqual(["invoice"]);
    expect(kinds("INVOICE  NUMBER 2026-0042")).toEqual(["invoice"]);
    expect(kinds("Zahlbar\nbis 30.11.2026")).toEqual(["invoice"]);
  });

  it("doesn't fire on a restaurant bill headed Rechnung", () => {
    const bill = ["Gasthaus Kaufmuster", "Rechnung", "Tisch 4", "Schnitzel 14,50", "Summe 14,50 EUR", "Vielen Dank"];
    expect(kinds(bill.join("\n"))).toEqual([]);
  });

  it("doesn't fire on other invoice words", () => {
    expect(kinds("Rechnungsdatum 01.10.2026, Invoice, Faktura, Lastschrift")).toEqual([]);
  });

  it("lists each kind that fires, once", () => {
    const invoice = "Rechnungsnummer 7\nIBAN DE00123456780000009876\nBIC MUSTDE00XXX\nzahlbar bis 30.11.2026";
    expect(kinds(invoice)).toEqual(["iban", "keyword", "invoice"]);
  });
});

describe("bankDetailTriggers: what isn't an IBAN", () => {
  it("passes Amazon order and invoice numbers", () => {
    expect(kinds("Bestellnummer 302-1234567-1234567, D01-1234567-1234567")).toEqual([]);
    expect(kinds("Belegnummer DE00A1BCDEFGH, DE00BC234DEFG")).toEqual([]);
  });

  it("passes a masked card number", () => {
    expect(kinds("Karte ************1234 Visa")).toEqual([]);
    expect(kinds("Karte **** **** **** 1234")).toEqual([]);
  });

  it("passes a run of dates and times", () => {
    expect(kinds("Zeitraum 01.09.2026 - 30.09.2026, gedruckt 02.10.2026 14:05:33")).toEqual([]);
    expect(kinds("01.09.2026 30.09.2026 02.10.2026 03.10.2026")).toEqual([]);
  });

  it("passes a VAT number, and a VAT number with the date and time after it", () => {
    expect(kinds("USt-IdNr. DE000000000")).toEqual([]);
    expect(kinds("USt-IdNr.: DE000000000 12.03.2026 14:05")).toEqual([]);
  });

  it("passes a till receipt's TSE serial number in lower-case hex", () => {
    expect(kinds(`TSE-Seriennummer:\n${TSE_SERIAL}`)).toEqual([]);
    expect(kinds(`TSE-Seriennummer: ${TSE_SERIAL}`)).toEqual([]);
  });
});

describe("isUsableText", () => {
  // 23 letters in 5 words of 3 or more letters, and 17 digits: 40 letters and digits in all.
  const AT_THRESHOLD = "Brot Milch Kaese Summe Euro 12,50 3,70 0,45 14,05 8:14";

  it("refuses no pages, empty pages and whitespace", () => {
    expect(isUsableText([])).toBe(false);
    expect(isUsableText([""])).toBe(false);
    expect(isUsableText([" \n\t ", "\n\n"])).toBe(false);
  });

  it("refuses a few stray characters", () => {
    expect(isUsableText(["~ . , | ' 1 l", "- _ 0 o"])).toBe(false);
  });

  it("takes text at the threshold, also when it's spread over pages", () => {
    expect(isUsableText([AT_THRESHOLD])).toBe(true);
    expect(isUsableText(["Brot Milch Kaese 12,50 3,70", "Summe Euro 0,45 14,05 8:14"])).toBe(true);
  });

  it("refuses text one letter or digit under the threshold", () => {
    expect(isUsableText([AT_THRESHOLD.replace("Euro", "Eur")])).toBe(false);
    expect(isUsableText([AT_THRESHOLD.replace("8:14", "8:1")])).toBe(false);
  });

  it("refuses enough characters in too few words", () => {
    expect(isUsableText(["Brot Milch Kaese Summe 12,50 3,70 0,45 14,05 8:14 9,99 1,11 a b"])).toBe(false);
  });
});

describe("cleanForReading", () => {
  const INVOICE = [
    "Musterfirma GmbH",
    "Rechnungsnummer 2026-0042",
    "Datum 12.10.2026",
    "Beratung 1 x 100,00",
    "Summe 119,00 EUR",
    "zahlbar bis 26.10.2026",
    "Bankverbindung",
    "Musterbank Musterstadt",
    "IBAN: DE00 1234 5678 0000 0098 76",
    "BIC: MUSTDE00XXX",
    "Kontonummer:",
    "1234567",
    "Mandatsreferenz: M-0001/ABC",
  ].join("\n");

  const cleaned = (text: string): string => {
    const result = cleanForReading(text);
    if (!("text" in result)) throw new Error(`held: ${result.held}`);
    return result.text;
  };

  it("removes a labelled IBAN, a BIC, an account number on the line after its label, and a mandate reference", () => {
    const text = cleaned(INVOICE);
    for (const value of ["DE00", "1234 5678", "MUSTDE00XXX", "1234567", "M-0001/ABC", "Musterbank"]) {
      expect(text).not.toContain(value);
    }
    expect(bankDetailTriggers(text).map((t) => t.kind)).toEqual(["invoice"]);
  });

  it("keeps the vendor, the total, the date and the invoice words", () => {
    const text = cleaned(INVOICE);
    for (const kept of [
      "Musterfirma GmbH",
      "Summe 119,00 EUR",
      "Datum 12.10.2026",
      "Rechnungsnummer 2026-0042",
      "zahlbar bis 26.10.2026",
    ]) {
      expect(text).toContain(kept);
    }
  });

  it("blanks a keyword's line and the next line with text, which the scrub can't tell is an account", () => {
    const text = "Musterfirma GmbH\nSumme 12,00 EUR\nKonto-Nr. bei der Musterbank:\n\n765-4321\n12.10.2026";
    expect(cleaned(text)).toBe("Musterfirma GmbH\nSumme 12,00 EUR\n\n\n\n12.10.2026");
  });

  it("blanks one value line per label line when the labels stand in a column above their values", () => {
    // How OCR and a PDF text layer read a two-column footer: all the labels, then all the values.
    const notice = [
      "Musterfirma GmbH",
      "Ankündigung der SEPA-Lastschrift",
      "Betrag 49,90 EUR",
      "Fällig am 01.12.2026",
      "Gläubiger-ID:",
      "Mandatsreferenz:",
      "DE00ZZZ00000012345",
      "M-0001/ABC",
    ].join("\n");
    const text = cleaned(notice);
    expect(text).not.toContain("DE00ZZZ");
    expect(text).not.toContain("M-0001/ABC");
    expect(text).toContain("Betrag 49,90 EUR");
    expect(text).toContain("Fällig am 01.12.2026");

    const footer = ["Musterfirma GmbH", "Summe 119,00 EUR", "Kontonummer:", "BLZ:", "1234567", "7654321"].join("\n");
    expect(cleaned(footer)).toBe("Musterfirma GmbH\nSumme 119,00 EUR\n\n\n\n");
  });

  it("holds when an IBAN shape the scrub missed is still there on the second check", () => {
    // Odd groups: the scrub's pattern misses it, and no keyword stands on the line before it.
    const text = "Musterfirma GmbH\nRechnungsnummer 7\nSumme 12,00 EUR\nDE00 12 345 678 000 000 987 6";
    expect(scrubBankIds(text)).toBe(text);
    expect(cleanForReading(text)).toEqual({ held: "uncleaned" });
  });

  it("holds an IBAN the scrub missed even when its label's line blanking would take part of it", () => {
    // O for 0 in the check digits, and split over two lines: blanking the line below "IBAN:" would leave the
    // account number on the line after it.
    const lines = [
      "Musterfirma GmbH",
      "Rechnungsnummer 7",
      "Summe 119,00 EUR",
      "IBAN:",
      "DEOO 1234 5678",
      "0000 0098 76",
    ];
    expect(cleanForReading(lines.join("\n"))).toEqual({ held: "uncleaned" });
  });

  it("holds an IBAN in lower case, alone, in groups and after its label: the scrub knows only capitals", () => {
    // In groups, the scrub's card rule would take the middle and leave "de89 … 00" for no check to find.
    for (const line of [
      "Überweisung an de00123456780000009876",
      "Überweisung an de89 3704 0044 0532 0130 00",
      "Überweisung an de00 1234 5678\n0000 0098 76",
      "iban: de00 1234 5678 0000 0098 76",
      "iban:\nde00123456780000009876",
    ]) {
      expect(cleanForReading(`Musterfirma GmbH\nRechnungsnummer 7\nSumme 12,00 EUR\n${line}`)).toEqual({
        held: "uncleaned",
      });
    }
  });
});

describe("routeScan", () => {
  const BILL = ["Gasthaus Kaufmuster", "Rechnung", "Tisch 4", "Schnitzel 14,50", "Summe 14,50 EUR", "12.10.2026 19:42"];

  it("holds a scan with no text at all, or none that's usable", () => {
    expect(routeScan(null)).toEqual({ route: "hold", reason: "no-text" });
    expect(routeScan([])).toEqual({ route: "hold", reason: "no-text" });
    expect(routeScan(["", "~ . ,"])).toEqual({ route: "hold", reason: "no-text" });
  });

  it("sends a receipt with no trigger as the scan, and a restaurant bill headed Rechnung too", () => {
    expect(routeScan([RECEIPT])).toEqual({ route: "scan" });
    expect(routeScan([BILL.join("\n")])).toEqual({ route: "scan" });
  });

  it("sends a till receipt with its TSE serial number in lower-case hex as the scan, not held", () => {
    const receipt = [RECEIPT, "TSE-Seriennummer:", TSE_SERIAL, "TSE-Signaturzähler: 4711"].join("\n");
    expect(routeScan([receipt])).toEqual({ route: "scan" });
  });

  it("sends a till receipt with its TSE serial number in upper-case hex as text, not held", () => {
    const receipt = [RECEIPT, "TSE-Seriennummer:", TSE_SERIAL.toUpperCase(), "TSE-Signaturzähler: 4711"].join("\n");
    const route = routeScan([receipt]);
    if (route.route !== "text") throw new Error(`route: ${route.route}`);
    expect(route.text).toContain("Summe EUR 3,95");
  });

  it("sends a triggered scan as its cleaned text, with no IBAN shape or keyword in it", () => {
    const page1 = "Musterfirma GmbH\nRechnungsnummer 2026-0042\nDatum 12.10.2026\nSumme 119,00 EUR\nIBAN:";
    const page2 = "DE00 1234 5678 0000 0098 76\nVielen Dank für Ihren Auftrag";
    const route = routeScan([page1, page2]);
    if (route.route !== "text") throw new Error(`route: ${route.route}`);
    expect(route.text).toContain("Summe 119,00 EUR");
    expect(route.text).toContain("Vielen Dank");
    expect(route.text).not.toContain("DE00");
    expect(bankDetailTriggers(route.text).map((t) => t.kind)).toEqual(["invoice"]);
  });

  it("holds a triggered scan whose text can't be cleaned", () => {
    const page = [...BILL, "Überweisung an DE00.1234.5678.0000.0098.76"].join("\n");
    expect(routeScan([page])).toEqual({ route: "hold", reason: "uncleaned" });
  });

  it("holds a scan whose IBAN is split over two lines with O for 0 in its check digits", () => {
    const page = ["Musterfirma GmbH", "Summe 119,00 EUR", "12.10.2026", "Empfänger:", "DEOO 1234 5678", "0000 0098 76"];
    expect(routeScan([page.join("\n")])).toEqual({ route: "hold", reason: "uncleaned" });
  });
});

describe("holdMessage", () => {
  it("tells the admin, in plain words, why the scan is held and what to do", () => {
    expect(holdMessage("no-text")).toBe(
      "Held before reading: No text could be found on it, so it couldn't be checked for bank details. Type its vendor, total and date.",
    );
    expect(holdMessage("uncleaned")).toBe(
      "Held before reading: It shows bank details that couldn't be removed. Type its vendor, total and date.",
    );
  });

  it("never quotes the scan: no digits, and nothing but plain ASCII, since it reaches the reports", () => {
    const route = routeScan(["Musterfirma GmbH\nSumme 12,00 EUR\nÜberweisung an DE00.1234.5678.0000.0098.76"]);
    if (route.route !== "hold") throw new Error(`route: ${route.route}`);
    for (const reason of [route.reason, "no-text" as const]) {
      expect(holdMessage(reason)).not.toMatch(/\d/);
      expect(holdMessage(reason)).toMatch(/^[\x20-\x7E]+$/);
    }
  });
});
