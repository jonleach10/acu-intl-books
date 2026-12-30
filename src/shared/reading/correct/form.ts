// Correct a reading: the six fields the admin types or corrects beside the scan, as text, to and from a
// reading. Pure: no ports, no clock, no I/O. The stored reading is the manifest's shape, unchanged (door 5), with
// a fixed note, never the admin's words. A field's value reaches only the admin's screen and the reading: never a
// message, a log or a report, so no message here holds what was typed.

import { compareDates, formatDate, type CalendarDate } from "../../dates";
import { findIbanShapes, scrubBankIds } from "../../bank-ids";
import { formatMoney } from "../../money";
import {
  formatDateIn,
  formatMoneyIn,
  tryParseDateIn,
  tryParseMoneyIn,
  type DateFormat,
  type MoneyFormat,
} from "../../program-format";
import { vendorNameProblem } from "../../vendor-name";
import type { RawReading, Reading } from "../../../tools/receipts-inbox/manifest";
import type { FreeParse } from "../free/parse";

/** The six fields of a reading. */
export type ReadingField = "vendor" | "total" | "date" | "paidBy" | "card" | "kind";
export const READING_FIELDS: readonly ReadingField[] = ["vendor", "total", "date", "paidBy", "card", "kind"];

/** What the admin typed or picked, as text; "" for empty. */
export type ReadingForm = Record<ReadingField, string>;

/** How the program shows money and dates: `Pick<Program, "moneyFormat" | "dateFormat">`. */
export interface ShowFormat {
  readonly moneyFormat: MoneyFormat;
  readonly dateFormat: DateFormat;
}

/** The fixed note of a typed or corrected reading: never the admin's words. */
export const TYPED_READING_NOTE = "Typed by the admin";

export type FormResult =
  { ok: true; raw: RawReading; reading: Reading } | { ok: false; errors: Partial<Record<ReadingField, string>> };

const PAID_BY = ["card", "cash", "transfer"] as const;
const KINDS = ["receipt", "invoice"] as const;

/** The example every Total message gives: 1234.56, as the program shows money. */
const EXAMPLE_CENTS = 123456;

/** The form as a reading, or one message per bad field. `today`: a date after it is refused. */
export function readingFromForm(form: ReadingForm, format: ShowFormat, today: CalendarDate): FormResult {
  const errors: Partial<Record<ReadingField, string>> = {};

  const vendor = form.vendor.trim();
  const vendorProblem = vendorNameProblem(vendor);
  if (vendorProblem !== null) errors.vendor = vendorProblem;
  // A vendor goes to the cache, a Drive property and a file name: ADR 0002 keeps bank identifiers out of all three.
  else if (scrubBankIds(vendor) !== vendor || findIbanShapes(vendor) > 0)
    errors.vendor = "A vendor name can't hold bank details.";

  const cents = tryParseMoneyIn(format.moneyFormat, form.total);
  if (cents === null)
    errors.total = `Type the total as the receipt shows it, for example ${formatMoneyIn(format.moneyFormat, EXAMPLE_CENTS)}.`;
  else if (cents <= 0) errors.total = "The total must be more than zero.";

  const date = tryParseDateIn(format.dateFormat, form.date);
  if (date === null)
    errors.date = `Type the date as ${format.dateFormat}, for example ${formatDateIn(format.dateFormat, today)}.`;
  else if (compareDates(date, today) > 0) errors.date = "The date can't be after today.";

  const paidBy = oneOf(PAID_BY, form.paidBy.trim());
  if (paidBy === null) errors.paidBy = "Select how it was paid.";

  const card = form.card.trim();
  if (card !== "" && !/^\d{4}$/.test(card)) errors.card = "Type the card's last four digits.";
  else if (card !== "" && paidBy !== null && paidBy !== "card")
    errors.card = "Only a card payment has a card's last four. Clear it, or select Card.";

  const kind = oneOf(KINDS, form.kind.trim());
  if (kind === null) errors.kind = "Select Receipt or Invoice.";

  if (Object.keys(errors).length > 0 || cents === null || date === null || paidBy === null || kind === null)
    return { ok: false, errors };

  return {
    ok: true,
    raw: {
      vendor,
      amount: formatMoney(cents),
      date: formatDate(date),
      kind,
      paidBy,
      ...(card !== "" ? { card } : {}),
      note: TYPED_READING_NOTE,
    },
    reading: {
      vendor,
      amountCents: cents,
      date,
      kind,
      paidBy,
      note: TYPED_READING_NOTE,
      card: card === "" ? null : card,
    },
  };
}

/**
 * A stored reading shown in the fields, in the program's format (Total and Date). Card's Last Four only when it was
 * paid by card, as formFromParse does: an invoice paid by transfer is stored with the card's last four its text
 * showed, which readingFromForm would refuse unchanged.
 */
export function formFromReading(reading: Reading, format: ShowFormat): ReadingForm {
  return {
    vendor: reading.vendor,
    total: formatMoneyIn(format.moneyFormat, reading.amountCents),
    date: formatDateIn(format.dateFormat, reading.date),
    paidBy: reading.paidBy,
    card: reading.paidBy === "card" ? (reading.card ?? "") : "",
    kind: reading.kind,
  };
}

/** The values a free parse found once each, to prefill kinds 4 and 5; "" where it found none or several. */
export function formFromParse(parse: FreeParse, format: ShowFormat): ReadingForm {
  const one = <T>(values: readonly T[], show: (value: T) => string): string =>
    values.length === 1 ? show(values[0]!) : "";
  return {
    vendor: one(parse.vendors, (v) => v),
    total: one(parse.totals, (cents) => formatMoneyIn(format.moneyFormat, cents)),
    date: one(parse.dates, (date) => formatDateIn(format.dateFormat, date)),
    paidBy: parse.paidBy ?? "",
    card: parse.paidBy === "card" ? one(parse.cards, (c) => c) : "",
    kind: parse.kind,
  };
}

function oneOf<T extends string>(values: readonly T[], text: string): T | null {
  return (values as readonly string[]).includes(text) ? (text as T) : null;
}
