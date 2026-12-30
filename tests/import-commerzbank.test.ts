import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { detectFormat } from "../src/tools/import-bank-statement/bank-format";
import { commerzbank, COMMERZBANK_HEADER } from "../src/tools/import-bank-statement/formats/commerzbank";

// Synthetic data only: the fixture (tests/fixtures/README.md) and the inline lines built with line().
const IBAN = "DE00123456780000000000";
const BOM = String.fromCharCode(0xfeff);
const FIXTURE = readFileSync(new URL("./fixtures/commerzbank-synthetic.csv", import.meta.url), "utf8");

interface LineSpec {
  booking?: string;
  value?: string;
  type?: string;
  text?: string;
  amount?: string;
  currency?: string;
  iban?: string;
  category?: string;
  sender?: string;
  recipient?: string;
  purpose?: string;
}

function line(o: LineSpec = {}): string {
  return [
    o.booking ?? "05.10.2026",
    o.value ?? o.booking ?? "05.10.2026",
    o.type ?? "Debit",
    o.text ?? "SHOP, CITY  DE Karte Nr. 1234 56XX XXXX 0000 Kartenzahlung Mastercard Debit 2026-10-03 10:00:00",
    o.amount ?? "-5",
    o.currency ?? "EUR",
    o.iban ?? IBAN,
    o.category ?? "",
    o.sender ?? "",
    o.recipient ?? "SHOP, CITY DE",
    o.purpose ?? "",
  ].join(";");
}

const statement = (...lines: string[]) => [COMMERZBANK_HEADER, ...lines].join("\r\n");

function parseOne(spec: LineSpec) {
  const result = commerzbank.parse(statement(line(spec)));
  expect(result.errors).toEqual([]);
  return result.booked[0]!;
}

describe("commerzbank.detect", () => {
  it("accepts the exact header, with or without a BOM, and rejects a changed one", () => {
    expect(commerzbank.detect(COMMERZBANK_HEADER)).toBe(true);
    expect(commerzbank.detect(`${BOM}${COMMERZBANK_HEADER}`)).toBe(true);
    expect(commerzbank.detect(COMMERZBANK_HEADER.replace("Sender", "Absender"))).toBe(false);
    expect(commerzbank.detect(`${BOM}${COMMERZBANK_HEADER};Extra`)).toBe(false);
  });
});

describe("commerzbank.parse: the fixture", () => {
  const result = commerzbank.parse(FIXTURE);

  it("reads every row, in file order with 1-based line numbers, and has no errors", () => {
    expect(result.errors).toEqual([]);
    expect(result.account).toBe(IBAN);
    expect(result.booked).toHaveLength(23);
    expect(result.pending).toHaveLength(2);
    expect(result.booked.map((r) => r.fileIndex)).toEqual(Array.from({ length: 23 }, (_, i) => i));
    expect(result.booked[0]!.line).toBe(4);
    expect(result.booked.at(-1)!.line).toBe(26);
    expect(result.pending.map((p) => p.line)).toEqual([2, 3]);
    expect(result.pending[0]).toEqual({
      line: 2,
      authorizedOn: "23.10.2026",
      counterparty: "KAUFHALLE MUSTER EG MUSTERSTADT",
      amountCents: -2745,
      purchasedAt: { date: { year: 2026, month: 10, day: 23 }, time: "09:14" },
    });
  });

  it("recognises every kind of row", () => {
    expect(result.booked.map((r) => r.kind)).toEqual([
      "card", // 0 card payment with the card number
      "card", // 1 girocard style
      "card", // 2 USD card payment
      "direct-debit", // 3
      "cash", // 4
      "transfer", // 5 credit
      "direct-debit", // 6
      "direct-debit", // 7 Amazon.de
      "direct-debit", // 8 marketplace
      "direct-debit", // 9 marketplace, same order
      "direct-debit", // 10 Prime
      "transfer", // 11
      "fee", // 12
      "transfer", // 13 with thousands separator
      "transfer", // 14 credit
      "fee", // 15
      "currency-exchange", // 16
      "transfer", // 17 card refund
      "transfer", // 18 card refund
      "fee", // 19
      "fee", // 20
      "fee", // 21
      "transfer", // 22 payment from abroad
    ]);
  });

  it("keeps the exchange row's fields in place and drops the stray semicolon from its text", () => {
    const exchange = result.booked[16]!;
    expect(exchange.amountCents).toBe(-18640);
    expect(exchange.bankCategory).toBeNull();
    expect(exchange.counterparty).toBe("Commerzbank AG");
    expect(exchange.identityText).toBe("Ankauf von Sorten Kurs 1,0810 Währungen: 200,00 USD");
    expect(exchange.exchange).toEqual({ amount: "200.00", currency: "USD" });
  });

  it("reads the amount with a thousands separator, the bank category and the booking date", () => {
    expect(result.booked[13]!.amountCents).toBe(-246813);
    expect(result.booked[0]!.bankCategory).toBe("Groceries");
    expect(result.booked[22]!.bookingDate).toEqual({ year: 2026, month: 9, day: 1 });
    expect(result.booked[22]!.amountCents).toBe(1111111);
  });

  it("reads the order IDs, including the Prime one, and the cash fee", () => {
    expect(result.booked[7]!.amazonOrderIds).toEqual(["302-0000001-0000001"]);
    expect(result.booked[8]!.amazonOrderIds).toEqual(["302-0000003-0000003"]);
    expect(result.booked[10]!.amazonOrderIds).toEqual(["D01-0000002-0000002"]);
    expect(result.booked[3]!.amazonOrderIds).toEqual([]);
    expect(result.booked[4]!.cashFeeCents).toBe(333);
    expect(result.booked[0]!.cashFeeCents).toBeNull();
    expect(result.booked[4]!.cashFeeNotRead).toBeUndefined();
  });

  it("reads card refunds from Commerzbank AG by the merchant in the purpose, with no card number", () => {
    const refund = result.booked[17]!;
    expect(refund.counterparty).toBe("BEISPIELFLUG BOOKING, MUSTERSTADT DE");
    expect(refund.purpose).toBe("BEISPIELFLUG BOOKING, MUSTERSTADT DE");
    expect(refund.sepaReference).toBeNull();
    expect(refund.amountCents).toBe(20415);
  });

  it("reads the USD card row", () => {
    expect(result.booked[2]!.foreign).toEqual({ amount: "80.00", currency: "USD", rate: "1.1234", feeCents: 112 });
    expect(result.booked[2]!.foreignNotRead).toBe(false);
  });
});

describe("commerzbank.parse: anchors", () => {
  it("errors on a row with two possible IBAN/currency anchors, or none, naming the line", () => {
    const twice = line({ text: `TEXT;EUR;${IBAN};x;y;z;w;q` });
    const none = "05.10.2026;05.10.2026;Debit;TEXT;-5;EUR;not an iban;;;SHOP;";
    const result = commerzbank.parse(statement(line(), twice, none));
    expect(result.booked).toHaveLength(1);
    expect(result.errors.map((e) => e.line)).toEqual([3, 4]);
    expect(result.errors[0]!.reason).toMatch(/anchor|IBAN/i);
  });

  it("rejects a quoted field", () => {
    const result = commerzbank.parse(statement(line({ text: '"quoted"' })));
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]!.reason).toMatch(/quote/i);
  });
});

describe("commerzbank.parse: amounts", () => {
  it.each([
    ["-5", -500],
    ["-14,3", -1430],
    ["318,67", 31867],
    ["-1.234,56", -123456],
    ["4816,2", 481620],
  ])("reads %s as %i cents", (amount, cents) => {
    expect(parseOne({ amount }).amountCents).toBe(cents);
  });

  it.each(["12.5", "abc", "", "1,234.56", "1,"])("rejects %j", (amount) => {
    const result = commerzbank.parse(statement(line({ amount })));
    expect(result.booked).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]!.reason).toMatch(/amount/i);
  });
});

describe("commerzbank.parse: dates and pending rows", () => {
  it("files a blank booking date with 'authorized on' as pending", () => {
    const result = commerzbank.parse(
      statement(line({ booking: "", value: "", text: "LIEFERIX/MUSTERSTADT authorized on 22.10.2026, 20:15", amount: "-28,45", recipient: "LIEFERIX MUSTERSTADT" })),
    );
    expect(result.errors).toEqual([]);
    expect(result.booked).toEqual([]);
    expect(result.pending).toEqual([
      {
        line: 2,
        authorizedOn: "22.10.2026",
        counterparty: "LIEFERIX MUSTERSTADT",
        amountCents: -2845,
        purchasedAt: { date: { year: 2026, month: 10, day: 22 }, time: "20:15" },
      },
    ]);
  });

  it("errors on a blank date without 'authorized on' and on an impossible date", () => {
    const result = commerzbank.parse(statement(line({ booking: "", value: "" }), line({ booking: "31.02.2026" })));
    expect(result.errors.map((e) => e.line)).toEqual([2, 3]);
    expect(result.errors[0]!.reason).toMatch(/date/i);
  });
});

describe("commerzbank.parse: currency and account", () => {
  it("errors on a currency other than EUR", () => {
    const result = commerzbank.parse(statement(line({ currency: "USD" })));
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]!.reason).toMatch(/currency/i);
  });

  it("errors on a row from another account, without printing either IBAN", () => {
    const result = commerzbank.parse(statement(line(), line({ iban: "DE00999999990000000000" })));
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]!.line).toBe(3);
    expect(result.errors[0]!.reason).not.toContain("DE00");
  });
});

describe("commerzbank.parse: kinds", () => {
  it.each([
    [{ type: "Debit", text: "A Karte Nr. 1 Kartenzahlung Mastercard Debit" }, "card"],
    [{ type: "Debit", text: "A//B 2026-10-19T16:17:18 KFN 0  VJ 9912 Kartenzahlung" }, "card"],
    [{ type: "Debit", text: "A End-To-End Reference: X Mandate Reference: Y SEPA-CORE-DIRECT DEBIT subsequent" }, "direct-debit"],
    [{ type: "Debit", text: "A Mandate Reference: Y" }, "direct-debit"],
    [{ type: "Transfer", text: "A" }, "transfer"],
    [{ type: "Cash deposit/withdrawal", text: "A" }, "cash"],
    [{ type: "Foreign currencies & precious metals", text: "A" }, "currency-exchange"],
    [{ type: "Debit", text: "Ankauf von Sorten A" }, "currency-exchange"],
    [{ type: "Debit", text: "Verkauf von Sorten A" }, "currency-exchange"],
    [{ type: "Interest/charges", text: "A" }, "fee"],
    [{ type: "Debit", text: "something else" }, "other"],
  ])("%j is %s", (spec, kind) => {
    expect(parseOne(spec).kind).toBe(kind);
  });
});

describe("commerzbank.parse: counterparty", () => {
  it("is the Recipient for debits and the Sender for credits", () => {
    expect(parseOne({ amount: "-5", sender: "S", recipient: "R" }).counterparty).toBe("R");
    expect(parseOne({ amount: "5", sender: "S", recipient: "R" }).counterparty).toBe("S");
  });

  it("falls back to the other column, then to the start of the booking text", () => {
    expect(parseOne({ amount: "-5", sender: "S", recipient: "" }).counterparty).toBe("S");
    expect(parseOne({ amount: "5", sender: "", recipient: "R" }).counterparty).toBe("R");
    expect(parseOne({ sender: "", recipient: "", text: "FIRST PART, CITY  DE Karte Nr. 1" }).counterparty).toBe("FIRST PART");
    expect(parseOne({ sender: "", recipient: "", text: "SHOP/CITY 2026" }).counterparty).toBe("SHOP");
    expect(parseOne({ sender: "", recipient: "", text: "SHOP Karte Nr. 1" }).counterparty).toBe("SHOP");
    expect(parseOne({ sender: "", recipient: "", text: "X".repeat(60) }).counterparty).toBe("X".repeat(40));
  });

  it("collapses whitespace", () => {
    expect(parseOne({ recipient: "  A   B  " }).counterparty).toBe("A B");
  });
});

describe("commerzbank.parse: SEPA reference", () => {
  const sepa = (text: string) => parseOne({ type: "Transfer", text }).sepaReference;

  it("stops at the next label and keeps an internal space", () => {
    expect(sepa("A End-To-End Reference: DEMO REF42 Mandate Reference: M1 ID Of Ordering Party: D")).toBe("DEMO REF42");
    expect(sepa("A End-To-End Reference: REF1 Customer Reference: C1")).toBe("REF1");
    expect(sepa("A End-To-End Reference: REF1 ID Of Ordering Party: D")).toBe("REF1");
    expect(sepa("A End-To-End Reference: AB.1.CD.2")).toBe("AB.1.CD.2");
  });

  it("gives null for NOTPROVIDED, xxxx, an empty reference and no reference", () => {
    expect(sepa("A End-To-End Reference: NOTPROVIDED")).toBeNull();
    expect(sepa("A End-To-End Reference: xxxx Customer Reference: 1")).toBeNull();
    expect(sepa("A End-To-End Reference: Customer Reference: 1")).toBeNull();
    expect(sepa("A")).toBeNull();
  });
});

describe("commerzbank.parse: Amazon order IDs", () => {
  it("come from the purpose first (including D01-), then the booking text, without duplicates", () => {
    const row = parseOne({
      text: "AMAZON 302-0000000-0000002 and D01-0000000-0000003 and 302-0000000-0000001",
      purpose: "302-0000000-0000001 x D01-0000000-0000003 302-0000000-0000001",
    });
    expect(row.amazonOrderIds).toEqual(["302-0000000-0000001", "D01-0000000-0000003", "302-0000000-0000002"]);
  });

  it("falls back to the booking text when the purpose has none", () => {
    expect(parseOne({ text: "AMAZON 302-0000000-0000002 x", purpose: "nothing" }).amazonOrderIds).toEqual(["302-0000000-0000002"]);
  });

  it("does not find an ID that a wrap space split, or one inside a longer token", () => {
    expect(parseOne({ text: "AMAZON 302-0000000-00000 02", purpose: "" }).amazonOrderIds).toEqual([]);
    expect(parseOne({ text: "AMAZON X302-0000000-0000002 302-0000000-00000021", purpose: "" }).amazonOrderIds).toEqual([]);
  });
});

describe("commerzbank.parse: foreign currency", () => {
  const card = (details: string, amount: string) =>
    parseOne({ text: `SHOP US Karte Nr. 1 Kartenzahlung Debit 2026-10-03 10:00:00 ${details}`, amount });

  it("reads the original amount, rate and fee", () => {
    expect(card("Originalbetrag: 60.00 USD Kurs: 1.1247 Entgelt Auslandseinsatz: 0.80 EUR", "-54,15").foreign).toEqual({
      amount: "60.00",
      currency: "USD",
      rate: "1.1247",
      feeCents: 80,
    });
  });

  it("reads it without a fee, and with comma decimals", () => {
    expect(card("Originalbetrag: 60,00 USD Kurs: 1,1247", "-53,35").foreign).toEqual({
      amount: "60.00",
      currency: "USD",
      rate: "1.1247",
      feeCents: null,
    });
  });

  it("sets it to null and flags the row when the arithmetic is off by more than a cent", () => {
    const row = card("Originalbetrag: 60.00 USD Kurs: 1.1247 Entgelt Auslandseinsatz: 0.8 0 EUR", "-54,15");
    expect(row.foreign).toBeNull();
    expect(row.foreignNotRead).toBe(true);
  });

  it("accepts a difference of one cent", () => {
    expect(card("Originalbetrag: 60.00 USD Kurs: 1.1247 Entgelt Auslandseinsatz: 0.80 EUR", "-54,16").foreign).not.toBeNull();
  });

  it("does not look for it on rows without Originalbetrag", () => {
    const row = parseOne({});
    expect(row.foreign).toBeNull();
    expect(row.foreignNotRead).toBe(false);
  });
});

describe("commerzbank.parse: currency exchange", () => {
  it("reads the foreign amount", () => {
    const row = parseOne({ type: "Foreign currencies & precious metals", text: "Ankauf von Sorten Währungen: 270,00 USD;", amount: "-243,85" });
    expect(row.exchange).toEqual({ amount: "270.00", currency: "USD" });
    expect(row.identityText).toBe("Ankauf von Sorten Währungen: 270,00 USD");
  });
});

describe("commerzbank.parse: purchase timestamp", () => {
  const at = (date: { year: number; month: number; day: number }, time: string) => ({ date, time });

  it("reads style 1 on card rows, in both wordings", () => {
    expect(
      parseOne({ text: "S, C  DE Karte Nr. 1 Kartenzahlung Muster Card Debit 2026-10-20 12:13:14" }).purchasedAt,
    ).toEqual(at({ year: 2026, month: 10, day: 20 }, "12:13:14"));
    expect(
      parseOne({ text: "S, C  DE Karte Nr. 1 Kartenzahlung Mastercard Debit 2026-09-03 08:01:02" }).purchasedAt,
    ).toEqual(at({ year: 2026, month: 9, day: 3 }, "08:01:02"));
  });

  it("reads style 2 (ISO timestamp) and keeps a midnight timestamp", () => {
    expect(parseOne({ text: "S 12 GIR 1//MUSTERSTADT 2026-09-17T19:05:46 KFN 0  VJ 9912 Kartenzahlung" }).purchasedAt).toEqual(
      at({ year: 2026, month: 9, day: 17 }, "19:05:46"),
    );
    expect(parseOne({ text: "S Kartenzahlung Debit 2026-09-17 00:00:00" }).purchasedAt?.time).toBe("00:00:00");
  });

  it("reads it on cash withdrawals", () => {
    expect(
      parseOne({ type: "Cash deposit/withdrawal", text: "ATM Karte Nr. 1 Bargeldauszahlung Debit 2026-10-14 09:10:11 Bargeldauszahlung: 400,00 EUR" })
        .purchasedAt,
    ).toEqual(at({ year: 2026, month: 10, day: 14 }, "09:10:11"));
  });

  it("is null when a wrap space split the timestamp, or the date is not real", () => {
    expect(parseOne({ text: "S Kartenzahlung Debit 2026-10-20 12:13: 14" }).purchasedAt).toBeNull();
    expect(parseOne({ text: "S Kartenzahlung Debit 2026-10-2 0 12:13:14" }).purchasedAt).toBeNull();
    expect(parseOne({ text: "S Kartenzahlung Debit 2026-02-31 12:13:14" }).purchasedAt).toBeNull();
    expect(parseOne({ text: "S Kartenzahlung Debit 2026-10-20 25:13:14" }).purchasedAt).toBeNull();
  });

  it("is null on rows that are not card or cash rows", () => {
    expect(parseOne({ type: "Transfer", text: "A 2026-10-20 12:13:14" }).purchasedAt).toBeNull();
  });

  it("is read on pending rows from 'authorized on'", () => {
    const result = commerzbank.parse(statement(line({ booking: "", value: "", text: "LIEFERIX/MUSTERSTADT authorized on 22.10.2026, 20:15" })));
    expect(result.pending[0]!.purchasedAt).toEqual(at({ year: 2026, month: 10, day: 22 }, "20:15"));
  });

  it("is filled for the fixture's card and cash rows", () => {
    const booked = commerzbank.parse(FIXTURE).booked;
    expect(booked[0]!.purchasedAt).toEqual(at({ year: 2026, month: 10, day: 19 }, "12:13:14"));
    expect(booked[1]!.purchasedAt?.time).toBe("16:17:18");
    expect(booked[4]!.purchasedAt?.date.day).toBe(11);
    expect(booked[5]!.purchasedAt).toBeNull();
  });
});

describe("detectFormat", () => {
  it("finds the format from the first line, with the BOM", () => {
    expect(detectFormat(FIXTURE)).toBe(commerzbank);
  });

  it("throws on an unknown format and on an ambiguous one", () => {
    expect(() => detectFormat("a;b;c\r\n1;2;3")).toThrow(/Unknown statement format/);
    expect(() => detectFormat(FIXTURE, [commerzbank, { ...commerzbank, id: "other" }])).toThrow(/Ambiguous/);
  });
});

describe("commerzbank.parse: file shape", () => {
  it("strips the BOM, accepts LF line endings and ignores blank lines", () => {
    const text = `${BOM}${COMMERZBANK_HEADER}\n${line()}\n\n`;
    const result = commerzbank.parse(text);
    expect(result.errors).toEqual([]);
    expect(result.booked).toHaveLength(1);
  });
});
