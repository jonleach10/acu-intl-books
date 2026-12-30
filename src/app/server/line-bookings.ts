// What the bank said of the bank lines, from its exports that the import keeps in Drive. For the vendor rules: a line with
// its booking goes by the bank's own text, as the import does. For the Cash tab: the card fee in a withdrawal. Reads only.
//
// - A line's booking is the one with its day and its amount. When two fit, or two lines share them, none is given: the app
//   never picks between two payments that look alike. Those lines go by their Vendor, and so do all while no export is kept.
// - It never throws: what Drive doesn't give costs bookings only.
// - A booking holds the bank's text whole, so it may hold a bank identifier. Whoever shows or stores any of it scrubs it.

import type { BankWithdrawalRow } from "../../shared/cash-book/allocate";
import type { Program } from "../../shared/program";
import type { LineBooking, RuleMatchRow } from "../../shared/rules/match";
import { KeptExports, paymentKey } from "../../tools/import-bank-statement/kept-exports";
import { feeSaid } from "./cash-lines";
import type { ReadWork } from "./work-ports";

type BookingsWork = Pick<ReadWork, "ports" | "program" | "targets">;

/** Keep one for the app: it reads each export once. */
export class LineBookings {
  private kept: { program: Program; exports: KeptExports } | null = null;

  /**
   * The lines, each with its booking when there is one. `isWhole` is false when Drive didn't give every export, so that a
   * line may go by its Vendor now and by its booking another time.
   */
  async on<R extends RuleMatchRow>(rows: readonly R[], work: BookingsWork): Promise<{ rows: R[]; isWhole: boolean }> {
    const years = rows.flatMap((r) => r.date?.year ?? []);
    if (years.length === 0) return { rows: [...rows], isWhole: true };
    let kept: Awaited<ReturnType<KeptExports["forRules"]>>;
    try {
      const exports = await this.exportsOf(work);
      // An export is kept in the year of its last day, so December's lines may be in the next year's folder.
      kept = await exports.forRules({ first: Math.min(...years), last: Math.max(...years) + 1 });
    } catch {
      return { rows: [...rows], isWhole: false };
    }
    const [lines, booked] = [Map.groupBy(rows, lineKey), Map.groupBy(kept.bookings, bookingKey)];
    const withBookings = rows.map((row) => {
      const fits = booked.get(lineKey(row)) ?? [];
      return lines.get(lineKey(row))!.length === 1 && fits.length === 1 ? { ...row, booking: fits[0]! } : row;
    });
    return { rows: withBookings, isWhole: kept.isWhole };
  }

  /**
   * The card fee of each cash withdrawal, by the exports: null when it isn't known (feeSaid). Of several withdrawals of one
   * day and amount the exports must have as many, all with one fee, or nothing says which is whose.
   */
  async feesOf(
    withdrawals: readonly BankWithdrawalRow[],
    work: BookingsWork,
  ): Promise<{ fees: ReadonlyMap<BankWithdrawalRow, number | null>; isWhole: boolean }> {
    const years = withdrawals.flatMap((w) => w.date?.year ?? []);
    if (years.length === 0) return { fees: new Map(), isWhole: true };
    let kept: Awaited<ReturnType<KeptExports["withdrawals"]>> = { bookings: [], isWhole: false };
    try {
      const exports = await this.exportsOf(work);
      kept = await exports.withdrawals({ first: Math.min(...years), last: Math.max(...years) + 1 });
    } catch {
      // As when Drive gives none.
    }
    const [lines, booked] = [Map.groupBy(withdrawals, withdrawalKey), Map.groupBy(kept.bookings, paymentKey)];
    const feeOf = (w: BankWithdrawalRow): number | null => {
      const its = booked.get(withdrawalKey(w)) ?? [];
      const isSaid =
        its.length >= lines.get(withdrawalKey(w))!.length && its.every((b) => b.feeCents === its[0]!.feeCents);
      return isSaid ? feeSaid(w.amountCents, its[0]!.feeCents) : null;
    };
    return { fees: new Map(withdrawals.map((w) => [w, feeOf(w)])), isWhole: kept.isWhole };
  }

  private async exportsOf({ ports, program, targets }: BookingsWork): Promise<KeptExports> {
    const drive = await ports.openDrive();
    if (this.kept?.program === program) this.kept.exports.through(drive);
    else this.kept = { program, exports: new KeptExports(drive, { program, target: targets.drive() }) };
    return this.kept.exports;
  }
}

/** A line with no date that can be read has no key of a booking's. */
const lineKey = ({ date, amountCents }: RuleMatchRow): string =>
  date === null ? "no date" : paymentKey({ booked: date, amountCents });
const withdrawalKey = ({ date, amountCents }: BankWithdrawalRow): string =>
  date === null ? "no date" : paymentKey({ booked: date, amountCents });
const bookingKey = ({ bookingDate, amountCents }: LineBooking): string =>
  paymentKey({ booked: bookingDate, amountCents: Math.abs(amountCents) });
