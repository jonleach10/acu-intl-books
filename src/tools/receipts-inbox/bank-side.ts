// What the bank's own exports add to the sheet's lines, for looking them up in a receipt. Pure. A booking's words can hold a
// bank identifier (ADR 0002), so a line with them is for looking only, and never goes to a screen, a store or a log.

import type { VendorNames } from "../../shared/reading/free/vendors";
import { type BankBooking, paymentKey } from "../import-bank-statement/kept-exports";
import type { SheetLine } from "./sheet-lines";

/**
 * The lines, each with what the bank says of its payment. A booking is a line's by its day and amount. Where several share
 * those, it also needs the line's purchase time or its vendor, and only what all that are left agree on is taken: the words
 * of another payment would make this line fit the other's receipt.
 */
export function withBank(
  lines: readonly SheetLine[],
  bookings: readonly BankBooking[],
  rules: readonly VendorNames[],
): SheetLine[] {
  const booked = groupBy(bookings, paymentKey);
  const alike = groupBy(lines, paymentKey);
  return lines.map((line) => {
    const all = booked.get(paymentKey(line)) ?? [];
    const isAlone = all.length === 1 && alike.get(paymentKey(line))!.length === 1;
    const its = isAlone ? all : all.filter((b) => isBought(line, b) && isCalled(line, b, rules));
    const [one] = its;
    if (one === undefined) return line;
    const agreed = <T>(of: (booking: BankBooking) => T): T | null =>
      its.every((b) => JSON.stringify(of(b)) === JSON.stringify(of(one))) ? of(one) : null;
    return {
      ...line,
      counterparty: agreed((b) => b.counterparty) ?? line.counterparty,
      foreignCents: line.foreignCents ?? agreed((b) => b.foreignCents),
      bought: line.bought ?? agreed((b) => b.purchasedAt),
      texts: [...line.texts, ...(agreed((b) => b.texts) ?? [])],
    };
  });
}

/** Not at another time than the import record has. */
function isBought({ bought }: SheetLine, { purchasedAt }: BankBooking): boolean {
  return bought === null || JSON.stringify(bought) === JSON.stringify(purchasedAt);
}

/** The bank's name is the line's vendor, or one its rules know. A rule's text is the start of the bank's name. */
export function isCalled(
  { vendor }: Pick<SheetLine, "vendor">,
  { counterparty }: Pick<BankBooking, "counterparty">,
  rules: readonly VendorNames[],
): boolean {
  const name = plain(counterparty);
  return name === plain(vendor) || rules.some((r) => r.vendor === vendor && name.startsWith(plain(r.match)));
}

const plain = (text: string): string => text.trim().replace(/\s+/g, " ").toLowerCase();

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}
