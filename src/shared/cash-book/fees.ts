// Which withdrawal each CARD FEE line on the Cash tab belongs to, pure. The bank gives the cash and its card fee as one
// amount; the fee's own line on the Cash tab is what says how much of it was the fee.

import { scrubBankIds } from "../bank-ids";
import { type CalendarDate, compareDates } from "../dates";
import type { BankWithdrawal } from "./allocate";
import type { CashLine } from "./read";

/** A fee line that no withdrawal took. */
export interface LeftOverFee {
  /** The sheet's row number, 1-based: a value, never for the admin. */
  row: number;
  /** Null when its Date can't be read. */
  date: CalendarDate | null;
  /** With no bank identifier (ADR 0002). */
  vendor: string;
  amountCents: number;
}

export interface CashTabFees {
  /** The withdrawal's fee in cents: 0 when it has no fee line. What allocateCash takes as `feeOf`. */
  feeOf: (withdrawal: Pick<BankWithdrawal, "tab" | "row">) => number;
  /** In Cash tab order. */
  leftOver: LeftOverFee[];
}

/**
 * Each withdrawal takes the first fee line of its own date that no withdrawal before it took, whatever the line's
 * amount, as long as it can be a fee (`canBeFee`). A withdrawal or a line with no readable date takes or gives none.
 */
export function feesOnCashTab(lines: readonly CashLine[], withdrawals: readonly BankWithdrawal[]): CashTabFees {
  const feeLines = lines.filter((l) => l.kind === "fee");
  const open = feeLines.filter((l) => canBeFee(l, withdrawals));
  const taken = new Set<CashLine>();
  const fees = new Map<string, number>();
  for (const w of withdrawals) {
    const line = takeFirst(open, (l) => sameDate(l.date, w.date));
    if (!line) continue;
    taken.add(line);
    fees.set(keyOf(w), line.cents);
  }
  return {
    feeOf: (w) => fees.get(keyOf(w)) ?? 0,
    leftOver: feeLines
      .filter((l) => !taken.has(l))
      .map((l) => ({ row: l.row, date: l.date, vendor: scrubBankIds(l.vendor), amountCents: l.cents })),
  };
}

/**
 * Whether a CARD FEE line can be a fee: it's smaller than every withdrawal of its date. A larger one is a slip, such as
 * CARD FEE typed on the withdrawal's own line, and taking it would hide that cash from the month's check.
 */
export function canBeFee(line: CashLine, withdrawals: readonly BankWithdrawal[]): boolean {
  return withdrawals.every((w) => !sameDate(line.date, w.date) || line.cents < w.amountCents);
}

/** Takes the first item that fits out of the list, or gives undefined. How lines pair with withdrawals one to one. */
export function takeFirst<T>(open: T[], fits: (item: T) => boolean): T | undefined {
  const at = open.findIndex(fits);
  return at === -1 ? undefined : open.splice(at, 1)[0];
}

/** Never true of a date that can't be read. */
export function sameDate(a: CalendarDate | null, b: CalendarDate | null): boolean {
  return a !== null && b !== null && compareDates(a, b) === 0;
}

function keyOf(w: Pick<BankWithdrawal, "tab" | "row">): string {
  return `${w.tab}|${w.row}`;
}
