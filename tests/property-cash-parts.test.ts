// A property of a month's cash (#65): whatever the tabs hold, what the opened row shows adds up, with one year's sheet
// open and with those of up to four, one of them missing or none. Each withdrawal is what used it and what is left, the withdrawals add up to the line under them, that
// line to the row's own amount, and all the months to what was withdrawn and paid. Read back from the texts a screen
// shows. Made-up vendors and amounts.

import { describe, expect, it } from "vitest";
import type { CashMonth, CashSums, ItemCash } from "../src/app/api";
import { planItems } from "../src/app/server/items";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { type CalendarDate, compareDates, formatDate, parseDate } from "../src/shared/dates";
import { formatMoney, parseMoney } from "../src/shared/money";
import type { CellInfo } from "../src/shared/sheet-cells";
import { monthTabTitle } from "../src/shared/tabs";
import { TEST_PROGRAM } from "./helpers/program";
import { forAll, type Gen } from "./helpers/property";

const RUNS = 400;
const ONE_YEAR = [
  { year: 2026, month: 9 },
  { year: 2026, month: 10 },
  { year: 2026, month: 11 },
];
const TWO_YEARS = [
  { year: 2026, month: 11 },
  { year: 2026, month: 12 },
  { year: 2027, month: 1 },
];
type Months = typeof ONE_YEAR;

/** A January, a December or both of each year, so that cash of one is near the next and far from the one after. */
const monthsOf = (g: Gen, years: readonly number[]): Months =>
  years.flatMap((year) => g.pick([[1], [12], [1, 12]]).map((month) => ({ year, month })));
const oneToFourYears = (g: Gen): Months => {
  const first = g.int(2024, 2027);
  return monthsOf(
    g,
    [2024, 2025, 2026, 2027].filter((year) => year >= first),
  );
};
/** Of four years, one of the two in the middle isn't open. */
const oneYearMissing = (g: Gen): Months => {
  const missing = g.pick([2025, 2026]);
  return monthsOf(
    g,
    [2024, 2025, 2026, 2027].filter((year) => year !== missing),
  );
};
/** The years in groups that follow each other: cash is counted within one. */
function runsOf(months: Months): number[][] {
  const runs: number[][] = [];
  for (const year of [...new Set(months.map((m) => m.year))]) {
    if (runs.at(-1)?.at(-1) === year - 1) runs.at(-1)!.push(year);
    else runs.push([year]);
  }
  return runs;
}

interface Entry {
  on: CalendarDate;
  cents: number;
}
interface World {
  months: Months;
  withdrawn: Entry[];
  fees: Entry[];
  /** `sheet`: the year of the sheet it is typed in, which may be the old one after New Year. */
  paid: (Entry & { sheet: number; hasReceipt: boolean })[];
}

const drawIn =
  (drawMonths: (g: Gen) => Months) =>
  (g: Gen): World => {
    const months = drawMonths(g);
    const day = (h: Gen): CalendarDate => ({ ...h.pick(months), day: h.int(1, 28) });
    const withdrawn = g.array(0, 6, (h) => ({
      on: day(h),
      cents: h.pick([2000, 5000, 10_000, h.int(1_000, 30_000)]),
    }));
    return {
      months,
      withdrawn,
      // Some have the bank's card fee in them.
      fees: withdrawn.filter(() => g.bool(0.3)).map(({ on }) => ({ on, cents: g.int(1, 900) })),
      paid: g.array(0, 9, (h) => {
        const on = day(h);
        const isInOldSheet = h.bool(0.15) && months.some((m) => m.year === on.year - 1);
        const sheet = isInOldSheet ? on.year - 1 : on.year;
        return { on, sheet, cents: h.int(1, 9_000), hasReceipt: h.bool(0.7) };
      }),
    };
  };

const cashLine = ({ on, cents }: Entry, details: string, receipt: string): CellInfo[] =>
  [formatDate(on), "Example Market", formatMoney(cents), "", details, "", receipt].map((t) => cell(t));

/** `open`: the cash of each month's item. `all`: the months as the Cash page lists them. */
function cashOf({ months, withdrawn, fees, paid }: World): { open: ItemCash[]; all: CashMonth[] } {
  const monthTabs = months.map(({ year, month }) => ({
    title: monthTabTitle(year, month),
    cells: [
      headerRow(),
      ...withdrawn
        .filter(({ on }) => on.year === year && on.month === month)
        .map(({ on, cents }) =>
          [formatDate(on), "Example ATM", formatMoney(cents), "CASH WITHDRAW", "", "N/A", ""].map((t) => cell(t)),
        ),
    ],
  }));
  const cashTabs = [...new Set(months.map((m) => m.year))].map((year) => ({
    title: `Cash ${year}`,
    cells: [
      ...fees.filter((f) => f.on.year === year).map((f) => cashLine(f, "CARD FEE", "")),
      ...paid.filter((p) => p.sheet === year).map((p) => cashLine(p, "CASH PAYMENT", p.hasReceipt ? "Paper" : "")),
    ],
  }));
  const { open, cash } = planItems({
    ...{ monthTabs, cashTabs, lines: [] },
    ...{ program: TEST_PROGRAM, today: parseDate("20.02.2027") },
  });
  return { open: open.flatMap((item) => item.cash ?? []), all: cash };
}

const sum = (amounts: readonly string[]): number => amounts.reduce((s, a) => s + parseMoney(a), 0);
const total = (of: readonly Entry[]): number => of.reduce((s, x) => s + x.cents, 0);
const column = (of: readonly CashSums[], name: keyof CashSums): number => sum(of.map((w) => w[name]));

describe("a month's opened cash", () => {
  it.each([
    ["one year's sheet", 650, () => ONE_YEAR],
    ["two years' sheets", 651, () => TWO_YEARS],
    ["the sheets of one to four years", 652, oneToFourYears],
    ["the sheets of three years with one missing between them", 653, oneYearMissing],
  ])(
    "adds up in every part, to the row's own amount and to all that was withdrawn and paid, with %s",
    (_what, seed, drawMonths) => {
      const seen = { months: 0, balanced: 0, fees: 0, parts: 0, short: 0 };
      forAll({ seed, runs: RUNS }, drawIn(drawMonths), (world) => {
        const { open: months, all } = cashOf(world);
        for (const { withdrawals, together, left, short, withoutReceipt, amount } of months) {
          for (const w of withdrawals) {
            expect(sum([w.used, w.left])).toBe(parseMoney(w.withdrawn));
            expect(sum(w.usedBy.map((u) => u.used))).toBe(parseMoney(w.used));
            for (const u of w.usedBy) if (u.partOf !== null) expect(sum([u.used])).toBeLessThan(parseMoney(u.partOf));
            seen.fees += w.usedBy.filter((u) => u.is === "fee").length;
            seen.parts += w.usedBy.filter((u) => u.partOf !== null).length;
          }
          for (const name of ["withdrawn", "used", "left"] as const)
            expect(column(withdrawals, name)).toBe(parseMoney(together[name]));
          expect(sum(left.map((l) => l.open))).toBe(parseMoney(together.left));
          // The row is about the first of these that is open.
          const [cashLeft, lacks] = [parseMoney(together.left), sum(short.map((p) => p.open))];
          expect(parseMoney(amount)).toBe(cashLeft || lacks || sum(withoutReceipt.map((p) => p.open)));
          seen.months++;
          seen.short += short.length;
        }
        // A month with nothing open has no cash left and no payment that lacks any, so this holds for all of them.
        for (const years of runsOf(world.months)) {
          const isOf = ({ on }: Entry) => years.includes(on.year);
          const own = months.filter((m) => years.includes(Number(m.of.slice(0, 4))));
          const [withdrawn, fees] = [world.withdrawn.filter(isOf), world.fees.filter(isOf)];
          const cashLeft = sum(own.map((m) => m.together.left));
          const lacks = sum(own.flatMap((m) => m.short.map((p) => p.open)));
          expect(cashLeft - lacks).toBe(
            total(withdrawn) - feesTaken({ withdrawn, fees }) - total(world.paid.filter(isOf)),
          );
          // Cash is never left while a payment lacks some, on any side of a New Year (#633).
          expect(Math.min(cashLeft, lacks)).toBe(0);
        }

        // The page has each month with cash once, newest first, and one that isn't balanced has the item with its parts.
        const withCash = [...world.withdrawn, ...world.paid].map(
          ({ on }) => `${on.year}-${`${on.month}`.padStart(2, "0")}`,
        );
        expect(all.map((m) => m.key)).toEqual([...new Set(withCash)].sort().reverse());
        expect(all.flatMap((m) => (m.balanced === null ? [m.key] : [])).sort()).toEqual(months.map((m) => m.of).sort());
        const balanced = all.flatMap((m) => m.balanced ?? []);
        for (const { withdrawals, together, left, short, withoutReceipt } of balanced) {
          expect([parseMoney(together.left), left, short, withoutReceipt]).toEqual([0, [], [], []]);
          for (const w of withdrawals) expect(sum(w.usedBy.map((u) => u.used))).toBe(parseMoney(w.withdrawn));
        }
        expect(sum([...months, ...balanced].map((m) => m.together.withdrawn))).toBe(total(world.withdrawn));
        seen.balanced += balanced.length;
      });
      expect(Math.min(seen.months, seen.balanced)).toBeGreaterThan(50);
      expect(seen.months).toBeGreaterThan(400);
      expect(Math.min(seen.fees, seen.parts, seen.short)).toBeGreaterThan(100);
    },
  );
});

/** A fee is one only when every withdrawal of its day is larger. No day has more fees than withdrawals. */
function feesTaken({ withdrawn, fees }: Pick<World, "withdrawn" | "fees">): number {
  return total(fees.filter((f) => withdrawn.every((w) => compareDates(f.on, w.on) !== 0 || f.cents < w.cents)));
}
