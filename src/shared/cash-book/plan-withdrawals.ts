// The lines the Cash tab lacks for the bank's cash withdrawals, pure: the withdrawals with no line of their own, and
// the card fees known but not on it. Nothing here writes or calls Google: the plan says what a later writer would
// add. Where on the tab a line goes and its running balance are the writer's.
//
// - A withdrawal whose card fee isn't known is never added: its line alone would leave the balance wrong by the fee.
// - A person may have typed a withdrawal's line with the day the cash was taken out, where the bank has its booking day,
//   with the amount less the card fee, or without the Category. So one with no line of its very date and amount isn't added
//   while a line that no other withdrawal needs may be it (pair-lines.ts), and nor is one whose card fee may be on the tab:
//   somebody has to look. A line that waits for that is seen, and cash counted twice isn't.

import { scrubBankIds } from "../bank-ids";
import { type CalendarDate, compareDates, daysBetween } from "../dates";
import type { Program } from "../program";
import type { BankWithdrawalRow } from "./allocate";
import { canBeFee, sameDate, takeFirst } from "./fees";
import { CARD_FEE } from "./layout";
import { takeFeeLines } from "./fee-lines";
import { mayBeWithdrawal, type NearLine, nearestFirst, pairNear } from "./pair-lines";
import type { CashLine } from "./read";

export interface WithdrawalLinesInput {
  /** All the bank's cash withdrawals, as bankWithdrawals returns them: each says which line is its own. */
  withdrawals: readonly BankWithdrawalRow[];
  /** The whole Cash tab, as readCashBook returns it. */
  lines: readonly CashLine[];
  /** The bank's card fee inside a withdrawal's amount, in cents: 0 when it's known to have none, null when not known. */
  feeOf: (withdrawal: BankWithdrawalRow) => number | null;
  program: Pick<Program, "cashWithdrawalCategory">;
  /** Those the plan is for; all of them when left out. */
  isAsked?: (withdrawal: BankWithdrawalRow) => boolean;
  /** Those somebody has looked at and says that the line that may be theirs is another's: they are added all the same. */
  isAnother?: (withdrawal: BankWithdrawalRow) => boolean;
}

interface NewLine {
  date: CalendarDate;
  /** The bank's, with no bank identifier (ADR 0002). */
  vendor: string;
  amountCents: number;
  category: string;
  details: string;
  /** The one the line is for. */
  withdrawal: NamedWithdrawal;
}

/** The withdrawal's own line: its amount is the bank's whole amount, the card fee included. */
export interface WithdrawalLineToAdd extends NewLine {
  kind: "withdrawal";
  /** The card fee whose line is on the tab already, so that only the withdrawal's own is added; null for none. */
  feeOnTabCents: number | null;
}

/** The CARD FEE line, which goes right after its withdrawal's. */
export interface FeeLineToAdd extends NewLine {
  kind: "fee";
  /** The Cash tab row its withdrawal has already; null when the withdrawal's line is the one before this in the plan. */
  withdrawalRow: number | null;
}

/** A withdrawal the plan names. Its tab and row are values, never for the admin. */
export interface NamedWithdrawal {
  tab: string;
  /** The sheet's row number on its month tab, 1-based. */
  row: number;
  date: CalendarDate | null;
  vendor: string;
  amountCents: number;
}

/** A withdrawal that isn't added, and the line on the Cash tab that may be it. */
export interface DoubtfulWithdrawal {
  withdrawal: NamedWithdrawal;
  /** A null date can't be read. */
  line: { date: CalendarDate | null; amountCents: number };
}

/** A withdrawal whose card fee isn't known. */
export interface UnknownFee {
  withdrawal: NamedWithdrawal;
  /** Its own line is on the Cash tab: only the fee's is missing. */
  isOnTab: boolean;
}

/** A card fee that isn't added, its withdrawal, which isn't either, and the fee line that may be it. */
export interface DoubtfulFee extends DoubtfulWithdrawal, UnknownFee {
  /** Null when it isn't known. */
  feeCents: number | null;
}

/** A typed line may be a withdrawal's, or its fee's, when its date is at most this many days either side of the bank's. */
export const TYPED_WITHIN_DAYS = 7;

/**
 * And when its amount is the bank's, or at most this much less: a card fee left out. The limit is a share of the cash or
 * a set sum, whichever is more, and far above any fee, since a line taken for a withdrawal's by mistake
 * only waits for a look, and one that isn't recognised is counted twice.
 */
const leftOutAtMost = (amountCents: number): number => Math.max(1000, Math.floor(amountCents / 5));

export interface WithdrawalLinesPlan {
  /** Oldest first; those of one date in the bank's order. */
  add: (WithdrawalLineToAdd | FeeLineToAdd)[];
  /** Those with no fee line on the Cash tab whose fee isn't known, oldest first: nothing is added for them. */
  feeUnknown: UnknownFee[];
  /** Those that a line on the Cash tab may be already, oldest first: neither they nor their fees are added. */
  doubtful: DoubtfulWithdrawal[];
  /** Those whose card fee a fee line of another day may be already, oldest first: nothing is added for them. */
  doubtfulFees: DoubtfulFee[];
  /** Those whose date can't be read: nothing can be planned for them. */
  undated: NamedWithdrawal[];
  /**
   * Their own lines, and their card fees', with nothing under Receipt and the vendor a line of the plan would have. Each is on
   * the tab all the same: a person may have typed it so, or whoever added it stopped before it was done.
   */
  blankReceipt: { withdrawal: NamedWithdrawal; row: number }[];
}

type Dated = BankWithdrawalRow & { date: CalendarDate };

/** Planned again with its lines on the tab, it adds nothing. */
export function planWithdrawalLines({
  withdrawals,
  lines,
  feeOf,
  program,
  isAsked = () => true,
  isAnother = () => false,
}: WithdrawalLinesInput): WithdrawalLinesPlan {
  const oldestFirst = withdrawals
    .filter((w): w is Dated => w.date !== null)
    .sort((a, b) => compareDates(a.date, b.date));
  /**
   * Of withdrawals that look the same, who takes a line first: those not asked for, then one whose fee needs nothing more,
   * then one whose fee is missing, then one whose fee isn't known. So a line that was added for one stays its own.
   */
  const rankOf = (w: Dated): number => {
    if (!isAsked(w)) return 0;
    const fee = feeOf(w);
    if (fee === null) return 3;
    return fee === 0 || lines.some((l) => l.kind === "fee" && l.cents === fee && sameDate(l.date, w.date)) ? 1 : 2;
  };
  const { exact, maybe } = pairWithdrawals(oldestFirst, lines, rankOf);
  const sure = oldestFirst.filter((w) => !maybe.has(w) || isAnother(w));
  const fees = pairFees({ withdrawals: oldestFirst, sure, exact, maybe, lines, feeOf, isAnother });

  const plan: WithdrawalLinesPlan = {
    ...{ add: [], feeUnknown: [], doubtful: [], doubtfulFees: [], undated: [], blankReceipt: [] },
  };
  for (const w of oldestFirst.filter(isAsked)) {
    for (const own of [exact.get(w), fees.taken.get(w)])
      if (own !== undefined && !own.hasReceipt && own.vendor === scrubBankIds(w.vendor))
        plan.blankReceipt.push({ withdrawal: named(w), row: own.row });
    const [typed, typedFee] = isAnother(w) ? [] : [maybe.get(w), fees.maybe.get(w)];
    if (typed) {
      plan.doubtful.push({ withdrawal: named(w), line: { date: typed.date, amountCents: typed.cents } });
      continue;
    }
    const [line, feeCents] = [exact.get(w), feeOf(w)];
    const isOnTab = line !== undefined;
    if (typedFee) {
      const may = { date: typedFee.date, amountCents: typedFee.cents };
      plan.doubtfulFees.push({ withdrawal: named(w), isOnTab, feeCents, line: may });
      continue;
    }
    const lacksFee = fees.lacking.has(w) || fees.maybe.has(w);
    if (lacksFee && feeCents === null) {
      plan.feeUnknown.push({ withdrawal: named(w), isOnTab });
      continue;
    }
    const both = { date: w.date, vendor: scrubBankIds(w.vendor), withdrawal: named(w) };
    if (!isOnTab) {
      const category = program.cashWithdrawalCategory;
      const feeOnTabCents = fees.taken.get(w)?.cents ?? null;
      const own = { amountCents: w.amountCents, category, details: "", feeOnTabCents };
      plan.add.push({ kind: "withdrawal", ...both, ...own });
    }
    if (lacksFee && feeCents !== null) {
      const withdrawalRow = line?.row ?? null;
      plan.add.push({ kind: "fee", ...both, amountCents: feeCents, category: "", details: CARD_FEE, withdrawalRow });
    }
  }
  plan.undated = withdrawals.filter((w) => w.date === null && isAsked(w)).map(named);
  return plan;
}

/**
 * `exact`: the withdrawals with a line of their very date and amount. `maybe`: those that a line may be which a person typed
 * with another day, without the card fee, or without the Category. In neither: those the tab surely lacks.
 */
function pairWithdrawals(
  withdrawals: readonly Dated[],
  lines: readonly CashLine[],
  rankOf: (w: Dated) => number,
): { exact: Map<Dated, CashLine>; maybe: Map<Dated, CashLine> } {
  const open = lines.filter((l) => l.kind === "withdrawal");
  const exact = new Map<Dated, CashLine>();
  for (const w of [...withdrawals].sort((a, b) => rankOf(a) - rankOf(b))) {
    const line = takeFirst(open, (l) => l.cents === w.amountCents && sameDate(l.date, w.date));
    if (line) exact.set(w, line);
  }
  const moneyIn = lines.filter((l, i) => mayBeWithdrawal(l, lines[i - 1]));
  const near = new Map(
    withdrawals.map((w) => {
      const least = w.amountCents - leftOutAtMost(w.amountCents);
      return [w, linesNear(w, moneyIn, (l) => l.cents <= w.amountCents && l.cents >= least)];
    }),
  );
  const maybe = pairNear({
    left: withdrawals.filter((w) => !exact.has(w)),
    taken: exact,
    near: (w) => near.get(w)!,
    isAlike: (a, b) => a.amountCents === b.amountCents && sameDate(a.date, b.date),
  });
  return { exact, maybe };
}

/**
 * The withdrawals with a fee, or one not known, that have no fee line on the Cash tab (`lacking`), and those whose fee a
 * line may be (`maybe`), one that no other withdrawal needs: of the same amount, or of any that can be a fee while theirs
 * isn't known or the line is of their day. The known fees choose first, so that none is added while its line is held by a
 * guess. `taken`: those that surely have theirs (fee-lines.ts).
 *
 * One known to have no fee takes none, or its neighbour's fee would be added again on every plan. A line too large to be a
 * fee counts only for the withdrawal with that very fee. `sure`: those that aren't waiting for a look themselves, which take
 * no fee line.
 */
function pairFees({
  withdrawals,
  sure,
  exact,
  maybe: waiting,
  lines,
  feeOf,
  isAnother,
}: Pick<WithdrawalLinesInput, "lines" | "feeOf"> & {
  withdrawals: readonly Dated[];
  sure: readonly Dated[];
  exact: ReadonlyMap<Dated, CashLine>;
  maybe: ReadonlyMap<Dated, CashLine>;
  isAnother: (w: Dated) => boolean;
}): { taken: Map<Dated, CashLine>; lacking: Set<Dated>; maybe: Map<Dated, CashLine> } {
  const theirs = [...exact, ...[...waiting].filter(([w]) => !isAnother(w))];
  const behind = new Map(theirs.map(([w, line]) => [line, w]));
  const { taken, others } = takeFeeLines({ withdrawals, sure, behind, lines, feeOf, isAnother });
  const feeLines = lines.filter((l) => l.kind === "fee" && !others.has(l));
  const known = sure.filter((w) => (feeOf(w) ?? 0) > 0);
  const unknown = sure.filter((w) => feeOf(w) === null);
  const left = [...known, ...unknown].filter((w) => !taken.has(w));

  const near = new Map(
    [...known, ...unknown].map((w) => {
      const fee = feeOf(w);
      const mayBe = (l: CashLine): boolean =>
        (fee === null ? l.cents <= leftOutAtMost(w.amountCents) : l.cents === fee) ||
        (sameDate(l.date, w.date) && canBeFee(l, withdrawals));
      return [w, linesNear(w, feeLines, mayBe)];
    }),
  );
  const pairLeft = (which: readonly Dated[], held: ReadonlyMap<Dated, CashLine>) =>
    pairNear({
      left: left.filter((w) => which.includes(w)),
      taken: held,
      near: (w) => near.get(w)!,
      isAlike: (a, b) => feeOf(a) === feeOf(b) && sameDate(a.date, b.date),
    });
  const ofKnown = pairLeft(known, taken);
  const maybe = new Map([...ofKnown, ...pairLeft(unknown, new Map([...taken, ...ofKnown]))]);
  return { taken, lacking: new Set(left.filter((w) => !maybe.has(w))), maybe };
}

/** The lines within the week that may be the withdrawal's, the nearest first. One with no date to read comes last. */
function linesNear(w: Dated, lines: readonly CashLine[], mayBe: (line: CashLine) => boolean): NearLine[] {
  return lines
    .filter((l) => l.cents > 0 && mayBe(l))
    .map((line) => ({
      line,
      days: line.date === null ? TYPED_WITHIN_DAYS + 1 : Math.abs(daysBetween(w.date, line.date)),
      less: w.amountCents - line.cents,
    }))
    .filter(({ line, days }) => line.date === null || days <= TYPED_WITHIN_DAYS)
    .sort(nearestFirst);
}

function named(w: BankWithdrawalRow): NamedWithdrawal {
  return { tab: w.tab, row: w.row, date: w.date, vendor: scrubBankIds(w.vendor), amountCents: w.amountCents };
}
