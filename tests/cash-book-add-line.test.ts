// Where a new Cash line goes and what its cells hold (cash-book/add-line.ts), and cents as a sheet's number. Synthetic data.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { balanceFormula, CANT_ADD, lastFilledRow, type LineToAdd, placeLines } from "../src/shared/cash-book/add-line";
import { parseDate } from "../src/shared/dates";
import { moneyOf, parseMoneyFormat } from "../src/shared/program-format";
import { toSheetNumber } from "../src/shared/sheet-number";
import { forAll } from "./helpers/property";

const EURO = moneyOf({ moneyFormat: parseMoneyFormat("€1,234.56")! });
const PAYMENT: LineToAdd = {
  kind: "payment",
  date: parseDate("12.10.2026"),
  vendor: "Example Kiosk",
  amountCents: 840,
  category: "",
  details: "CASH PAYMENT",
  receipt: "",
};
const BANK = [cell("01.10.2026"), cell("Example Bank"), cell("€100.00", 100), cell(""), cell(""), cell("€100.00")];

describe("cents as a sheet's number", () => {
  it("are the number that amount is when it is typed", () => {
    expect([840, 1, 0, 123456, 1999].map(toSheetNumber)).toEqual([8.4, 0.01, 0, 1234.56, 19.99]);
    forAll(
      { seed: 6502, runs: 2000 },
      (g) => g.int(0, 99_999_999),
      (cents) => {
        const text = String(cents).padStart(3, "0");
        expect(toSheetNumber(cents)).toBe(Number(`${text.slice(0, -2)}.${text.slice(-2)}`));
      },
    );
  });

  it("aren't made of anything but whole cents", () => {
    for (const cents of [8.4, NaN, Infinity]) expect(() => toSheetNumber(cents)).toThrow("whole cents");
  });
});

describe("the balance", () => {
  it("takes a payment and a card fee from the line above, adds a withdrawal, and starts with the first line's amount", () => {
    expect([balanceFormula("payment", 6), balanceFormula("fee", 6), balanceFormula("withdrawal", 6)]).toEqual([
      "=F6-C7",
      "=F6-C7",
      "=F6+C7",
    ]);
    expect(balanceFormula("withdrawal", 0)).toBe("=C1");
  });
});

describe("where a line goes", () => {
  it("is after the last row with anything in it, whatever that is", () => {
    expect(lastFilledRow([])).toBe(-1);
    expect(lastFilledRow([BANK, [], [cell(""), cell("")]])).toBe(0);
    expect(lastFilledRow([BANK, [], [cell(""), cell(""), cell(""), cell("Note")]])).toBe(2);
    // A formula or a number that shows nothing is somebody's too.
    expect(lastFilledRow([BANK, [cell("", { formula: true })]])).toBe(1);
    expect(lastFilledRow([BANK, BANK], (row) => row === 1)).toBe(0);
  });

  it("has a request for each cell it fills, the amount with the program's format, and the line above to compare", () => {
    const placed = placeLines(
      { sheetId: 7, rowCount: 3, cells: [BANK, []] },
      [PAYMENT, { ...PAYMENT, category: "Groceries" }],
      EURO,
    );
    if (!placed.ok) throw new Error(placed.why);
    const { rows, requests, fills, above, after } = placed.placed;
    expect(rows).toEqual([1, 2]);
    expect(fills.map(({ row, col }) => [row, col])).toEqual([
      ...[0, 1, 2, 4, 5].map((col) => [1, col]),
      ...[0, 1, 2, 3, 4, 5].map((col) => [2, col]),
    ]);
    expect(requests[2]).toEqual({
      updateCells: {
        start: { sheetId: 7, rowIndex: 1, columnIndex: 2 },
        rows: [
          {
            values: [
              {
                userEnteredValue: { numberValue: 8.4 },
                userEnteredFormat: { numberFormat: { type: "CURRENCY", pattern: '"€"#,##0.00' } },
              },
            ],
          },
        ],
        fields: "userEnteredValue,userEnteredFormat.numberFormat",
      },
    });
    expect(above.map((c) => [c.row, c.col, c.seen])).toEqual([
      [0, 0, "01.10.2026"],
      [0, 1, "Example Bank"],
      [0, 2, "€100.00"],
      [0, 5, "€100.00"],
    ]);
    expect(after.slice(1).map((r) => r[5]!.text)).toEqual(["=F1-C2", "=F2-C3"]);
  });

  it("is nowhere once the tab has too few rows left, which Google would refuse on every try", () => {
    const into = (rowCount: number) =>
      placeLines({ sheetId: 7, rowCount, cells: [BANK, []] }, [PAYMENT, { ...PAYMENT, amountCents: 1250 }], EURO);
    expect(into(3).ok).toBe(true);
    expect(into(2)).toEqual({ ok: false, why: CANT_ADD.noRoom });
  });

  it("is nowhere under a line with no balance, nor for a payment on an empty tab", () => {
    const at = (cells: Parameters<typeof placeLines>[0]["cells"], line = PAYMENT) => {
      const placed = placeLines({ sheetId: 7, rowCount: 1000, cells }, [line], EURO);
      return placed.ok ? "placed" : placed.why;
    };
    expect(at([BANK.slice(0, 5)])).toBe(CANT_ADD.noBalance);
    expect(at([[...BANK.slice(0, 5), cell("#VALUE!")]])).toBe(CANT_ADD.noBalance);
    // Cash carried over, before its amount is known: its formula shows nothing.
    expect(at([[...BANK.slice(0, 5), cell("", { formula: true })]])).toBe("placed");
    expect(at([])).toBe(CANT_ADD.paymentFirst);
    expect(at([], { ...PAYMENT, kind: "withdrawal" })).toBe("placed");
  });
});
