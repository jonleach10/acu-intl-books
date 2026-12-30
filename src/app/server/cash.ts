// A month's cash in words: each withdrawal with what used it, the payments with too little cash or no receipt, and the cash
// receipts that still wait. The month status planner works out the amounts; here they are only put together, so every sum
// a screen shows is of the same cents. Pure.

import type { WithdrawalUse } from "../../shared/cash-book/allocate";
import { hasCashLayout } from "../../shared/cash-book/layout";
import { keyTextOf, parseKey } from "../../shared/items/key";
import { isPaidInCash } from "../../shared/items/named-lines";
import type { CashMonth, CashPart, CashParts, CashReceipt, CashUse, CashWithdrawal, LineWords } from "../api";
import type { Item } from "./items";
import type { CashLineRef, CashOfMonth, MonthGap } from "./month-status";
import { monthAndYear, monthKey } from "./month-words";

/** A line of the Cash tab. */
export interface CashLineWords {
  words: LineWords;
  cents: number;
  hasReceipt: boolean;
}

/** How the lines read, by their tab's title and the sheet's row number. */
export interface CashWords {
  bankLine(tab: string, row: number): LineWords;
  cashLine(tab: string, row: number): CashLineWords;
  money(cents: number): string;
}

/** The opening line's name in a list of withdrawals: it has no vendor. */
const CARRIED_OVER = "Cash carried over";

type MonthCash = Pick<MonthGap, "withdrawals" | "shortPayments" | "withoutReceipt">;

/** A month with cash, as the Cash page lists it. */
export function cashMonth({ withdrawals, isBalanced, ...month }: CashOfMonth, words: CashWords): CashMonth {
  const balanced = { withdrawals, shortPayments: [], withoutReceipt: [] };
  return { key: monthKey(month), name: monthAndYear(month), balanced: isBalanced ? cashParts(balanced, words) : null };
}

export function cashParts(month: MonthCash, words: CashWords): CashParts {
  const { bankLine, cashLine, money } = words;
  const { withdrawals } = month;
  const fromLine = ({ tab, row }: { tab: string; row: number }): LineWords =>
    hasCashLayout(tab) ? { ...cashLine(tab, row).words, vendor: CARRIED_OVER } : bankLine(tab, row);
  const sums = (of: readonly { amountCents: number; leftCents: number }[]) => {
    const add = (cents: readonly number[]): number => cents.reduce((sum, n) => sum + n, 0);
    const [withdrawn, left] = [add(of.map((w) => w.amountCents)), add(of.map((w) => w.leftCents))];
    return { withdrawn: money(withdrawn), used: money(withdrawn - left), left: money(left) };
  };
  const useOf = ({ tab, row, cents }: WithdrawalUse["usedBy"][number]): CashUse => {
    const line = cashLine(tab, row);
    const { vendor, date } = line.words;
    const partOf = cents < line.cents ? money(line.cents) : null;
    return { is: "payment", vendor, date, used: money(cents), partOf, noReceipt: !line.hasReceipt };
  };
  const partOf = ({ tab, row, cents }: CashLineRef, open: number): CashPart => ({
    ...cashLine(tab, row).words,
    ...{ amount: money(cents), open: money(open) },
  });
  return {
    withdrawals: withdrawals.map((w): CashWithdrawal => {
      const { vendor, date } = fromLine(w);
      const fee: CashUse = { is: "fee", vendor: "", date, used: money(w.feeCents), partOf: null, noReceipt: false };
      return { vendor, date, ...sums([w]), usedBy: [...(w.feeCents > 0 ? [fee] : []), ...w.usedBy.map(useOf)] };
    }),
    together: sums(withdrawals),
    left: withdrawals.filter((w) => w.leftCents > 0).map((w) => ({ ...fromLine(w), open: money(w.leftCents) })),
    short: month.shortPayments.map((p) => partOf(p.line, p.shortCents)),
    withoutReceipt: month.withoutReceipt.map((l) => partOf(l, l.cents)),
  };
}

/** The receipts paid in cash among the open items, in their order. */
export function cashReceipts(open: readonly Pick<Item, "id" | "what" | "holds">[]): CashReceipt[] {
  return open.flatMap(({ id, what, holds }) => {
    const text = id === null || !isPaidInCash(holds) ? null : keyTextOf(id);
    const subject = text === null ? undefined : parseKey(text)?.subject;
    return subject?.type === "file" ? [{ scan: subject.fileId, what }] : [];
  });
}
