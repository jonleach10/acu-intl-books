import { describe, expect, it } from "vitest";
import { parseDate } from "../src/shared/dates";
import { parseMoneyFormat } from "../src/shared/program-format";
import { type CellInfo, EMPTY_CELL } from "../src/shared/sheet-cells";
import { type LedgerEntry, tellCredits } from "../src/shared/reimbursements/credits";
import { readMonthTab } from "../src/shared/reimbursements/month-rows";

const cell = (text: string): CellInfo =>
  text === "" ? EMPTY_CELL : { text, links: [], chipUris: [], numberValue: null };
const row = (...texts: string[]): CellInfo[] => texts.map(cell);
const EURO = { moneyFormat: parseMoneyFormat("€1,234.56")! };
const OCT = "(10) October 2026";
const HEADER = row("Date", "Vendor", "Amount", "Category", "Receipt");

const ledger = (tab: string, date: string, cents: number, vendor: string): LedgerEntry => ({
  tab,
  bookingDate: parseDate(date),
  amountCents: cents,
  vendor,
});

describe("readMonthTab", () => {
  it("reads each row below the header with its 1-based sheet row, through the program's money format", () => {
    const rows = readMonthTab(
      OCT,
      [
        HEADER,
        row("02.10.2026", "Example Vendor", "€120.00", "Travel"),
        row(),
        row("06.10.2026", "Spring Group", "plus €45.50", ""),
      ],
      EURO,
    );
    expect(rows).toEqual([
      {
        tab: OCT,
        row: 2,
        dateText: "02.10.2026",
        date: parseDate("02.10.2026"),
        vendor: "Example Vendor",
        amountText: "€120.00",
        amountCents: 12000,
        category: "Travel",
        plus: false,
      },
      {
        tab: OCT,
        row: 3,
        dateText: "",
        date: null,
        vendor: "",
        amountText: "",
        amountCents: null,
        category: "",
        plus: false,
      },
      {
        tab: OCT,
        row: 4,
        dateText: "06.10.2026",
        date: parseDate("06.10.2026"),
        vendor: "Spring Group",
        amountText: "plus €45.50",
        amountCents: 4550,
        category: "",
        plus: true,
      },
    ]);
  });

  it("reads another program's money format", () => {
    const de = { moneyFormat: parseMoneyFormat("1.234,56 €")! };
    const [r] = readMonthTab(OCT, [HEADER, row("09.10.2026", "Muster Print", "2.222,22 €", "Supplies")], de);
    expect(r!.amountCents).toBe(222222);
  });

  it("throws when the tab has no Date, Vendor, Amount and Category header", () => {
    expect(() => readMonthTab(OCT, [row("Date", "Vendor", "Amount")], EURO)).toThrow(/No header row/);
  });
});

describe("tellCredits", () => {
  const tab = (...rows: CellInfo[][]) => readMonthTab(OCT, [HEADER, ...rows], EURO);

  it("tells a row whose ledger row has a positive amount as a credit by the bank's sign, whatever its Category", () => {
    const rows = tab(row("06.10.2026", "Spring Group", "€45.50", "Travel"));
    const told = tellCredits(rows, [ledger(OCT, "06.10.2026", 4550, "spring group ")]);
    expect(told.rows.map((t) => [t.sign, t.bySign])).toEqual([["credit", true]]);
    expect(told.creditsWithoutSign).toBe(0);
    expect(told.splitRows).toBe(0);
  });

  it("tells a PAYMENT row whose ledger row is negative as a debit", () => {
    const rows = tab(row("06.10.2026", "Example Vendor", "plus €45.50", "PAYMENT"));
    const told = tellCredits(rows, [ledger(OCT, "06.10.2026", -4550, "Example Vendor")]);
    expect(told.rows.map((t) => [t.sign, t.bySign])).toEqual([["debit", true]]);
  });

  it("falls back to today's rule for a row with no ledger row, and counts the credits it finds so", () => {
    const rows = tab(
      row("06.10.2026", "Spring Group", "€45.50", "payment"),
      row("07.10.2026", "Another Program", "plus €10.00", "Other"),
      row("08.10.2026", "Example Vendor", "€30.00", "Travel"),
      row(),
    );
    const told = tellCredits(rows, []);
    expect(told.rows.map((t) => [t.sign, t.bySign])).toEqual([
      ["credit", false],
      ["credit", false],
      ["debit", false],
      ["debit", false],
    ]);
    expect(told.creditsWithoutSign).toBe(2);
  });

  it("joins on tab, booking date, amount and vendor: a ledger row that differs in any of them isn't the row's", () => {
    const rows = tab(row("06.10.2026", "Spring Group", "€45.50", "Travel"));
    for (const other of [
      ledger("(11) November 2026", "06.10.2026", 4550, "Spring Group"),
      ledger(OCT, "07.10.2026", 4550, "Spring Group"),
      ledger(OCT, "06.10.2026", 4551, "Spring Group"),
      ledger(OCT, "06.10.2026", 4550, "Another Program"),
    ]) {
      expect(tellCredits(rows, [other]).rows[0]).toMatchObject({ sign: "debit", bySign: false });
    }
  });

  it("joins a vendor that held a bank identifier to the ledger's, which has none of it", () => {
    const rows = tab(row("06.10.2026", "Spring Group 12345678", "€45.50", "Travel"));
    for (const vendor of ["Spring Group …", "Spring Group 12345678"]) {
      const told = tellCredits(rows, [ledger(OCT, "06.10.2026", 4550, vendor)]);
      expect(told.rows[0]).toMatchObject({ sign: "credit", bySign: true });
    }
  });

  it("tells a row whose ledger rows disagree on the sign as neither, and counts it", () => {
    const rows = tab(row("06.10.2026", "Spring Group", "€45.50", "PAYMENT"));
    const told = tellCredits(rows, [
      ledger(OCT, "06.10.2026", 4550, "Spring Group"),
      ledger(OCT, "06.10.2026", -4550, "Spring Group"),
    ]);
    expect(told.rows[0]).toMatchObject({ sign: "split", bySign: true });
    expect(told.splitRows).toBe(1);
    expect(told.creditsWithoutSign).toBe(0);
  });

  it("tells two rows of one key from two agreeing ledger rows", () => {
    const rows = tab(row("06.10.2026", "Spring Group", "€45.50", ""), row("06.10.2026", "Spring Group", "€45.50", ""));
    const told = tellCredits(rows, [
      ledger(OCT, "06.10.2026", 4550, "Spring Group"),
      ledger(OCT, "06.10.2026", 4550, "Spring Group"),
    ]);
    expect(told.rows.map((t) => t.sign)).toEqual(["credit", "credit"]);
  });

  it("skips ledger rows with no date, amount or vendor", () => {
    const rows = tab(row("06.10.2026", "Spring Group", "€45.50", ""));
    const told = tellCredits(rows, [
      { tab: OCT, bookingDate: null, amountCents: 4550, vendor: "Spring Group" },
      { tab: OCT, bookingDate: parseDate("06.10.2026"), amountCents: null, vendor: "Spring Group" },
      { tab: OCT, bookingDate: parseDate("06.10.2026"), amountCents: 4550, vendor: "" },
    ]);
    expect(told.rows[0]).toMatchObject({ sign: "debit", bySign: false });
  });
});
