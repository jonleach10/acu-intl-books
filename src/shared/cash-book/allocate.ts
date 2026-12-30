// The cash allocator, pure: which cash withdrawn each Cash tab payment used up, oldest cash first.
//
// Withdrawals come from the bank: month-tab rows whose Category is the program's cash withdrawal Category. Payments
// are the Cash tab's payment lines, with or without a receipt. The Cash tab's own withdrawal lines play no part.
//
// The Cash tabs of years that follow each other, however many, are one run of cash (`cashRuns`), so what is withdrawn in
// one can be spent in any later one. A year's opening line, CASH CARRIED OVER, is cash the year before still had. It is
// used before any withdrawal, and it counts only while that year's Cash tab isn't here: beside the withdrawals it came
// from, it would count that cash twice. For the same reason a run ends where a year is missing: what the years before it
// had left is in the next opening line.
//
// In each run, pass 1: payments in date order (ties by Cash tab row) each use up the oldest withdrawal dated on or
// before the payment that still has cash left. Pass 2: a payment still short then uses up the oldest withdrawal with
// cash left, of any date. Afterwards either some of its withdrawals have cash left or some of its payments are short,
// never both, so with one Cash tab leftCents − shortCents is cash-balance's unaccounted total with no waiting receipts,
// less the card fees taken off.

import { type CalendarDate, compareDates } from "../dates";
import type { Program } from "../program";
import { type CellInfo, findHeader } from "../sheet-cells";
import { parseMonthTab } from "../tabs";
import { cashTabYear } from "./layout";
import { type CashLine, dateOf, readCashAmount, readCashBook, type UnreadAmount } from "./read";

const MONTH_COLUMNS = ["Date", "Vendor", "Amount", "Category"] as const;

export interface AllocateInput {
  /** The month tabs, each with its title and every cell. */
  monthTabs: readonly { title: string; cells: readonly (readonly CellInfo[])[] }[];
  /** The Cash tabs, whole, the oldest year first: `Cash` alone, or one for each year, as `Cash 2026`. */
  cashTabs: readonly { title: string; cells: readonly (readonly CellInfo[])[] }[];
  program: Pick<Program, "cashWithdrawalCategory">;
  /**
   * The bank's card fee inside a withdrawal's amount, in cents, taken off before allocation.
   * The default, `noCardFee`, takes none, and a withdrawal that includes the fee shows it as cash left.
   */
  feeOf?: (withdrawal: BankWithdrawal) => number;
}

/** No fee is taken off any withdrawal. */
export const noCardFee: (withdrawal: BankWithdrawal) => number = () => 0;

/** A cash withdrawal on the bank: a month-tab row with the program's cash withdrawal Category. */
export interface BankWithdrawal {
  tab: string;
  /** The tab's month: where the withdrawal's bank line is. */
  year: number;
  month: number;
  /** The sheet's row number, 1-based. */
  row: number;
  /** Null when the Date can't be read. */
  date: CalendarDate | null;
  /** The bank's amount, whole cents. */
  amountCents: number;
}

/** A withdrawal with its row's vendor, as the bank gave it: not scrubbed, so an allocation leaves it out. */
export interface BankWithdrawalRow extends BankWithdrawal {
  vendor: string;
}

/** A withdrawal after allocation. */
export interface WithdrawalUse extends BankWithdrawal {
  /** The card fee in its amount: 0 with the default `noCardFee`. */
  feeCents: number;
  /** The cash it gave: its amount less the card fee. */
  cashCents: number;
  /** The payments that used its cash, by Cash tab and row, in the order they used it. */
  usedBy: { tab: string; row: number; cents: number }[];
  /** Cash no payment has used. */
  leftCents: number;
}

/** A Cash tab payment after allocation. */
export interface PaymentUse {
  /** The title of its Cash tab. */
  tab: string;
  line: CashLine;
  /** The withdrawals, or the cash carried over, whose cash it used, in the order it used them. */
  uses: { tab: string; row: number; cents: number }[];
  /** What no withdrawal's cash covered. */
  shortCents: number;
}

export interface CashAllocation {
  /** The opening lines that count, as if each were a withdrawal of its date: its `tab` is a Cash tab's. */
  carried: WithdrawalUse[];
  /** In the order they are used up: by date, ties by tab and row; any with no readable date last. */
  withdrawals: WithdrawalUse[];
  /** In Cash tab order, the oldest year's first. */
  payments: PaymentUse[];
  /** Cash left on all withdrawals, and of the cash carried over. */
  leftCents: number;
  /** What all short payments lack. */
  shortCents: number;
}

export function allocateCash(input: AllocateInput): CashAllocation {
  const feeOf = input.feeOf ?? noCardFee;
  const withdrawals: WithdrawalUse[] = bankWithdrawals(input).map((w) => {
    const feeCents = feeOf(w);
    const cashCents = Math.max(0, w.amountCents - feeCents);
    const { tab, year, month, row, date, amountCents } = w;
    return { tab, year, month, row, date, amountCents, feeCents, cashCents, usedBy: [], leftCents: cashCents };
  });
  withdrawals.sort(byDateThen((w) => w.date));
  const books = input.cashTabs.map(({ title, cells }) => ({ tab: title, lines: readCashBook(cells, input.program) }));
  const carried = carriedOver(books);
  const allCash = [...carried, ...withdrawals];
  const payments = books.flatMap(({ tab, lines }) =>
    lines
      .filter((l) => l.kind === "payment")
      .map((line): PaymentUse => ({ tab, line, uses: [], shortCents: line.cents })),
  );
  for (const run of cashRuns(books.map(({ tab }) => tab)))
    useUp(
      payments.filter((p) => run.includes(p.tab)).sort(byDateThen((p) => p.line.date)),
      allCash.filter((w) => isInRun(run, w.year)),
    );

  return {
    carried,
    withdrawals,
    payments,
    leftCents: allCash.reduce((s, w) => s + w.leftCents, 0),
    shortCents: payments.reduce((s, p) => s + p.shortCents, 0),
  };
}

/** One run's payments use up its cash, both in the order given. */
function useUp(payments: readonly PaymentUse[], cash: readonly WithdrawalUse[]): void {
  // Pass 1: the oldest cash withdrawn on or before the payment.
  for (const p of payments) {
    const day = p.line.date;
    if (day === null) continue;
    use(
      p,
      cash.filter((w) => w.date !== null && compareDates(w.date, day) <= 0),
    );
  }
  // Pass 2: whatever cash is left, oldest first, for the payments still short; one with no readable date goes last.
  for (const p of payments) use(p, cash);
}

/** The titles of one or more Cash tabs whose cash is counted as one: their years follow each other. */
export type CashRun = readonly string[];

/** The Cash tabs in runs, the oldest first. A tab whose title has no year is the only one there is. */
export function cashRuns(titles: readonly string[]): CashRun[] {
  const runs: string[][] = [];
  for (const title of [...titles].sort((a, b) => (cashTabYear(a) ?? 0) - (cashTabYear(b) ?? 0))) {
    const last = runs.at(-1);
    const isNext = last !== undefined && cashTabYear(title) === (cashTabYear(last.at(-1)!) ?? 0) + 1;
    if (isNext) last.push(title);
    else runs.push([title]);
  }
  return runs;
}

/** Whether cash withdrawn in this year is the run's. */
export function isInRun(run: CashRun, year: number): boolean {
  return run.some((title) => [null, year].includes(cashTabYear(title)));
}

/** Whether the opening line of this Cash tab counts: the year before isn't among the tabs. */
export function countsOpening(title: string, titles: readonly string[]): boolean {
  const year = cashTabYear(title);
  return year === null || !titles.some((t) => cashTabYear(t) === year - 1);
}

/** The day an opening line's cash is of: as typed, but its year's first when that can't be read or is another year's. */
export function openingDate(title: string, typed: CalendarDate | null): CalendarDate | null {
  const year = cashTabYear(title);
  return year === null || typed?.year === year ? typed : { year, month: 1, day: 1 };
}

/** The opening lines that count. */
function carriedOver(books: readonly { tab: string; lines: readonly CashLine[] }[]): WithdrawalUse[] {
  const titles = books.map(({ tab }) => tab);
  return books.flatMap(({ tab, lines }) => {
    if (!countsOpening(tab, titles)) return [];
    return lines.flatMap(({ kind, row, cents, date: typed }): WithdrawalUse[] => {
      const date = openingDate(tab, typed);
      if (kind !== "opening" || date === null) return [];
      const on = { tab, row, date, year: date.year, month: date.month };
      return [{ ...on, amountCents: cents, feeCents: 0, cashCents: cents, usedBy: [], leftCents: cents }];
    });
  });
}

/** The payment uses up the cash left on each withdrawal, in the order given, until it is covered. */
function use(p: PaymentUse, withdrawals: readonly WithdrawalUse[]): void {
  for (const w of withdrawals) {
    if (p.shortCents === 0) return;
    const cents = Math.min(w.leftCents, p.shortCents);
    if (cents === 0) continue;
    w.leftCents -= cents;
    w.usedBy.push({ tab: p.tab, row: p.line.row, cents });
    p.shortCents -= cents;
    p.uses.push({ tab: w.tab, row: w.row, cents });
  }
}

/** Dated ones first, by date; any with no readable date last. Array.sort is stable, so ties keep their order. */
function byDateThen<T>(dateOfItem: (item: T) => CalendarDate | null): (a: T, b: T) => number {
  return (a, b) => {
    const da = dateOfItem(a);
    const db = dateOfItem(b);
    if (da === null || db === null) return (da === null ? 1 : 0) - (db === null ? 1 : 0);
    return compareDates(da, db);
  };
}

/** Every month tab's cash withdrawals, in tab order. A tab whose header can't be found is left out, as cash-balance does. */
export function bankWithdrawals(input: Pick<AllocateInput, "monthTabs" | "program">): BankWithdrawalRow[] {
  return withdrawalRows(input).flatMap(({ tab, year, month, row, date, vendor, amount }) =>
    typeof amount === "number" ? [{ tab, year, month, row, date, amountCents: Math.abs(amount), vendor }] : [],
  );
}

/** A withdrawal that `bankWithdrawals` leaves out, since its amount is there and can't be read. */
export type UnreadWithdrawal = UnreadAmount & Pick<BankWithdrawal, "tab" | "year" | "month">;

export function unreadWithdrawals(input: Pick<AllocateInput, "monthTabs" | "program">): UnreadWithdrawal[] {
  return withdrawalRows(input).flatMap(({ amount, ...row }) => (amount === "unreadable" ? [row] : []));
}

/** The rows with the program's cash withdrawal Category, each with its amount as `readCashAmount` gives it. */
function withdrawalRows(
  input: Pick<AllocateInput, "monthTabs" | "program">,
): (UnreadWithdrawal & { amount: ReturnType<typeof readCashAmount> })[] {
  const category = input.program.cashWithdrawalCategory.trim().toLowerCase();
  return input.monthTabs.flatMap((tab) => {
    const parsed = parseMonthTab(tab.title);
    if (!parsed) return [];
    let header: ReturnType<typeof findHeader>;
    try {
      header = findHeader(
        tab.cells.map((r) => r.map((c) => c.text)),
        MONTH_COLUMNS,
      );
    } catch {
      return [];
    }
    const col = header.columns;
    return tab.cells.flatMap((r, i) => {
      if (i <= header.rowIndex || (r[col.Category!]?.text ?? "").trim().toLowerCase() !== category) return [];
      return [
        {
          tab: tab.title,
          ...parsed,
          row: i + 1,
          date: dateOf(r[col.Date!]),
          vendor: (r[col.Vendor!]?.text ?? "").trim(),
          shows: (r[col.Amount!]?.text ?? "").trim(),
          amount: readCashAmount(r[col.Amount!]),
        },
      ];
    });
  });
}
