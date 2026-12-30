// Properties of the cash allocator (#65): whatever the month tabs and the Cash tab hold, each withdrawal's cash is
// what payments used plus what's left, each payment is what it used plus what it's short, nothing is negative, the
// two sides agree, and cash is never left while a payment is short. Synthetic cells: invented vendors and amounts.

import { describe, expect, it } from "vitest";
import { type CellInfo } from "../src/shared/sheet-cells";
import { allocateCash, type AllocateInput, type CashAllocation } from "../src/shared/cash-book/allocate";
import { formatDate, toSheetsSerial } from "../src/shared/dates";
import { formatMoney } from "../src/shared/money";
import { monthTabTitle, parseMonthTab } from "../src/shared/tabs";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { forAll, type Gen } from "./helpers/property";

const RUNS = 500;
const CATEGORY = "CASH WITHDRAW";
const sum = (values: readonly number[]): number => values.reduce((s, v) => s + v, 0);

/** A Date cell in the month, as text or as a Sheets serial, or one that can't be read. */
function dateCell(g: Gen, year: number, month: number): CellInfo {
  const date = { year, month, day: g.int(1, 28) };
  return g.pick([
    () => cell(formatDate(date)),
    () => cell(formatDate(date)),
    () => cell("", toSheetsSerial(date)),
    () => cell(""),
    () => cell("soon"),
  ])();
}

/** An amount cell: usually a readable amount of either sign, sometimes text that isn't one. */
function amountCell(g: Gen): CellInfo {
  const cents = g.pick([() => g.int(1, 30_000), () => g.pick([500, 1000, 2000, 5000, 10_000]), () => 0])();
  return g.bool(0.9) ? cell(formatMoney(g.bool(0.7) ? -cents : cents)) : cell(g.pick(["", "n/a", "€"]));
}

interface Drawn {
  input: AllocateInput;
  fee: number | null;
}

function drawInput(g: Gen): Drawn {
  const year = g.int(2025, 2027);
  const first = g.int(1, 10);
  const months = Array.from({ length: g.int(1, 3) }, (_, i) => first + i);
  const monthTabs = months.map((month) => ({
    title: monthTabTitle(year, month),
    cells: [
      headerRow(),
      ...g.array(0, 5, (h) => [
        dateCell(h, year, month),
        cell(h.pick(["Beispielbank ATM", "Muster Laden"])),
        amountCell(h),
        cell(h.bool(0.7) ? h.pick([CATEGORY, "cash withdraw", ` ${CATEGORY} `]) : h.pick(["GROCERIES", ""])),
        cell(""),
        cell("N/A"),
        cell(""),
      ]),
    ],
  }));
  const cashCells = g.array(0, 10, (h) => {
    const month = h.pick(months);
    const kind = h.pick(["payment", "payment", "payment", "withdrawal", "other"] as const);
    return [
      dateCell(h, year, month),
      cell(h.pick(["Fiktiv Kiosk", "Muster Wochenmarkt"])),
      amountCell(h),
      cell(kind === "withdrawal" ? CATEGORY : ""),
      cell(kind === "payment" ? h.pick(["CASH PAYMENT", "cash payment: stamps"]) : ""),
      cell(""),
      cell(h.pick(["", "Paper receipt"])),
    ];
  });
  const fee = g.bool(0.3) ? g.int(0, 12_000) : null;
  return {
    input: {
      monthTabs,
      cashTabs: [{ title: "Cash", cells: cashCells }],
      program: { cashWithdrawalCategory: CATEGORY },
      ...(fee === null ? {} : { feeOf: () => fee }),
    },
    fee,
  };
}

describe("allocateCash", () => {
  it("splits each withdrawal's cash into what payments used and what's left, none negative", () => {
    forAll({ seed: 401, runs: RUNS }, drawInput, ({ input, fee }) => {
      for (const w of allocateCash(input).withdrawals) {
        expect(w.amountCents).toBeGreaterThanOrEqual(0);
        expect(w.feeCents).toBe(fee ?? 0);
        expect(w.cashCents).toBe(Math.max(0, w.amountCents - w.feeCents));
        expect(w.leftCents).toBeGreaterThanOrEqual(0);
        for (const u of w.usedBy) expect(u.cents).toBeGreaterThan(0);
        expect(sum(w.usedBy.map((u) => u.cents)) + w.leftCents).toBe(w.cashCents);
      }
    });
  });

  it("splits each payment into what it used and what it's short, none negative", () => {
    forAll({ seed: 402, runs: RUNS }, drawInput, ({ input }) => {
      for (const p of allocateCash(input).payments) {
        expect(p.line.kind).toBe("payment");
        expect(p.shortCents).toBeGreaterThanOrEqual(0);
        for (const u of p.uses) expect(u.cents).toBeGreaterThan(0);
        expect(sum(p.uses.map((u) => u.cents)) + p.shortCents).toBe(p.line.cents);
      }
    });
  });

  it("records each use on both sides alike", () => {
    forAll({ seed: 403, runs: RUNS }, drawInput, ({ input }) => {
      const result = allocateCash(input);
      const fromWithdrawals = result.withdrawals.flatMap((w) =>
        w.usedBy.map((u) => `${w.tab}:${w.row}>${u.tab}:${u.row}=${u.cents}`),
      );
      const fromPayments = result.payments.flatMap((p) =>
        p.uses.map((u) => `${u.tab}:${u.row}>${p.tab}:${p.line.row}=${u.cents}`),
      );
      expect(fromPayments.sort()).toEqual(fromWithdrawals.sort());
    });
  });

  // The tabs of years that follow each other are one run of cash (#633).
  it("gives the same when its lines are on the Cash tabs of up to four years, whatever a later one's opening line says", () => {
    const opening = ["01.01.2027", "", "€120.00", CATEGORY, "CASH CARRIED OVER", "", ""].map((t) => cell(t));
    const drawSplit = (g: Gen) => ({ ...drawInput(g), cuts: g.array(0, 3, (h) => h.int(0, 10)) });
    let onLater = 0;
    forAll({ seed: 406, runs: RUNS }, drawSplit, ({ input, cuts }) => {
      const [{ cells }] = input.cashTabs as [AllocateInput["cashTabs"][number]];
      const { year } = parseMonthTab(input.monthTabs[0]!.title)!;
      const starts = [0, ...cuts.map((at) => Math.min(at, cells.length)).sort((a, b) => a - b)];
      const cashTabs = starts.map((start, i) => ({
        title: `Cash ${year + i}`,
        cells: [...(i === 0 ? [] : [opening]), ...cells.slice(start, starts[i + 1])],
      }));
      const rowInOne = ({ tab, row }: { tab: string; row: number }) => {
        const i = cashTabs.findIndex((t) => t.title === tab);
        return starts[i]! + row - (i === 0 ? 0 : 1);
      };
      const read = ({ withdrawals, payments, leftCents, shortCents }: CashAllocation) => ({
        withdrawals: withdrawals.map((w) => ({ ...w, usedBy: w.usedBy.map((u) => [rowInOne(u), u.cents]) })),
        payments: payments.map((p) => [rowInOne({ tab: p.tab, row: p.line.row }), p.uses, p.shortCents]),
        ...{ leftCents, shortCents },
      });
      const split = allocateCash({ ...input, cashTabs });
      const asOne = { ...input, cashTabs: [{ title: `Cash ${year}`, cells }] };
      expect(read(split)).toEqual(read(allocateCash(asOne)));
      expect(split.carried).toEqual([]);
      onLater += split.payments.filter((p) => p.tab !== `Cash ${year}` && p.uses.length > 0).length;
    });
    expect(onLater).toBeGreaterThan(100);
  });

  it("totals what's left and what's short, and never leaves cash while a payment is short", () => {
    forAll({ seed: 404, runs: RUNS }, drawInput, ({ input }) => {
      const result = allocateCash(input);
      expect(result.leftCents).toBe(sum(result.withdrawals.map((w) => w.leftCents)));
      expect(result.shortCents).toBe(sum(result.payments.map((p) => p.shortCents)));
      expect(result.leftCents === 0 || result.shortCents === 0).toBe(true);
      expect(sum(result.withdrawals.map((w) => w.cashCents)) - result.leftCents).toBe(
        sum(result.payments.map((p) => p.line.cents)) - result.shortCents,
      );
    });
  });

  it("takes every readable bank line with the cash withdrawal Category, and no Cash tab line, as a withdrawal", () => {
    forAll({ seed: 405, runs: RUNS }, drawInput, ({ input }) => {
      const expected = input.monthTabs.flatMap((t) =>
        t.cells
          .slice(1)
          .flatMap((r, i) =>
            r[3]!.text.trim().toLowerCase() === CATEGORY.toLowerCase() && /\d/.test(r[2]!.text)
              ? [`${t.title}:${i + 2}`]
              : [],
          ),
      );
      const found = allocateCash(input).withdrawals.map((w) => `${w.tab}:${w.row}`);
      expect(found.sort()).toEqual(expected.sort());
    });
  });
});
