// Pure: picks a Category for each sheet row that has none. A row nobody can call a payment in or out gets none, and a
// payment in gets only what its own booking gives it: the rest are Categories for payments out.
//
// In order: the paired bank booking run through the alias table (which knows credits from debits), the alias for the sheet's vendor name,
// then the vendor's usual Category on the sheet (never a credit-only Category). Anything else is left for a person. Empty Tag cells get
// the tags of the vendor's alias rules (planTags), the same way and never over an existing Tag.

import { type CalendarDate, daysBetween } from "../../shared/dates";
import { normaliseName, resolveAlias, tagsFor, type AliasTable } from "../import-bank-statement/aliases";
import type { BankRow } from "../import-bank-statement/bank-format";
import { toSheetEntry } from "../import-bank-statement/entries";

export interface CategoryRow {
  tab: string;
  rowIndex: number;
  date: CalendarDate | null;
  /** Positive, as on the sheet. */
  amountCents: number;
  vendor: string;
  /**
   * Whether the money came in (shared/payment-side.ts): the row then pairs only with a booking of its side. Null when
   * nobody can say, and then it gets no Category. Left out by a caller that wants only each row's booking or tags.
   */
  moneyIn?: boolean | null;
}

export type CategorySource = "bank" | "vendor name" | "sheet history";

export type CategoryDecision =
  | { status: "fill"; row: CategoryRow; category: string; source: CategorySource; rule: string; booking: BankRow | null }
  | { status: "needs-you"; row: CategoryRow; booking: BankRow | null };

/** Vendor → Category → count, over rows that have a single Category. */
export type SheetHistory = Map<string, Map<string, number>>;

const HISTORY_MIN_ROWS = 3;
const HISTORY_MIN_SHARE = 0.9;

export function sheetHistory(rows: readonly { vendor: string; category: string }[]): SheetHistory {
  const history: SheetHistory = new Map();
  for (const { vendor, category } of rows) {
    const c = category.trim();
    if (c === "" || c.includes(",")) continue;
    const counts = history.get(normaliseName(vendor)) ?? new Map<string, number>();
    counts.set(c, (counts.get(c) ?? 0) + 1);
    history.set(normaliseName(vendor), counts);
  }
  return history;
}

/** One decision per row, in input order. */
export function planCategories(
  rows: readonly CategoryRow[],
  bank: readonly BankRow[],
  aliases: AliasTable,
  vendorName: string,
  history: SheetHistory,
  maxDays: number,
): CategoryDecision[] {
  const bookings = pairBookings(rows, bank, aliases, maxDays);
  const creditOnly = creditOnlyCategories(aliases);
  return rows.map((row, r): CategoryDecision => {
    const booking = bookings.get(r) ?? null;
    if (row.moneyIn === null) return { status: "needs-you", row, booking };
    if (booking) {
      if (couldBeReversed(row, booking, bank)) return { status: "needs-you", row, booking };
      const entry = toSheetEntry(booking, aliases, vendorName);
      if (entry.category) return { status: "fill", row, category: entry.category, source: "bank", rule: entry.rule, booking };
      // What follows would give a credit the Category for debits. A credit with none here has its Category turned off,
      // or is a currency exchange: one gets a Category from its own vendor rule or not at all, as in the import.
      if (booking.amountCents > 0 || booking.kind === "currency-exchange") return { status: "needs-you", row, booking };
    }
    // The same for a payment in whose booking isn't in the file.
    if (row.moneyIn === true) return { status: "needs-you", row, booking };
    const byName = aliasCategory(aliases, row.vendor);
    if (byName) return { status: "fill", row, category: byName, source: "vendor name", rule: "alias", booking };
    const usual = usualCategory(history, row.vendor);
    // A credit's Category comes from the bank rule above; from the history it would spread to purchases.
    if (usual && !creditOnly.has(usual.category)) return { status: "fill", row, category: usual.category, source: "sheet history", rule: usual.rule, booking };
    return { status: "needs-you", row, booking };
  });
}

/** A sheet row with an empty Tag cell. */
export type TagRow = CategoryRow;

export interface TagDecision<R extends TagRow = TagRow> {
  row: R;
  tags: string[];
  /** "bank": the paired booking's alias; "vendor name": the alias for the sheet's vendor. */
  source: "bank" | "vendor name";
  booking: BankRow | null;
}

/**
 * The tags for rows whose Tag cell is empty, from the vendor's alias rules (tagsFor) for the row's month
 * (else the booking's). Returns only the rows that get a tag, in input order. Nothing at all when the
 * alias file has no tag list.
 */
export function planTags<R extends TagRow>(rows: readonly R[], bank: readonly BankRow[], aliases: AliasTable, maxDays: number): TagDecision<R>[] {
  if (!aliases.tags || aliases.tags.length === 0) return [];
  const bookings = pairBookings(rows, bank, aliases, maxDays);
  const decisions: TagDecision<R>[] = [];
  rows.forEach((row, r) => {
    const booking = bookings.get(r) ?? null;
    const month = (row.date ?? booking?.bookingDate)?.month;
    if (month === undefined) return;

    const byBank = booking ? tagsFor(resolveAlias(aliases, booking.counterparty), month) : [];
    if (byBank.length > 0) return void decisions.push({ row, tags: byBank, source: "bank", booking });

    const name = normaliseName(row.vendor);
    const alias = aliases.vendors.find((v) => normaliseName(v.vendor) === name && v.tags) ?? resolveAlias(aliases, row.vendor);
    const byName = tagsFor(alias, month);
    if (byName.length > 0) decisions.push({ row, tags: byName, source: "vendor name", booking });
  });
  return decisions;
}

/**
 * Row index → booking: same amount, on the row's side when that is known, dates at most `maxDays` apart, vendors agree;
 * closest first.
 */
function pairBookings(rows: readonly CategoryRow[], bank: readonly BankRow[], aliases: AliasTable, maxDays: number): Map<number, BankRow> {
  const pairs: { r: number; b: number; distance: number }[] = [];
  rows.forEach((row, r) => {
    if (row.date === null) return;
    bank.forEach((booking, b) => {
      if (Math.abs(booking.amountCents) !== row.amountCents) return;
      if (typeof row.moneyIn === "boolean" && row.moneyIn !== booking.amountCents > 0) return;
      const distance = Math.abs(daysBetween(booking.bookingDate, row.date!));
      if (distance <= maxDays && vendorsAgree(row.vendor, booking.counterparty, aliases)) pairs.push({ r, b, distance });
    });
  });
  // Ties go in row order, and to the older booking (higher line; the file is newest first).
  pairs.sort((a, b) => a.distance - b.distance || a.r - b.r || bank[b.b]!.line - bank[a.b]!.line);

  const result = new Map<number, BankRow>();
  const taken = new Set<number>();
  for (const { r, b } of pairs) {
    if (result.has(r) || taken.has(b)) continue;
    result.set(r, bank[b]!);
    taken.add(b);
  }
  return result;
}

/**
 * Whether a row paired with a currency exchange fits one the other way just as well: the same amount, at least as close
 * in date. A row says no direction, so nothing tells an exchange from its reversal, and their Categories differ.
 */
export function couldBeReversed(row: CategoryRow, booking: BankRow, bank: readonly BankRow[]): boolean {
  if (booking.kind !== "currency-exchange" || booking.amountCents === 0) return false;
  const daysOff = (b: BankRow) => Math.abs(daysBetween(b.bookingDate, row.date!));
  return bank.some((b) => b.kind === "currency-exchange" && b.amountCents === -booking.amountCents && daysOff(b) <= daysOff(booking));
}

/**
 * The sheet's vendor is the alias's vendor, or the counterparty contains the start of its first word
 * (up to four letters), which also catches hand-typed spellings like "Flugmustr" for "FLUGMUSTER".
 */
function vendorsAgree(sheetVendor: string, counterparty: string, aliases: AliasTable): boolean {
  const vendor = normaliseName(sheetVendor);
  const alias = resolveAlias(aliases, counterparty);
  if (alias && normaliseName(alias.vendor) === vendor) return true;
  const stem = (vendor.split(/[^\p{L}\p{N}]+/u).find((w) => w !== "") ?? "").slice(0, 4);
  return stem !== "" && normaliseName(counterparty).includes(stem);
}

function aliasCategory(aliases: AliasTable, vendor: string): string | null {
  const name = normaliseName(vendor);
  const byVendor = aliases.vendors.find((v) => normaliseName(v.vendor) === name && v.category);
  return byVendor?.category ?? resolveAlias(aliases, vendor)?.category ?? null;
}

/** Categories the alias table gives credits and no debit. A turned-off one is only known for the default: rules from the tabs drop the others' names. */
function creditOnlyCategories(aliases: AliasTable): Set<string> {
  const debit = new Set(aliases.vendors.flatMap((v) => v.category ?? []));
  const creditDefault = aliases.creditDefault ?? aliases.creditDefaultTurnedOff;
  const credit = [...aliases.vendors.flatMap((v) => v.creditCategory ?? []), ...aliases.credits.map((c) => c.category), creditDefault];
  return new Set(credit.filter((c): c is string => c != null && !debit.has(c)));
}

function usualCategory(history: SheetHistory, vendor: string): { category: string; rule: string } | null {
  const counts = history.get(normaliseName(vendor));
  if (!counts) return null;
  const total = [...counts.values()].reduce((s, n) => s + n, 0);
  const [category, top] = [...counts].sort((a, b) => b[1] - a[1])[0]!;
  if (total < HISTORY_MIN_ROWS || top / total < HISTORY_MIN_SHARE) return null;
  return { category, rule: `${top} of ${total} rows` };
}
