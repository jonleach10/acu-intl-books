// Seam 2 (#418): which withdrawal each CARD FEE line on the Cash tab belongs to, pure. The lines come from
// readCashBook and the withdrawals from bankWithdrawals, on made-up cells. Made-up vendors, dates and amounts.

import { describe, expect, it } from "vitest";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { bankWithdrawals } from "../src/shared/cash-book/allocate";
import { feesOnCashTab } from "../src/shared/cash-book/fees";
import { readCashBook } from "../src/shared/cash-book/read";

const PROGRAM = { cashWithdrawalCategory: "CASH WITHDRAW" };

/** The bank's withdrawals on September's month tab, one per date, each €100.00: rows 2, 3 and on. */
function withdrawn(...dates: string[]) {
  const rows = dates.map((date) =>
    [date, "Beispielbank ATM", "€100.00", "CASH WITHDRAW", "", "N/A", ""].map((text) => cell(text)),
  );
  return bankWithdrawals({
    monthTabs: [{ title: "(9) September 2026", cells: [headerRow(), ...rows] }],
    program: PROGRAM,
  });
}

/** The Cash tab's lines: a date, an amount and Details each, CARD FEE unless it says otherwise. */
function cashTab(...lines: [date: string, amount: string, details?: string][]) {
  return readCashBook(
    lines.map(([date, amount, details = "CARD FEE"]) =>
      [date, "Beispielbank ATM", amount, "", details, "", ""].map((text) => cell(text)),
    ),
    PROGRAM,
  );
}

describe("feesOnCashTab", () => {
  it("gives a withdrawal the fee line of its date, and 0 to one with none", () => {
    const withdrawals = withdrawn("04.09.2026", "20.09.2026");
    const { feeOf, leftOver } = feesOnCashTab(cashTab(["20.09.2026", "€5.00"]), withdrawals);

    expect(withdrawals.map(feeOf)).toEqual([0, 500]);
    expect(leftOver).toEqual([]);
  });

  it("gives two withdrawals of one date a fee line each, in tab order", () => {
    const withdrawals = withdrawn("04.09.2026", "04.09.2026");
    const { feeOf, leftOver } = feesOnCashTab(cashTab(["04.09.2026", "€5.00"], ["04.09.2026", "€4.20"]), withdrawals);

    expect(withdrawals.map(feeOf)).toEqual([500, 420]);
    expect(leftOver).toEqual([]);
  });

  it("names a fee line left over: no withdrawal on its date, more lines than withdrawals, or no readable date", () => {
    const withdrawals = withdrawn("04.09.2026");
    const lines = cashTab(
      ["03.09.2026", "€4.00"],
      ["04.09.2026", "€5.00"],
      ["04.09.2026", "€4.20"],
      ["sometime", "€3.00"],
    );
    const { feeOf, leftOver } = feesOnCashTab(lines, withdrawals);

    expect(withdrawals.map(feeOf)).toEqual([500]);
    const vendor = "Beispielbank ATM";
    expect(leftOver).toEqual([
      { row: 1, date: { year: 2026, month: 9, day: 3 }, vendor, amountCents: 400 },
      { row: 3, date: { year: 2026, month: 9, day: 4 }, vendor, amountCents: 420 },
      { row: 4, date: null, vendor, amountCents: 300 },
    ]);
  });

  it("leaves over a line no smaller than a withdrawal of its date, and takes the next that is", () => {
    const withdrawals = withdrawn("04.09.2026", "17.09.2026");
    const lines = cashTab(["04.09.2026", "€100.00"], ["04.09.2026", "€5.00"], ["17.09.2026", "€99.99"]);
    const { feeOf, leftOver } = feesOnCashTab(lines, withdrawals);

    expect(withdrawals.map(feeOf)).toEqual([500, 9999]);
    expect(leftOver).toMatchObject([{ row: 1, amountCents: 10000 }]);
  });

  it("gives a withdrawal with no readable date no fee", () => {
    const withdrawals = withdrawn("??");
    const { feeOf, leftOver } = feesOnCashTab(cashTab(["sometime", "€5.00"]), withdrawals);

    expect([withdrawals.map(feeOf), leftOver.length]).toEqual([[0], 1]);
  });

  it("takes no other line for a fee", () => {
    const withdrawals = withdrawn("04.09.2026");
    const lines = cashTab(["04.09.2026", "€5.00", "CASH PAYMENT"], ["04.09.2026", "€5.00", "counted the box"]);

    expect(withdrawals.map(feesOnCashTab(lines, withdrawals).feeOf)).toEqual([0]);
    expect(feesOnCashTab(lines, withdrawals).leftOver).toEqual([]);
  });

  it("keeps bank identifiers out of a left-over line's vendor", () => {
    const lines = cashTab(["04.09.2026", "€5.00"]).map((l) => ({ ...l, vendor: "ATM DE00123412341234123412" }));

    expect(feesOnCashTab(lines, []).leftOver[0]!.vendor).toBe("ATM …");
  });
});
