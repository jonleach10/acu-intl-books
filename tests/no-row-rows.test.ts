import { describe, expect, it } from "vitest";
import { addDays, type CalendarDate, formatDate, parseDate } from "../src/shared/dates";
import {
  copyRows,
  MAX_SEARCH,
  MAX_SUGGESTIONS,
  type NoRowReceipt,
  pickRowSuggestions,
  pickRowWindow,
  rowWords,
  type RowChoice,
  searchFilledRows,
  searchRows,
  type ShowFormat,
} from "../src/shared/no-row/rows";
import { parseMoneyFormat } from "../src/shared/program-format";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import type { InboxSheetRow } from "../src/tools/receipts-inbox/rows";

// Synthetic data only: made-up vendors, amounts and dates.
const OCTOBER = "(10) October 2026";
const NOVEMBER = "(11) November 2026";
const date = (text: string): CalendarDate => parseDate(text);

const DEFAULT: ShowFormat = { moneyFormat: parseMoneyFormat("€1,234.56")!, dateFormat: "DD.MM.YYYY" };
const GERMAN: ShowFormat = { moneyFormat: parseMoneyFormat("1.234,56 €")!, dateFormat: "YYYY-MM-DD" };

const aliases = parseAliasTable({
  vendors: [
    { match: "EBK SHOP", vendor: "Example Bakery" },
    { match: "Example Bakery", vendor: "Example Bakery" },
  ],
  credits: [],
  creditDefault: "PAYMENT",
});
const noAliases = parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" });

const RECEIPT: NoRowReceipt = {
  vendor: "Example Bakery",
  amountCents: 1200,
  date: date("20.10.2026"),
  kind: "receipt",
};
const INVOICE: NoRowReceipt = { ...RECEIPT, kind: "invoice" };

let nextRow = 10;
function row(over: Partial<InboxSheetRow> = {}): InboxSheetRow {
  const d = over.date === undefined ? date("21.10.2026") : over.date;
  const cents = over.amountCents ?? 1200;
  return {
    tab: OCTOBER,
    rowIndex: nextRow++,
    date: d,
    dateText: d ? formatDate(d) : "",
    amountCents: cents,
    amountText: `€${(cents / 100).toFixed(2)}`,
    vendor: "Example Bakery",
    category: "Food",
    hasReceipt: false,
    receiptFileId: null,
    receiptCol: 5,
    ...over,
  };
}
const filled = (over: Partial<InboxSheetRow> = {}): InboxSheetRow =>
  row({ hasReceipt: true, receiptFileId: `file-${nextRow}`, ...over });
const ids = (choices: readonly RowChoice[]): number[] => choices.map((c) => c.row.rowIndex);

describe("pickRowWindow", () => {
  it("is ten days either side for a receipt", () => {
    expect(pickRowWindow(RECEIPT)).toEqual({ from: date("10.10.2026"), to: date("30.10.2026") });
  });

  it("is the invoice window for an invoice: seven days before to 60 after", () => {
    expect(pickRowWindow(INVOICE)).toEqual({ from: date("13.10.2026"), to: date("19.12.2026") });
  });
});

describe("pickRowSuggestions: what fits", () => {
  const other = (cents: number) => row({ vendor: "Muster Market", amountCents: cents });

  it("takes another vendor within 20% of the total, at 20% exactly, both ways", () => {
    const total = { ...RECEIPT, amountCents: 1000 };
    const above = other(1200);
    const over = other(1201);
    const below = other(800);
    const under = other(799);
    expect(ids(pickRowSuggestions(total, [above, over, below, under], noAliases, DEFAULT)).sort()).toEqual(
      [above.rowIndex, below.rowIndex].sort(),
    );
  });

  it("takes the same vendor at any amount", () => {
    const far = row({ amountCents: 9900 });
    const choices = pickRowSuggestions(RECEIPT, [far], noAliases, DEFAULT);
    expect(ids(choices)).toEqual([far.rowIndex]);
    expect(choices[0]).toMatchObject({ vendorAgrees: true, exact: false, mark: null });
  });

  it("takes the same vendor through the vendor rules", () => {
    const aliased = row({ vendor: "EBK SHOP 0042", amountCents: 9900 });
    expect(ids(pickRowSuggestions(RECEIPT, [aliased], noAliases, DEFAULT))).toEqual([]);
    expect(ids(pickRowSuggestions(RECEIPT, [aliased], aliases, DEFAULT))).toEqual([aliased.rowIndex]);
  });

  it("keeps a receipt's rows within ten days either side", () => {
    const at = (days: number) => row({ date: addDays(RECEIPT.date, days) });
    const minus10 = at(-10);
    const plus10 = at(10);
    const plus11 = at(11);
    const minus11 = at(-11);
    expect(ids(pickRowSuggestions(RECEIPT, [minus10, plus10, plus11, minus11], noAliases, DEFAULT)).sort()).toEqual(
      [minus10.rowIndex, plus10.rowIndex].sort(),
    );
  });

  it("keeps an invoice's rows from seven days before to 60 after", () => {
    const at = (days: number) => row({ date: addDays(INVOICE.date, days) });
    const minus7 = at(-7);
    const minus8 = at(-8);
    const plus60 = at(60);
    const plus61 = at(61);
    expect(ids(pickRowSuggestions(INVOICE, [minus7, minus8, plus60, plus61], noAliases, DEFAULT)).sort()).toEqual(
      [minus7.rowIndex, plus60.rowIndex].sort(),
    );
  });

  it("never suggests a filled row, an N/A row, an Amazon row, money in, or a row with no date or amount", () => {
    const rows = [
      filled(),
      row({ hasReceipt: true }), // N/A: a receipt cell with no file
      row({ targetOnly: "amazon" }),
      row({ targetOnly: "money-in" }),
      row({ date: null }),
      row({ amountCents: 0 }),
    ];
    expect(pickRowSuggestions(RECEIPT, rows, noAliases, DEFAULT)).toEqual([]);
  });
});

describe("pickRowSuggestions: the order", () => {
  it("puts the vendor's exact amount first, then the vendor, then amount distance, then days, then tab and row", () => {
    const vendorFar = row({ amountCents: 1500 });
    const otherClose = row({ vendor: "Muster Market", amountCents: 1210 });
    const otherCloseLater = row({ vendor: "Muster Market", amountCents: 1190, date: date("25.10.2026") });
    const otherFurther = row({ vendor: "Muster Market", amountCents: 1100 });
    const vendorExact = row({ amountCents: 1200, date: date("28.10.2026") });
    const vendorNear = row({ amountCents: 1201 });
    const tieNovember = row({
      tab: NOVEMBER,
      rowIndex: 1,
      vendor: "Muster Market",
      amountCents: 1300,
      date: date("23.10.2026"),
    });
    const tieOctober = row({ rowIndex: 90, vendor: "Muster Market", amountCents: 1100, date: date("17.10.2026") });

    const order = pickRowSuggestions(
      RECEIPT,
      [tieNovember, otherFurther, vendorFar, otherCloseLater, otherClose, vendorNear, tieOctober, vendorExact],
      noAliases,
      DEFAULT,
    ).map((c) => c.row);
    expect(order).toEqual([
      vendorExact,
      vendorNear,
      vendorFar,
      otherClose,
      otherCloseLater,
      otherFurther,
      tieOctober,
      tieNovember,
    ]);
  });

  it("gives at most 20", () => {
    const rows = Array.from({ length: 25 }, () => row());
    expect(pickRowSuggestions(RECEIPT, rows, noAliases, DEFAULT)).toHaveLength(MAX_SUGGESTIONS);
    expect(MAX_SUGGESTIONS).toBe(20);
  });
});

describe("searchRows", () => {
  const bakery = row({
    vendor: "Example Bakery",
    amountCents: 123456,
    date: date("11.09.2026"),
    tab: "(9) September 2026",
  });
  const market = row({ vendor: "Muster-Market GmbH", amountCents: 4700, date: date("20.10.2026") });
  const amazon = row({ vendor: "Amazon", amountCents: 999, targetOnly: "amazon" });
  const moneyIn = row({ vendor: "Example Refund", amountCents: 2000, amountText: "+€20.00", targetOnly: "money-in" });
  const done = filled({ vendor: "Muster Market", amountCents: 4700 });
  const all = [bakery, market, amazon, moneyIn, done];

  it("finds the vendor case and punctuation blind", () => {
    expect(ids(searchRows("muster market", RECEIPT, all, noAliases, DEFAULT))).toEqual([market.rowIndex]);
    expect(ids(searchRows("BAKERY", RECEIPT, all, noAliases, DEFAULT))).toEqual([bakery.rowIndex]);
  });

  it("finds an amount typed in the program's money format", () => {
    expect(ids(searchRows("€1,234.56", RECEIPT, all, noAliases, DEFAULT))).toEqual([bakery.rowIndex]);
    expect(ids(searchRows("1.234,56 €", RECEIPT, all, noAliases, GERMAN))).toEqual([bakery.rowIndex]);
    expect(ids(searchRows("47.00", RECEIPT, all, noAliases, DEFAULT))).toEqual([market.rowIndex]);
  });

  it("finds a date as shown, in the program's date format", () => {
    expect(ids(searchRows("11.09.2026", RECEIPT, all, noAliases, DEFAULT))).toEqual([bakery.rowIndex]);
    expect(ids(searchRows("2026-09-11", RECEIPT, all, noAliases, GERMAN))).toEqual([bakery.rowIndex]);
  });

  it("searches every row a person may name, and marks Amazon rows and money in", () => {
    const amazonFound = searchRows("amazon", RECEIPT, all, noAliases, DEFAULT);
    expect(amazonFound.map((c) => c.mark)).toEqual(["amazon"]);
    const refund = searchRows("refund", RECEIPT, all, noAliases, DEFAULT);
    expect(refund.map((c) => c.mark)).toEqual(["money-in"]);
  });

  it("shows money in with a leading +, as the sheet and Files to do", () => {
    const [refund] = searchRows("refund", RECEIPT, all, noAliases, DEFAULT);
    expect(refund!.words.amount).toBe("+€20.00");
    expect(searchRows("refund", RECEIPT, all, noAliases, GERMAN)[0]!.words.amount).toBe("+20,00 €");
    expect(searchRows("muster", RECEIPT, all, noAliases, DEFAULT)[0]!.words.amount).toBe("€47.00");
  });

  it("never finds a filled row", () => {
    expect(ids(searchRows("47.00", RECEIPT, all, noAliases, DEFAULT))).not.toContain(done.rowIndex);
  });

  it("gives nothing for an empty query", () => {
    expect(searchRows("", RECEIPT, all, noAliases, DEFAULT)).toEqual([]);
    expect(searchRows("   ", RECEIPT, all, noAliases, DEFAULT)).toEqual([]);
  });

  it("gives at most 50", () => {
    const rows = Array.from({ length: 60 }, () => row({ vendor: "Muster Market" }));
    expect(searchRows("muster", RECEIPT, rows, noAliases, DEFAULT)).toHaveLength(MAX_SEARCH);
    expect(MAX_SEARCH).toBe(50);
  });
});

describe("copyRows", () => {
  it("offers filled rows with a file, of the same amount, in the receipt's window, whose vendor agrees", () => {
    const copy = filled();
    const otherAmount = filled({ amountCents: 1300 });
    const otherVendor = filled({ vendor: "Muster Market" });
    const outsideWindow = filled({ date: date("26.10.2026") }); // a receipt's window is 0 to 5 days
    const notApplicable = row({ hasReceipt: true, receiptFileId: null });
    const open = row();
    const amazonFiled = filled({ targetOnly: "amazon" });
    const choices = copyRows(
      RECEIPT,
      [copy, otherAmount, otherVendor, outsideWindow, notApplicable, open, amazonFiled],
      noAliases,
      DEFAULT,
    );
    expect(ids(choices)).toEqual([copy.rowIndex]);
    expect(choices[0]).toMatchObject({ vendorAgrees: true, exact: true });
  });

  it("uses the vendor rules", () => {
    const aliased = filled({ vendor: "EBK SHOP 0042" });
    expect(ids(copyRows(RECEIPT, [aliased], aliases, DEFAULT))).toEqual([aliased.rowIndex]);
  });
});

describe("searchFilledRows", () => {
  it("searches every filled row with a file, never an N/A or open row", () => {
    const withFile = filled({ vendor: "Muster Market", amountCents: 4700, date: date("01.08.2026") });
    const notApplicable = row({ vendor: "Muster Market", hasReceipt: true, receiptFileId: null });
    const open = row({ vendor: "Muster Market" });
    expect(ids(searchFilledRows("muster", RECEIPT, [withFile, notApplicable, open], noAliases, DEFAULT))).toEqual([
      withFile.rowIndex,
    ]);
    expect(ids(searchFilledRows("47.00", RECEIPT, [withFile, notApplicable, open], noAliases, DEFAULT))).toEqual([
      withFile.rowIndex,
    ]);
    expect(searchFilledRows("", RECEIPT, [withFile], noAliases, DEFAULT)).toEqual([]);
  });
});

describe("rowWords", () => {
  it("gives the date, vendor, amount and month in the program's formats", () => {
    const r = row({ vendor: "Example Bakery", amountCents: 1460, date: date("20.10.2026") });
    expect(rowWords(r, DEFAULT)).toEqual({
      date: "20.10.2026",
      vendor: "Example Bakery",
      amount: "€14.60",
      month: "October",
    });
    expect(rowWords(r, GERMAN)).toEqual({
      date: "2026-10-20",
      vendor: "Example Bakery",
      amount: "14,60 €",
      month: "October",
    });
  });

  it("takes the month from the tab, by name", () => {
    const lateBooking = row({ tab: NOVEMBER, date: date("30.10.2026") });
    expect(rowWords(lateBooking, DEFAULT).month).toBe("November");
  });

  it("shows money in with a leading +, in the program's money format", () => {
    const refund = row({ amountCents: 2000, amountText: "+€20.00", targetOnly: "money-in" });
    expect(rowWords(refund, DEFAULT).amount).toBe("+€20.00");
    expect(rowWords(refund, GERMAN).amount).toBe("+20,00 €");
    expect(rowWords(row({ amountCents: 2000, targetOnly: "amazon" }), DEFAULT).amount).toBe("€20.00");
  });

  it("shows an amount it can't read as the cell has it, as it does an unreadable date", () => {
    const typed = row({ amountCents: 0, amountText: " 12,34 € ", date: null, dateText: " 1.10.26 " });
    expect(rowWords(typed, DEFAULT)).toMatchObject({ date: "1.10.26", amount: "12,34 €" });
  });

  it("never names a row number", () => {
    const rows = [row({ rowIndex: 33 }), row({ vendor: "Muster Market", rowIndex: 7, amountCents: 1100 })];
    const all = [
      ...pickRowSuggestions(RECEIPT, rows, noAliases, DEFAULT),
      ...searchRows("muster", RECEIPT, rows, noAliases, DEFAULT),
    ];
    expect(all.length).toBeGreaterThan(0);
    for (const choice of all) for (const text of Object.values(choice.words)) expect(text).not.toMatch(/\brow \d/i);
  });
});
