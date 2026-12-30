// Properties of the withdrawal planner and the fee reading (#418): whatever the month tab and the Cash tab hold,
// planning again with the added lines on the tab adds nothing and names the same withdrawals, and a Cash tab with no
// fee line gives the month status it gave before fees were read. Synthetic cells: invented vendors and amounts.

import { describe, expect, it } from "vitest";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { allocateCash, bankWithdrawals } from "../src/shared/cash-book/allocate";
import { feesOnCashTab } from "../src/shared/cash-book/fees";
import { planWithdrawalLines, type WithdrawalLinesPlan } from "../src/shared/cash-book/plan-withdrawals";
import { readCashBook } from "../src/shared/cash-book/read";
import { formatDate, fromDayNumber, parseDate, toDayNumber } from "../src/shared/dates";
import { formatMoney } from "../src/shared/money";
import type { CellInfo } from "../src/shared/sheet-cells";
import { forAll, type Gen } from "./helpers/property";

const RUNS = 500;
const PROGRAM = { cashWithdrawalCategory: "CASH WITHDRAW" };
/** 500 is what €105.00 has over €100.00, so a withdrawal less its fee can look like another one. */
const FEES = [0, 420, 500, 640];
/** On the Cash tab, a mistyped line can be as large as a withdrawal of its date. */
const TYPED_FEES = [...FEES, 6000, 10000];

/** Few dates and amounts, so twins, shared dates and near misses are common. */
const date = (g: Gen): string => g.pick(["03.09.2026", "04.09.2026", "05.09.2026", "05.09.2026", "soon"]);
const withdrawn = (g: Gen): string => g.pick(["€50.00", "€100.00", "€105.00"]);

interface Drawn {
  monthTabs: { title: string; cells: CellInfo[][] }[];
  cashCells: CellInfo[][];
  /** By the withdrawal's place on the month tab. */
  fees: (number | null)[];
}

function draw(withFeeLines: boolean): (g: Gen) => Drawn {
  return (g) => {
    const bank = g.array(0, 6, (h) => [
      cell(date(h)),
      cell("Beispielbank ATM"),
      cell(withdrawn(h)),
      ...["CASH WITHDRAW", "", "N/A", ""].map((t) => cell(t)),
    ]);
    const cashCells = g.array(0, 8, (h) => {
      const kind = h.pick(["withdrawal", "payment", "other", ...(withFeeLines ? ["fee", "fee"] : [])]);
      const amount = kind === "fee" ? formatMoney(h.pick(TYPED_FEES)) : withdrawn(h);
      const details = { fee: h.pick(["CARD FEE", "card fee"]), payment: "CASH PAYMENT", withdrawal: "", other: "" };
      return [
        cell(date(h)),
        cell("Beispielbank ATM"),
        cell(amount),
        cell(kind === "withdrawal" ? "CASH WITHDRAW" : ""),
        cell(details[kind as keyof typeof details]),
        cell(""),
        cell(h.pick(["", "Paper receipt"])),
      ];
    });
    return {
      monthTabs: [{ title: "(9) September 2026", cells: [headerRow(), ...bank] }],
      cashCells,
      fees: bank.map(() => g.pick([null, ...FEES])),
    };
  };
}

function planOn(d: Drawn, cashCells: CellInfo[][]): WithdrawalLinesPlan {
  return planWithdrawalLines({
    withdrawals: bankWithdrawals({ monthTabs: d.monthTabs, program: PROGRAM }),
    lines: readCashBook(cashCells, PROGRAM),
    feeOf: (w) => d.fees[w.row - 2]!,
    program: PROGRAM,
  });
}

/** The plan's lines as a writer would put them on the tab. */
function asCells(plan: WithdrawalLinesPlan): CellInfo[][] {
  return plan.add.map((l) =>
    [formatDate(l.date), l.vendor, formatMoney(l.amountCents), l.category, l.details, "", ""].map((t) => cell(t)),
  );
}

describe("planWithdrawalLines", () => {
  it("adds nothing once its lines are on the tab, wherever they go, and names the same withdrawals", () => {
    forAll({ seed: 418, runs: RUNS }, draw(true), (d) => {
      const first = planOn(d, d.cashCells);
      for (const cells of [
        [...d.cashCells, ...asCells(first)],
        [...asCells(first), ...d.cashCells],
      ]) {
        const again = planOn(d, cells);
        expect([again.add, again.undated]).toEqual([[], first.undated]);
        // Of twins, the other one can be the one that waits.
        const waiting = (plan: WithdrawalLinesPlan) =>
          plan.doubtful.map(({ withdrawal: { date, amountCents } }) => [date, amountCents]);
        expect(waiting(again)).toEqual(waiting(first));
        // Which of the typed fee lines one of them may be can come out another way, with more lines to go by.
        expect(again.feeUnknown.length + again.doubtfulFees.length).toBe(
          first.feeUnknown.length + first.doubtfulFees.length,
        );
      }
    });
  });

  it("never puts cash or a card fee on the tab twice, however a person typed any of them", () => {
    const seen = { added: 0, waiting: 0, feesAdded: 0, feesWaiting: 0, feesUnknown: 0 };
    // Few days and amounts, so that most lines could be several withdrawals'.
    const drawWorld = (g: Gen) => {
      const off = (h: Gen) => h.pick([0, h.int(-7, 7)]);
      const bank = g.array(1, 7, (h) => {
        const cents = h.pick([5550, 5994, 6660, 11100, 22200]);
        // On the larger ones, well over €10.00.
        const fee = h.pick([0, 333, 444, ...(cents > 10000 ? [1665, 1998] : [])]);
        return {
          day: toDayNumber(parseDate("20.12.2026")) + h.int(0, 20),
          cents,
          fee,
          // Only the rows a run has just imported have theirs.
          isFeeKnown: fee === 0 || h.bool(0.7),
          typed: h.bool(0.6)
            ? {
                off: off(h),
                less: h.pick([0, 0, fee, 999, h.int(0, Math.max(1000, Math.floor(cents / 5)))]),
                hasCategory: h.bool(0.7),
              }
            : null,
          typedFee: fee > 0 && h.bool(0.4) ? { off: off(h) } : null,
          isDateLost: h.bool(0.1),
        };
      });
      const lines = bank.flatMap(({ day, cents, fee, typed, typedFee, isDateLost }) => [
        ...(typed === null
          ? []
          : [
              {
                ...{ day: day + typed.off, cents: cents - typed.less, isDateLost, at: g.next(), details: "" },
                category: typed.hasCategory ? "CASH WITHDRAW" : "",
              },
            ]),
        ...(typedFee === null
          ? []
          : [{ day: day + typedFee.off, cents: fee, isDateLost, at: g.next(), details: "CARD FEE", category: "" }]),
      ]);
      return { bank, lines: lines.sort((a, b) => a.at - b.at) };
    };
    forAll({ seed: 6504, runs: 6000 }, drawWorld, ({ bank, lines }) => {
      const typed = lines.map((l) => {
        const date = l.isDateLost ? "soon" : formatDate(fromDayNumber(l.day));
        return [date, "Example Bank", formatMoney(l.cents), l.category, l.details, "", ""].map((t) => cell(t));
      });
      const planNow = (cells: CellInfo[][]) =>
        planWithdrawalLines({
          withdrawals: bank.map(({ day, cents }, i) => {
            const date = fromDayNumber(day);
            const { year, month } = date;
            return { tab: "a month", year, month, row: i, date, amountCents: cents, vendor: "Example Bank" };
          }),
          lines: readCashBook(cells, PROGRAM),
          feeOf: (w) => (bank[w.row]!.isFeeKnown ? bank[w.row]!.fee : null),
          program: PROGRAM,
        });
      const plan = planNow(typed);
      const after = [...typed, ...asCells(plan)];
      const all = readCashBook(after, PROGRAM);
      const cash = all.filter((l) => l.kind !== "fee");
      const sum = (cents: readonly number[]) => cents.reduce((n, c) => n + c, 0);
      expect(cash.length).toBeLessThanOrEqual(bank.length);
      expect(sum(cash.map((l) => l.cents))).toBeLessThanOrEqual(sum(bank.map((b) => b.cents)));
      // And none is left out without a word: each has a line, waits for a look at one, or is named for its card fee.
      const isOff = ({ isOnTab }: { isOnTab: boolean }): boolean => !isOnTab;
      const named = [...plan.feeUnknown, ...plan.doubtfulFees].filter(isOff).length;
      expect(cash).toHaveLength(bank.length - named);
      expect(all.length - cash.length).toBeLessThanOrEqual(bank.filter((b) => b.fee > 0).length);
      expect(planNow(after).add).toEqual([]);
      const feesAdded = plan.add.filter((l) => l.kind === "fee").length;
      seen.added += plan.add.length - feesAdded;
      seen.waiting += plan.doubtful.length;
      seen.feesAdded += feesAdded;
      seen.feesWaiting += plan.doubtfulFees.length;
      seen.feesUnknown += plan.feeUnknown.length;
    });
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(300);
  });

  it("leaves no card fee out without a word, with several withdrawals on one day, equal fees and a fee line missing", () => {
    const seen = { added: 0, held: 0, olderLacksFee: 0, sameFee: 0 };
    // What an import meets: the older ones' fees aren't known to it, and only the new ones are asked for.
    const drawWorld = (g: Gen) => {
      const row = (isNew: boolean) => (h: Gen) => ({
        ...{ isNew, day: toDayNumber(parseDate("20.10.2026")) + h.pick([0, 0, 0, 1]) },
        cents: h.pick([5550, 6660, 7770, 8880]),
        fee: h.pick([444, 444, 555]),
        // On the tab: both its lines, the fee's below another's, or no fee line.
        typed: h.pick(["both", "both", "apart", "no fee"] as const),
      });
      const older = g.array(1, 3, row(false));
      const paid = g.bool(0.5);
      return { bank: [...older, ...g.array(1, 2, row(true))], paid };
    };
    forAll({ seed: 6505, runs: 6000 }, drawWorld, ({ bank, paid }) => {
      const older = bank.filter((b) => !b.isNew);
      const line = (day: number, cents: number, category: string, details: string): CellInfo[] =>
        [formatDate(fromDayNumber(day)), "Example Bank", formatMoney(cents), category, details, "", ""].map((t) =>
          cell(t),
        );
      const feeLine = ({ day, fee }: { day: number; fee: number }) => line(day, fee, "", "CARD FEE");
      const typed = [
        ...older.flatMap((b) => [
          line(b.day, b.cents, "CASH WITHDRAW", ""),
          ...(b.typed === "both" ? [feeLine(b)] : []),
        ]),
        ...(paid ? [line(older[0]!.day, 888, "", "CASH PAYMENT")] : []),
        ...older.filter((b) => b.typed === "apart").map(feeLine),
      ];
      const planNow = (cells: CellInfo[][], isImport: boolean) =>
        planWithdrawalLines({
          withdrawals: bank.map(({ day, cents }, i) => {
            const date = fromDayNumber(day);
            const { year, month } = date;
            return { tab: "a month", year, month, row: i, date, amountCents: cents, vendor: "Example Bank" };
          }),
          lines: readCashBook(cells, PROGRAM),
          feeOf: (w) => (isImport && !bank[w.row]!.isNew ? null : bank[w.row]!.fee),
          isAsked: (w) => !isImport || bank[w.row]!.isNew,
          program: PROGRAM,
        });
      const plan = planNow(typed, true);
      const after = [...typed, ...asCells(plan)];
      const held = [...plan.doubtful, ...plan.doubtfulFees, ...plan.feeUnknown].map((d) => d.withdrawal.row);
      // Each new one is named, or has gone in with its own fee: nobody else's line stood in for it.
      for (const [i, b] of bank.entries()) {
        if (!b.isNew) continue;
        const its = plan.add.filter((l) => l.withdrawal.row === i).map((l) => [l.kind, l.amountCents]);
        const both = [
          ["withdrawal", b.cents],
          ["fee", b.fee],
        ];
        expect(its).toEqual(held.includes(i) ? [] : both);
      }
      // Of the older ones no line is added, and what theirs lack the Cash page still names.
      const lacking = older.filter((b) => b.typed === "no fee").length;
      const later = planNow(after, false);
      const all = readCashBook(after, PROGRAM);
      const feeLines = all.filter((l) => l.kind === "fee").length;
      expect(feeLines).toBe(older.length - lacking + plan.add.length / 2);
      const isFee = later.add.filter((l) => l.kind === "fee").length;
      const waits = [...later.doubtful, ...later.doubtfulFees, ...later.feeUnknown].length;
      expect(feeLines + isFee + waits).toBeGreaterThanOrEqual(bank.length);
      expect(planNow(after, true).add).toEqual([]);
      seen.added += plan.add.length;
      seen.held += held.length;
      seen.olderLacksFee += lacking;
      seen.sameFee += bank.some((a) => bank.some((b) => a !== b && a.day === b.day && a.fee === b.fee)) ? 1 : 0;
    });
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(300);
  });

  it("puts each fee line right after its withdrawal's, and the lines oldest first", () => {
    forAll({ seed: 419, runs: RUNS }, draw(true), (d) => {
      const { add } = planOn(d, d.cashCells);
      add.forEach((line, i) => {
        if (line.kind !== "fee" || line.withdrawalRow !== null) return;
        expect(add[i - 1]).toMatchObject({ kind: "withdrawal", date: line.date, vendor: line.vendor });
      });
      const days = add.map((l) => l.date.day);
      expect(days).toEqual([...days].sort((a, b) => a - b));
    });
  });

  it("leaves a tab with no fee line of its own holding exactly the fees known, for the cash check to read", () => {
    forAll({ seed: 420, runs: RUNS }, draw(false), (d) => {
      const withdrawals = bankWithdrawals({ monthTabs: d.monthTabs, program: PROGRAM });
      const plan = planOn(d, d.cashCells);
      const cells = [...d.cashCells, ...asCells(plan)];
      const { feeOf, leftOver } = feesOnCashTab(readCashBook(cells, PROGRAM), withdrawals);
      const waits = new Set(plan.doubtful.map((w) => w.withdrawal.row));
      const known = withdrawals.filter((w) => w.date !== null && !waits.has(w.row)).map((w) => d.fees[w.row - 2] ?? 0);

      expect(leftOver).toEqual([]);
      expect(withdrawals.reduce((s, w) => s + feeOf(w), 0)).toBe(known.reduce((s, f) => s + f, 0));
    });
  });
});

describe("feesOnCashTab", () => {
  it("changes no allocation on a Cash tab with no fee line", () => {
    forAll({ seed: 421, runs: RUNS }, draw(false), (d) => {
      const cashTabs = [{ title: "Cash", cells: d.cashCells }];
      const input = { monthTabs: d.monthTabs, cashTabs, program: PROGRAM };
      const { feeOf, leftOver } = feesOnCashTab(readCashBook(d.cashCells, PROGRAM), bankWithdrawals(input));

      expect(leftOver).toEqual([]);
      expect(allocateCash({ ...input, feeOf })).toEqual(allocateCash(input));
    });
  });
});
