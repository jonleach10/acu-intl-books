// Which lines of the Cash tab may be ones the bank's withdrawals still seem to lack, pure: a withdrawal's own line, or its
// card fee's, that a person typed with another day or amount. Who has a line to the day and the cent is the caller's.

import { tryParseMoney } from "../money";
import { takeFirst } from "./fees";
import type { CashLine } from "./read";

/** A withdrawal's line, or one typed without its Category. */
export const mayBeWithdrawal = (line: CashLine, above: CashLine | undefined): boolean =>
  line.kind === "withdrawal" || (line.kind === "other" && !tookMoneyOut(line, above));

/** Whether a line of no kind says itself, by its balance, that it is no cash taken out of the bank. */
function tookMoneyOut(line: CashLine, above: CashLine | undefined): boolean {
  if (above?.row !== line.row - 1) return false;
  const [before, after] = [tryParseMoney(above.balanceShown), tryParseMoney(line.balanceShown)];
  return before !== null && after !== null && after === before - line.cents;
}

/** A line that may be a withdrawal's. */
export interface NearLine {
  line: CashLine;
  /** Between its date and the bank's. */
  days: number;
  /** How much less than the bank's its amount is, in cents. */
  less: number;
}

export const nearestFirst = (a: NearLine, b: NearLine): number => a.days - b.days || a.less - b.less;

interface Pairing<W> {
  /** Those that lack a line, in their order. */
  left: readonly W[];
  /** The lines others have to the day. */
  taken: ReadonlyMap<W, CashLine>;
  /** The lines each may have, the nearest first: also of those in `taken`, who can be moved to another. */
  near: (w: W) => readonly NearLine[];
  isAlike: (a: W, b: W) => boolean;
}

/**
 * Those of `left` that a line nobody else needs may be, one to one, the nearest pairs first, each with its line.
 *
 * A line to the day and the cent can still be another's, typed days off. So one with no free line near it also counts when
 * the pairs could be moved round to give it one, and it is named with the line that nobody had. So no more lines are ever
 * added than there are withdrawals with none.
 */
export function pairNear<W>({ left, taken, near, isAlike }: Pairing<W>): Map<W, CashLine> {
  const takenBy = new Map([...taken].map(([w, line]) => [line, w]));
  const pairs = left.flatMap((w) => near(w).map((n) => ({ w, ...n }))).sort(nearestFirst);
  const held = new Map<W, CashLine>();
  for (const { w, line } of pairs) {
    if (held.has(w) || takenBy.has(line)) continue;
    takenBy.set(line, w);
    held.set(w, line);
  }
  /** Gives it a line, moving whoever has that one to another. It returns the line that nobody had, or null for no room. */
  const makeRoom = (w: W, asked: Set<CashLine>): CashLine | null => {
    for (const { line } of near(w)) {
      if (asked.has(line)) continue;
      asked.add(line);
      const other = takenBy.get(line);
      const last = other === undefined ? line : makeRoom(other, asked);
      if (last === null) continue;
      takenBy.set(line, w);
      return last;
    }
    return null;
  };
  for (const w of left) {
    const line = held.has(w) ? null : makeRoom(w, new Set());
    if (line !== null) held.set(w, line);
  }

  // Of several that look the same the last ones wait. Once the others have their lines, the next plan says so too.
  const waiting = [...held].map(([w, line]) => ({ w, line }));
  const maybe = new Map<W, CashLine>();
  for (const w of [...left].reverse()) {
    const one = takeFirst(waiting, (h) => isAlike(h.w, w));
    if (one) maybe.set(w, one.line);
  }
  return maybe;
}
