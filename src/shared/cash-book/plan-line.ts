// Where a new cash receipt goes on the Cash tab, pure: onto a payment line already there without a receipt, onto one
// the admin chooses, onto a new line, or nowhere because it looks like a copy. Nothing here writes, calls Google or
// names a file: the outcome says what a later writer would write, and carries the words for the preview.
//
// A line fits by amount and date. Two cash payments of the same amount in one week are ordinary, and a hand-typed line may
// spell the vendor another way, so the vendor says how sure it is:
// - The one line that waits for a receipt, with the same vendor or none, is the receipt's own.
// - When none waits, one that has its receipt, of the same vendor and the same day, makes this a copy.
// - In every other case the admin chooses, with nothing chosen for them, and the question names the lines it may be.
// The words always name the line's own vendor.

import { scrubBankIds } from "../bank-ids";
import { type CalendarDate, compareDates, daysBetween } from "../dates";
import { type DateFormat, type MoneyFormat, formatDateFor, formatMoneyFor } from "../program-format";
import { sameName } from "../rules/match";
import { CASH_MATCH_DAYS, CASH_PAYMENT } from "./layout";
import type { CashLine } from "./read";

export interface CashReceipt {
  vendor: string;
  amountCents: number;
  date: CalendarDate;
  /** What the cash was for, in the admin's words. Blank or left out: none. */
  whatFor?: string;
}

/** How the program shows money and dates: a Program has both. */
type ShowFormat = { readonly moneyFormat: MoneyFormat; readonly dateFormat: DateFormat };

export interface CashLineInput {
  /** The whole Cash tab, as readCashBook returns it. */
  lines: readonly CashLine[];
  /** The other year's, around New Year. No receipt goes on one, but the payment may be on it already. */
  otherYear?: readonly CashLine[];
  receipt: CashReceipt;
  today: CalendarDate;
  program: ShowFormat;
}

/** A payment line on the Cash tab that fits the receipt. */
export interface FittingLine {
  /** The sheet's row number, 1-based: for the writer, never for the admin. */
  row: number;
  date: CalendarDate;
  vendor: string;
  amountCents: number;
}

/** A line to add. Its Category and running balance are the writer's. */
export interface NewLine {
  date: CalendarDate;
  vendor: string;
  amountCents: number;
  details: string;
}

/** The receipt goes onto this line: only its receipt column is written. */
export interface ExistingOutcome {
  kind: "existing";
  line: FittingLine;
  sentence: string;
}

/**
 * The receipt gets a new line, after the last filled one of the tab, which the writer finds itself. It holds nothing of the
 * other lines, so one that doesn't fit and is added before the click changes nothing of what the admin saw: several receipts
 * can be filed one after the other.
 */
export interface NewOutcome {
  kind: "new";
  line: NewLine;
  sentence: string;
}

/** It isn't sure which payment this is, so the admin says: one of the lines that wait for a receipt, or a new one. */
export interface ChooseOutcome {
  kind: "choose";
  /** The question, naming the lines it may be a copy of. With New Cash Line alone it's whether this is another payment. */
  asks: string;
  /** The lines in tab order, then New Cash Line; `files` is the outcome of choosing it. */
  choices: { label: string; files: ExistingOutcome | NewOutcome }[];
}

/** No line that fits waits for a receipt, and one with the receipt's vendor and day has its own. */
export interface CopyOutcome {
  kind: "copy";
  /** Those, in tab order. */
  lines: FittingLine[];
  sentence: string;
}

export type CashLineOutcome = ExistingOutcome | NewOutcome | ChooseOutcome | CopyOutcome;
export type CashLinePlan = { ok: true; outcome: CashLineOutcome } | { ok: false; why: string };

/**
 * The same input gives a deep-equal plan, so a route can plan again at confirm and compare it with the preview's.
 * Every vendor in it, and What For, has been through scrubBankIds.
 */
export function planCashLine({ lines, otherYear = [], receipt, today, program }: CashLineInput): CashLinePlan {
  // The words readingFromForm (reading/correct/form.ts) refuses the same total and date with.
  if (receipt.amountCents <= 0) return { ok: false, why: "The total must be more than zero." };
  if (compareDates(receipt.date, today) > 0) return { ok: false, why: "The date can't be after today." };

  const fitting = lines.filter((l) => fits(l, receipt));
  const [waiting, filed] = [fitting.filter((l) => !l.hasReceipt), fitting.filter((l) => l.hasReceipt)];
  const copies = filed.filter((l) => compareDates(l.date, receipt.date) === 0 && isSameVendor(l, receipt));

  const [first] = waiting;
  if (first && waiting.length === 1 && (isSameVendor(first, receipt) || clean(first.vendor) === ""))
    return { ok: true, outcome: existingOutcome(first, program) };
  if (first === undefined && copies.length > 0) return { ok: true, outcome: copyOutcome(copies, program) };

  const added = newOutcome(receipt, program);
  const beside = otherYear.filter((l) => fits(l, receipt));
  // Beside a line to choose, one filed for another shop or day says nothing.
  const mayBe = [...(first === undefined ? filed : copies), ...beside];
  if (first === undefined && mayBe.length === 0) return { ok: true, outcome: added };
  const asks = [
    ...(waiting.length > 1 ? ["More than one line on the Cash tab fits. Which one is it?"] : []),
    ...(waiting.length === 1 ? ["A line on the Cash tab fits, but for another vendor. Is it this payment?"] : []),
    ...(mayBe.length > 0 ? [`This may be a payment already on the Cash tab: ${wordsOf(mayBe, program)}.`] : []),
    ...(first === undefined ? ["If it's another one, choose New Cash Line."] : []),
  ].join(" ");
  const choices = [
    ...waiting.map((l) => ({ label: wordsOf([l], program), files: existingOutcome(l, program) })),
    { label: "New Cash Line", files: added },
  ];
  return { ok: true, outcome: { kind: "choose", asks, choices } };
}

type DatedLine = CashLine & { date: CalendarDate };

const isSameVendor = (line: Pick<CashLine, "vendor">, receipt: CashReceipt): boolean =>
  sameName(clean(line.vendor), clean(receipt.vendor));

const wordsOf = (lines: readonly DatedLine[], program: ShowFormat): string =>
  lines.map((l) => lineWords(fittingLine(l), program)).join("; ");

function fits(line: CashLine, receipt: CashReceipt): line is DatedLine {
  return (
    line.kind === "payment" &&
    line.cents === receipt.amountCents &&
    line.date !== null &&
    Math.abs(daysBetween(receipt.date, line.date)) <= CASH_MATCH_DAYS
  );
}

function fittingLine(l: DatedLine): FittingLine {
  return { row: l.row, date: l.date, vendor: clean(l.vendor), amountCents: l.cents };
}

function existingOutcome(l: DatedLine, program: ShowFormat): ExistingOutcome {
  const line = fittingLine(l);
  return { kind: "existing", line, sentence: `Files to the Cash line already there: ${lineWords(line, program)}.` };
}

function copyOutcome(filed: readonly DatedLine[], program: ShowFormat): CopyOutcome {
  return {
    kind: "copy",
    lines: filed.map(fittingLine),
    sentence: `This looks like a copy of a cash receipt already on the Cash tab: ${wordsOf(filed, program)}.`,
  };
}

function newOutcome(receipt: CashReceipt, program: ShowFormat): NewOutcome {
  const whatFor = clean(receipt.whatFor ?? "");
  const line: NewLine = {
    date: receipt.date,
    vendor: clean(receipt.vendor),
    amountCents: receipt.amountCents,
    details: whatFor === "" ? CASH_PAYMENT : `${CASH_PAYMENT} ${whatFor}`,
  };
  return { kind: "new", line, sentence: `Files to: Cash, ${lineWords(line, program)}.` };
}

/** "Example Kiosk, 12.10.2026, €8.40": how every sentence names a line, never by its row. A blank vendor is left out. */
function lineWords(line: Omit<FittingLine, "row">, program: ShowFormat): string {
  const dateAndAmount = `${formatDateFor(program, line.date)}, ${formatMoneyFor(program, line.amountCents)}`;
  return line.vendor === "" ? dateAndAmount : `${line.vendor}, ${dateAndAmount}`;
}

/** A vendor or What For as the outcome keeps it: trimmed, with no bank identifier (ADR 0002). */
function clean(text: string): string {
  return scrubBankIds(text.trim());
}
