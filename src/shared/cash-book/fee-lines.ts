// Which CARD FEE line of the Cash tab is surely which withdrawal's, pure. A bank gives several withdrawals on one day, and one
// that takes another's fee line would leave its own fee out, with the balance too high and nobody told.
//
// - A fee line right under a withdrawal's line belongs to that one: so the app writes them, and people do. Under several of
//   its day in a row it is one of theirs. It is no less so when nobody knows that withdrawal's fee, or the bank hasn't given
//   the withdrawal yet.
// - But one whose line is further up the tab, and whose fee it is to the cent, comes before a neighbour whose fee isn't known:
//   a fee that was added later stands under whatever was last, and would else be added again.
// - Any other fee line is only taken by the one withdrawal of its day with that very fee, or by the one of its day whose fee
//   isn't known while no other lacks a line. What could be two withdrawals' is nobody's here: somebody has to look
//   (plan-withdrawals.ts).

import type { BankWithdrawalRow } from "./allocate";
import { canBeFee, sameDate } from "./fees";
import { mayBeWithdrawal } from "./pair-lines";
import type { CashLine } from "./read";

interface FeeLinesInput<W extends BankWithdrawalRow> {
  /** All the bank's. */
  withdrawals: readonly W[];
  /** Those that aren't waiting for a look at a line that may be theirs. Only they take a fee line. */
  sure: readonly W[];
  /** The withdrawal behind each line that is one's, or may be. */
  behind: ReadonlyMap<CashLine, W>;
  lines: readonly CashLine[];
  feeOf: (w: W) => number | null;
  /** Those that somebody says are another's than what is on the tab: they take only what stands under their own line. */
  isAnother: (w: W) => boolean;
}

export interface FeeLinesTaken<W> {
  taken: Map<W, CashLine>;
  /** Lines of withdrawals that wait for a look, or that the bank hasn't given. */
  others: Set<CashLine>;
}

/** Who can have a fee line: a withdrawal, on the tab or not, or a line there with no withdrawal behind it. */
interface Claim<W> {
  w: W | null;
  date: CashLine["date"];
  /** 0 for none, null when it isn't known. */
  fee: number | null;
  /** Its line on the tab, or one that may be it. */
  line: CashLine | undefined;
  isSure: boolean;
  isAnother: boolean;
}

export function takeFeeLines<W extends BankWithdrawalRow>(input: FeeLinesInput<W>): FeeLinesTaken<W> {
  const { withdrawals, sure, behind, lines, feeOf, isAnother } = input;
  const lineOf = new Map([...behind].map(([line, w]) => [w, line]));
  const claimOf = new Map<W, Claim<W>>(
    [...new Set([...sure, ...lineOf.keys()])].map((w) => [
      w,
      { w, date: w.date, fee: feeOf(w), line: lineOf.get(w), isSure: sure.includes(w), isAnother: isAnother(w) },
    ]),
  );
  const claims: Claim<W>[] = [...claimOf.values()];
  const holder = new Map<CashLine, Claim<W>>();
  for (const [i, line] of lines.entries()) {
    if (!mayBeWithdrawal(line, lines[i - 1])) continue;
    const w = behind.get(line);
    let claim = w && claimOf.get(w);
    if (claim === undefined) {
      claim = { w: null, date: line.date, fee: null, line, isSure: false, isAnother: false };
      claims.push(claim);
    }
    holder.set(line, claim);
  }

  const above = linesAbove(lines, (l) => holder.has(l));
  /** The one whose line is right above, and all those of its day in the row above. */
  const direct = (l: CashLine): Claim<W> | undefined => {
    const { right } = above.get(l)!;
    return right && holder.get(right);
  };
  const isUnder = (l: CashLine, c: Claim<W>): boolean => above.get(l)!.all.some((own) => holder.get(own) === c);

  const has = new Map<Claim<W>, CashLine>();
  const open = lines.filter((l) => l.kind === "fee");
  const lacks = (c: Claim<W>): boolean => c.fee !== 0 && !has.has(c);
  const giveOut = (to: (c: Claim<W>) => boolean, fits: (l: CashLine, c: Claim<W>) => boolean): void => {
    for (const c of claims) {
      if (!lacks(c) || !to(c)) continue;
      const at = open.findIndex((l) => fits(l, c));
      if (at !== -1) has.set(c, open.splice(at, 1)[0]!);
    }
  };
  const place = new Map(lines.map((l, i) => [l, i]));
  const isKnown = (c: Claim<W>): boolean => c.fee !== null;
  const isFree = (c: Claim<W>): boolean => c.isSure && !c.isAnother;
  const isOf = (l: CashLine, c: Claim<W>): boolean => sameDate(l.date, c.date);
  const mayBe = (l: CashLine): boolean => canBeFee(l, withdrawals);

  giveOut(isKnown, (l, c) => l.cents === c.fee && direct(l) === c);
  giveOut(
    (c) => isKnown(c) && c.isSure && c.line !== undefined,
    (l, c) => l.cents === c.fee && isOf(l, c) && place.get(l)! > place.get(c.line!)!,
  );
  giveOut(
    (c) => !isKnown(c),
    (l, c) => direct(l) === c && mayBe(l),
  );
  giveOut(
    (c) => !isKnown(c) && c.isSure,
    (l, c) => {
      const next = direct(l);
      return isUnder(l, c) && mayBe(l) && (next === undefined || !lacks(next));
    },
  );
  // One that isn't on the tab leaves it alone while one that is lacks a fee line and nobody knows its fee.
  const isWanted = (l: CashLine): boolean =>
    claims.some((o) => o.line !== undefined && !isKnown(o) && isOf(l, o) && lacks(o));
  giveOut(
    (c) => isKnown(c) && isFree(c),
    (l, c) => l.cents === c.fee && isOf(l, c) && (c.line !== undefined || !isWanted(l)),
  );
  // What is left has another amount than the fee known, or isn't under the line of the one it would go to.
  const isAlone = (c: Claim<W>, l: CashLine): boolean =>
    l.cents > 0 && claims.every((o) => o === c || !isOf(l, o) || !lacks(o));
  giveOut(
    () => true,
    (l, c) => isUnder(l, c) && mayBe(l) && isAlone(c, l),
  );
  giveOut(
    (c) => !isKnown(c) && isFree(c),
    (l, c) => isOf(l, c) && mayBe(l) && isAlone(c, l),
  );

  const result: FeeLinesTaken<W> = { taken: new Map(), others: new Set() };
  for (const [{ w, isSure }, line] of has)
    if (w !== null && isSure) result.taken.set(w, line);
    else result.others.add(line);
  return result;
}

/** For each fee line the withdrawals' lines of its day in the row above it, other fee lines between, and the one `right` above. */
function linesAbove(
  lines: readonly CashLine[],
  isOwn: (line: CashLine) => boolean,
): Map<CashLine, { all: CashLine[]; right: CashLine | undefined }> {
  const found = new Map<CashLine, { all: CashLine[]; right: CashLine | undefined }>();
  let row: { own: CashLine[]; isOver: boolean } = { own: [], isOver: false };
  for (const [i, line] of lines.entries()) {
    const before = lines[i - 1];
    const follows = before?.row === line.row - 1;
    if (!follows || (isOwn(line) && row.isOver)) row = { own: [], isOver: false };
    if (isOwn(line)) row.own.push(line);
    else if (line.kind === "fee") {
      const all = row.own.filter((l) => sameDate(l.date, line.date));
      found.set(line, { all, right: all.find((l) => l === before) });
      row.isOver = true;
    } else row = { own: [], isOver: false };
  }
  return found;
}
