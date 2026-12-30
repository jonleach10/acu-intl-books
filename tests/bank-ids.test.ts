// The one bank-identifier scrub (src/shared/bank-ids.ts). Synthetic values only: DE00 IBANs and the
// standard example IBAN.

import { describe, expect, it } from "vitest";
import {
  findIbanShapes,
  findLowerCaseIbanShapes,
  isIban,
  maskAccount,
  maskIban,
  scrubBankIds,
} from "../src/shared/bank-ids";

describe("scrubBankIds", () => {
  it("blanks an IBAN written in one piece", () => {
    expect(scrubBankIds("Paid to DE00123456780000009876 today")).toBe("Paid to … today");
    expect(scrubBankIds("DE89370400440532013000")).toBe("…");
  });

  it("blanks an IBAN printed in groups of four", () => {
    expect(scrubBankIds("IBAN DE89 3704 0044 0532 0130 00, Kaufmuster")).toBe("IBAN …, Kaufmuster");
    expect(scrubBankIds("DE89 3704 0044 0532 0130 00 ref")).toBe("… ref");
    expect(scrubBankIds("DE00 1234 5678 0000 0098 76")).toBe("…");
  });

  it("blanks an IBAN whose groups are split by no-break spaces, as text copied from a web page or PDF carries", () => {
    // The separators below are U+00A0 no-break spaces, not plain spaces.
    expect(scrubBankIds("Überweisung an DE00 1234 5678 0000 0098 76 Kaufmuster")).toBe("Überweisung an … Kaufmuster");
  });

  it("blanks an IBAN whose groups wrap onto a second line in a cell", () => {
    expect(scrubBankIds("Überweisung an DE00 1234 5678\n0000 0098 76 Kaufmuster")).toBe("Überweisung an … Kaufmuster");
  });

  it("blanks a SEPA creditor ID", () => {
    expect(scrubBankIds("Gläubiger-ID DE00ZZZ00000000042 Lastschrift")).toBe("Gläubiger-ID … Lastschrift");
  });

  it("blanks runs of 8 or more digits, such as an account number or a mandate, and keeps shorter numbers", () => {
    expect(scrubBankIds("mandate 123456789 order 1234567")).toBe("mandate … order 1234567");
    expect(scrubBankIds("Kto 0012345678, Beleg 4711, 12.03.2026 14:05")).toBe("Kto …, Beleg 4711, 12.03.2026 14:05");
  });

  it("blanks a card number printed in groups of four", () => {
    expect(scrubBankIds("Karte 0000 1111 2222 3333 gezahlt")).toBe("Karte … gezahlt");
  });

  it("blanks the value after a bank label, where the shape alone is too short to tell", () => {
    expect(scrubBankIds("BIC: MUSTDE00XXX, Kaufmuster")).toBe("BIC: …, Kaufmuster");
    expect(scrubBankIds("SWIFT MUSTDE00")).toBe("SWIFT …");
    expect(scrubBankIds("Konto-Nr. 1234567 BLZ 000 000 00")).toBe("Konto-Nr. … BLZ …");
    expect(scrubBankIds("Kontonummer: 765432, Kto.-Nr. 99")).toBe("Kontonummer: …, Kto.-Nr. …");
    expect(scrubBankIds("Mandatsreferenz: M-0001/ABC end")).toBe("Mandatsreferenz: … end");
    expect(scrubBankIds("Mandate Reference:M0001 Customer Reference:NOTPROVIDED")).toBe(
      "Mandate Reference:… Customer Reference:NOTPROVIDED",
    );
  });

  it("blanks a mandate reference after the English label in sentence case", () => {
    // English SEPA direct-debit receipts print "Mandate reference", lower-case r.
    expect(scrubBankIds("SEPA Direct Debit, Mandate reference: MREF-2026-0417, Kaufmuster")).toBe(
      "SEPA Direct Debit, Mandate reference: …, Kaufmuster",
    );
  });

  it("blanks a mandate reference after Mandatsreferenz-Nr. and Mandatsreferenznummer", () => {
    expect(scrubBankIds("Lastschrift, Mandatsreferenz-Nr.: KD-4711-A, Kaufmuster")).toBe(
      "Lastschrift, Mandatsreferenz-Nr.: …, Kaufmuster",
    );
    expect(scrubBankIds("Mandatsreferenznummer: KD-4711-A")).toBe("Mandatsreferenznummer: …");
  });

  it("blanks an account number after a bare Konto label", () => {
    expect(scrubBankIds("Bankverbindung: Musterbank, Konto 1234567, BLZ 000 000 00")).toBe(
      "Bankverbindung: Musterbank, Konto …, BLZ …",
    );
  });

  it("keeps a bank label with no value after it, and ordinary words", () => {
    const text = "Bezahlt per SWIFT transfer, BIC below; Kontoauszug 3, Bankverbindung siehe Rückseite";
    expect(scrubBankIds(text)).toBe(text);
  });

  it("keeps Amazon order numbers and invoice numbers whole", () => {
    const text = "Order 302-1234567-1234567, D01-1234567-1234567; Rechnungsnummer DE00A1BCDEFGH, DE00BC234DEFG";
    expect(scrubBankIds(text)).toBe(text);
  });
});

describe("masking", () => {
  it("shows only the last four characters of the account", () => {
    expect(maskAccount("DE00123456780000009876")).toBe("…9876");
  });

  it("masks an IBAN inside a file name", () => {
    expect(maskIban("DE00123456780000009876_EUR_31-10-2026_0930.csv")).toBe("DE…9876_EUR_31-10-2026_0930.csv");
    expect(maskIban("EUR_31-10-2026_1915.csv")).toBe("EUR_31-10-2026_1915.csv");
  });

  // macOS's default file system ignores case, so a path typed in lower case opens the bank's DE…_EUR_….csv.
  it("masks an IBAN in lower case like one in capitals, upper-casing that name", () => {
    expect(maskIban("de00123456780000009876_eur_31-10-2026_0930.csv")).toBe("DE…9876_EUR_31-10-2026_0930.CSV");
    expect(maskIban("kontoauszug_de00123456780000009876.csv")).toBe("KONTOAUSZUG_DE…9876.CSV");
  });

  it("masks an IBAN in mixed case like one in capitals, upper-casing that name", () => {
    expect(maskIban("De00123456780000009876_Eur_31-10-2026_0930.csv")).toBe("DE…9876_EUR_31-10-2026_0930.CSV");
    expect(maskIban("dE00123456780000009876.csv")).toBe("DE…9876.CSV");
  });

  it("masks every IBAN when a name holds one in capitals and one in lower case", () => {
    expect(maskIban("DE00123456780000009876_de00876543210000001234.csv")).toBe("DE…9876_DE…1234.CSV");
  });

  it("keeps the case of a name with no IBAN, or with IBANs only in capitals", () => {
    expect(maskIban("Statement_June_2026.csv")).toBe("Statement_June_2026.csv");
    expect(maskIban("Auszug DE00123456780000009876 eur.csv")).toBe("Auszug DE…9876 eur.csv");
  });

  it("masks an IBAN in lower case glued to other text, as one in capitals is", () => {
    expect(maskIban("kontoauszugde00123456780000009876.csv")).toBe("KONTOAUSZUGDE…9876.CSV");
    expect(maskIban("2026de00123456780000009876.csv")).toBe("2026DE…9876.CSV");
  });

  it("masks an IBAN in lower case whose account starts with a bank code in letters", () => {
    expect(maskIban("gb29nwbk60161331926819.csv")).toBe("GB…6819.CSV");
  });

  // Upper-cased, a word, a year and a month run together take an IBAN's shape; in lower case they aren't one.
  it("leaves a name with no IBAN as it is, even with words and numbers run together", () => {
    for (const name of [
      "Kontoauszug2026September.csv",
      "kontoauszug2026september.csv",
      "Umsaetze2026Q3Commerzbank.csv",
      "Kontoauszug01092026bis30092026.csv",
    ]) {
      expect(maskIban(name)).toBe(name);
    }
  });
});

describe("findIbanShapes", () => {
  it("counts each IBAN shape in the text, in one piece or in groups of four", () => {
    expect(findIbanShapes("Paid to DE00123456780000009876, and to DE89 3704 0044 0532 0130 00.")).toBe(2);
    expect(findIbanShapes("Summe 12,50 EUR")).toBe(0);
  });

  it("counts a German IBAN with OCR slips split over two lines as one shape", () => {
    expect(findIbanShapes("DEOO 1234 5678\n0000 0098 76")).toBe(1);
    expect(findIbanShapes("DEOO 1234 5678\r\n0000 0098 76")).toBe(1);
  });

  it("doesn't take DE and a column of short numbers as a German IBAN", () => {
    expect(findIbanShapes("DE\n12.10.2026 14:05\n3,70\n2,80")).toBe(0);
  });

  it("takes an IBAN in lower case only as its own word, so a long run of hex isn't one", () => {
    expect(findIbanShapes("an de00123456780000009876 und de89 3704 0044 0532 0130 00")).toBe(2);
    expect(findIbanShapes("TSE 9c4be27d1f05aa38e6b0d4c97f12e3a8b5d06c2f9e1a7b43d8c05f6e2a9b17d4")).toBe(0);
  });
});

describe("findLowerCaseIbanShapes", () => {
  it("counts the IBAN shapes not in capitals, which the scrub leaves alone", () => {
    expect(findLowerCaseIbanShapes("an de00123456780000009876 und de89 3704 0044 0532 0130 00")).toBe(2);
    expect(findLowerCaseIbanShapes("an De00 1234 5678 0000 0098 76")).toBe(1);
    expect(findLowerCaseIbanShapes("an DE00123456780000009876 und DE89 3704 0044 0532 0130 00")).toBe(0);
    expect(findLowerCaseIbanShapes("TSE 9c4be27d1f05aa38e6b0d4c97f12e3a8b5d06c2f9e1a7b43d8c05f6e2a9b17d4")).toBe(0);
  });
});

describe("isIban", () => {
  it("takes a whole field that is an IBAN in one piece, and nothing else", () => {
    expect(isIban("DE00123456780000009876")).toBe(true);
    expect(isIban("DE89370400440532013000")).toBe(true);
    expect(isIban("DE89 3704 0044 0532 0130 00")).toBe(false);
    expect(isIban("EUR")).toBe(false);
    expect(isIban("x DE00123456780000009876")).toBe(false);
    expect(isIban("DE00A1BCDEFGH")).toBe(false);
  });
});
