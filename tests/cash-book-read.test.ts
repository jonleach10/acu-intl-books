// Seam 2 (#65a): the Cash tab's reader, pure, on synthetic cells. It reads the tab as cash-balance's planner does, so
// it is checked against that planner's outputs on the same cells. Made-up vendors and amounts.

import { describe, expect, it } from "vitest";
import { readCashAmount, readCashBook, unreadCashLines, unreadOpeningLines } from "../src/shared/cash-book/read";
import { cell } from "../src/sandbox/fakes/sheets";
import type { CellInfo } from "../src/shared/sheet-cells";
import { planCashBalance } from "../src/tools/cash-balance/balance";

const DEFAULT = { cashWithdrawalCategory: "CASH WITHDRAW" };
const CHIP = cell("Kiosk receipt", { chipUris: ["https://drive.google.com/file/d/demo-cash-1/view"] });

/** A Cash tab line (no header): A Date, B Vendor, C Amount, D Category, E Details, F balance, G receipt. */
function cashLine(
  date: string | CellInfo,
  vendor: string,
  amount: string,
  category: string,
  details: string,
  balance = "",
  receipt: CellInfo = cell(""),
): CellInfo[] {
  return [
    typeof date === "string" ? cell(date) : date,
    cell(vendor),
    cell(amount),
    cell(category),
    cell(details),
    cell(balance),
    receipt,
  ];
}

// A spread of lines: a withdrawal, payments with and without a receipt, a serial date, an unreadable date, a line
// that is neither, a line with no amount, Category and Details in other cases, and a payment shown negative.
const SPREAD: CellInfo[][] = [
  cashLine("04.09.2026", "Beispielbank ATM", "€100.00", "CASH WITHDRAW", "", "€100.00"),
  cashLine("12.09.2026", "Fiktiv Kiosk", "€23.40", "", "CASH PAYMENT drinks", "€76.60", CHIP),
  // 46284 is 19.09.2026 as Sheets counts days.
  cashLine(cell("46284", 46284), "Muster Wochenmarkt", "€30.00", "", "cash payment fruit", "€46.60"),
  cashLine("sometime", "Beispiel Copyshop", "-€6.50", "", "CASH PAYMENT  copies", "€40.10", cell("Paper receipt")),
  cashLine("20.09.2026", "Beispielbank ATM", "€50.00", "cash withdraw", "", "€90.10"),
  cashLine("21.09.2026", "Note to self", "€5.00", "", "counted the box", "€90.10"),
  cashLine("22.09.2026", "Fiktiv Kiosk", "", "", "CASH PAYMENT", ""),
];

describe("readCashBook", () => {
  it("reads every line with an amount, with its row, date, vendor, amount, kind, Details, F and G", () => {
    const lines = readCashBook(SPREAD, DEFAULT);

    expect(lines.map((l) => [l.row, l.kind, l.vendor, l.cents])).toEqual([
      [1, "withdrawal", "Beispielbank ATM", 10000],
      [2, "payment", "Fiktiv Kiosk", 2340],
      [3, "payment", "Muster Wochenmarkt", 3000],
      [4, "payment", "Beispiel Copyshop", 650],
      [5, "withdrawal", "Beispielbank ATM", 5000],
      [6, "other", "Note to self", 500],
    ]);
    expect(lines[1]).toEqual({
      row: 2,
      date: { year: 2026, month: 9, day: 12 },
      vendor: "Fiktiv Kiosk",
      cents: 2340,
      kind: "payment",
      details: "CASH PAYMENT drinks",
      balanceShown: "€76.60",
      hasReceipt: true,
      receiptFileId: "demo-cash-1",
    });
    expect(lines[2]!.date).toEqual({ year: 2026, month: 9, day: 19 });
    expect(lines[3]).toMatchObject({ date: null, hasReceipt: true, receiptFileId: null });
  });

  it("reads the tab as cash-balance does: its payments, those without a receipt, and its withdrawals", () => {
    const lines = readCashBook(SPREAD, DEFAULT);
    // With no month tabs, every Cash tab withdrawal is one the month tabs lack.
    const balance = planCashBalance({ cashCells: SPREAD, monthTabs: [], manifest: [] });
    const dateText = (d: { day: number; month: number; year: number } | null) =>
      d ? `${String(d.day).padStart(2, "0")}.${String(d.month).padStart(2, "0")}.${d.year}` : "";
    const payments = lines.filter((l) => l.kind === "payment");

    expect(payments.reduce((s, l) => s + l.cents, 0)).toBe(balance.totals.accountedCents);
    expect(
      payments
        .filter((l) => !l.hasReceipt)
        .map((l) => ({ row: l.row, date: dateText(l.date), vendor: l.vendor, amountCents: l.cents })),
    ).toEqual(balance.paymentsWithoutReceipt);
    expect(
      lines
        .filter((l) => l.kind === "withdrawal")
        .map((l) => ({ row: l.row, date: dateText(l.date), amountCents: l.cents })),
    ).toEqual(balance.missingOnMonthTabs);
  });

  it("tells a withdrawal by the program's Category, ignoring case", () => {
    const cells = [
      cashLine("04.09.2026", "Beispielbank ATM", "€100.00", "Bargeld", ""),
      cashLine("09.09.2026", "Beispielbank ATM", "€45.00", "CASH WITHDRAW", ""),
    ];

    expect(readCashBook(cells, { cashWithdrawalCategory: "BARGELD" }).map((l) => l.kind)).toEqual([
      "withdrawal",
      "other",
    ]);
  });
});

describe("an amount written another way", () => {
  it.each<[string, CellInfo, number | null | "unreadable"]>([
    ["text that is an amount", cell("€12.50"), 1250],
    ["a number shown with the sign after it", cell("12.50 €", 12.5), 1250],
    ["a number shown as euros alone", cell("13 €", 12.5), 1250],
    ["a number shown with a comma, and a minus", cell("-1.234,50 €", -1234.5), -123450],
    ["a number that shows nothing", cell("", 12.5), 1250],
    ["nothing", cell(""), null],
    ["words", cell("about 12"), "unreadable"],
    // "12.5" typed where that is a day in May: the cell holds the day's number.
    ["a number shown as a date", cell("12.05.2026", 46154), "unreadable"],
    ["an error", cell("#REF!"), "unreadable"],
    ["a date with two digits for its year", cell("12.05.26", 46154), "unreadable"],
    ["a date and its time", cell("12.05.2026 12:00", 46154.5), "unreadable"],
    ["a time", cell("12:30", 0.5208), "unreadable"],
  ])("reads %s", (_what, amount, cents) => {
    expect(readCashAmount(amount)).toBe(cents);
  });

  // An amount as the sheet may hold it, on each kind of line.
  const line = (amount: CellInfo, category: string, details: string) =>
    cashLine("12.09.2026", "Elster Kiosk", "", category, details, "", CHIP).map((c, i) => (i === 2 ? amount : c));
  const cells = [
    line(cell("12.50 €", 12.5), "", "CASH PAYMENT"),
    line(cell("12,50 Euro"), "", "CASH PAYMENT"),
    line(cell("fifty"), "CASH WITHDRAW", ""),
    line(cell("five"), "", "CARD FEE"),
    // A heading, or a note, is no cash line.
    line(cell("Amount"), "Category", "Details"),
    line(cell(""), "", "CASH PAYMENT"),
  ];

  it("names the withdrawals, payments and fees it can't read, and no other line", () => {
    expect(readCashBook(cells, DEFAULT).map((l) => [l.row, l.cents])).toEqual([[1, 1250]]);
    expect(unreadCashLines(cells, DEFAULT).map((l) => [l.row, l.shows])).toEqual([
      [2, "12,50 Euro"],
      [3, "fifty"],
      [4, "five"],
    ]);
  });

  it("has no bank identifier in what cash-balance lists of them", () => {
    const typed = cashLine("12.09.2026", "Kiosk DE00123456781234567890", "", "", "CASH PAYMENT").map((c, i) =>
      i === 2 ? cell("to DE00123456781234567890") : c,
    );
    const [listed] = planCashBalance({ cashCells: [typed], monthTabs: [], manifest: [] }).unreadAmounts;
    expect([listed!.vendor, listed!.shows]).toEqual(["Kiosk …", "to …"]);
  });

  it("reads and names the same as cash-balance does", () => {
    const balance = planCashBalance({ cashCells: cells, monthTabs: [], manifest: [] });
    expect(balance.totals.accountedCents).toBe(1250);
    expect(balance.unreadAmounts).toEqual(
      unreadCashLines(cells, DEFAULT).map(({ row, vendor, shows }) => ({
        tab: "Cash",
        row,
        date: "12.09.2026",
        vendor,
        shows,
      })),
    );
  });
});

describe("readCashBook: a new year's opening line (#633)", () => {
  const opening = (amount: string, category = "", details = "CASH CARRIED OVER") =>
    cashLine("01.01.2027", "", amount, category, details);

  it.each(["CASH CARRIED OVER", " cash carried over", "Cash carried over from 2026"])(
    "is a kind of its own with Details of %j, whatever its Category",
    (details) => {
      const kinds = ["", "CASH WITHDRAW"].map((c) => readCashBook([opening("€40.00", c, details)], DEFAULT)[0]!.kind);
      expect(kinds).toEqual(["opening", "opening"]);
    },
  );

  it("isn't there while its amount is empty, nor named as one that can't be read", () => {
    expect(readCashBook([opening("")], DEFAULT)).toEqual([]);
    expect(unreadOpeningLines([opening("")], DEFAULT)).toEqual([]);
  });

  it("is named by itself when its amount is only text, since it counts only while the year before is not open", () => {
    const cells = [opening("about forty")];
    expect(unreadCashLines(cells, DEFAULT)).toEqual([]);
    expect(unreadOpeningLines(cells, DEFAULT).map((l) => [l.row, l.shows])).toEqual([[1, "about forty"]]);
  });
});

describe("readCashBook: the card fee's line (#418)", () => {
  const kindOf = (category: string, details: string) =>
    readCashBook([cashLine("04.09.2026", "Beispielbank ATM", "€5.00", category, details)], DEFAULT)[0]!.kind;

  it.each(["CARD FEE", "card fee", " Card Fee "])("reads Details of %j as a fee", (details) => {
    expect(kindOf("", details)).toBe("fee");
  });

  it("reads a fee by its Details whatever its Category is, the withdrawals' own included", () => {
    expect([kindOf("Bank Fees", "CARD FEE"), kindOf("CASH WITHDRAW", "CARD FEE")]).toEqual(["fee", "fee"]);
  });

  it.each([
    ["CASH PAYMENT card fee", "payment"],
    ["CARD FEE refund", "other"],
    ["", "other"],
  ])("doesn't read Details of %j as a fee", (details, kind) => {
    expect(kindOf("", details)).toBe(kind);
  });
});
