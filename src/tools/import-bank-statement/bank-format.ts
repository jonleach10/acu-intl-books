// The bank-neutral side of the import. A format turns a statement's text into BankRows; everything
// after parsing works on BankRow and never sees CSV, so another bank is one file in formats/ and one
// entry in FORMATS.

import type { CalendarDate } from "../../shared/dates";
import type { PurchasedAt } from "../../shared/import-record";
import { commerzbank } from "./formats/commerzbank";
import { stripBom } from "./text";

export type { PurchasedAt };

export type RowKind = "card" | "direct-debit" | "transfer" | "cash" | "currency-exchange" | "fee" | "other";

export interface BankRow {
  /** 1-based line in the file. */
  line: number;
  /** 0-based position among the booked rows. */
  fileIndex: number;
  bookingDate: CalendarDate;
  /** Signed: negative = debit. */
  amountCents: number;
  kind: RowKind;
  /** Raw, whitespace collapsed; falls back to the start of the booking text. */
  counterparty: string;
  bankCategory: string | null;
  /** The transfer purpose, collapsed; null when empty. */
  purpose: string | null;
  /** The end-to-end reference; NOTPROVIDED and placeholders give null. */
  sepaReference: string | null;
  /** Distinct, purpose first, then the booking text. */
  amazonOrderIds: string[];
  /** A foreign-currency card payment; amount and rate use "." as the decimal point. */
  foreign: { amount: string; currency: string; rate: string; feeCents: number | null } | null;
  /** The row has foreign-currency details that did not add up, so `foreign` is null. */
  foreignNotRead: boolean;
  exchange: { amount: string; currency: string } | null;
  /** The ATM fee already inside the amount of a cash withdrawal. */
  cashFeeCents: number | null;
  /** The bank names another charge in a cash row's amount, one that `cashFeeCents` doesn't have. */
  cashFeeNotRead?: boolean;
  /** The bank's own text, the basis of the fingerprint. */
  identityText: string;
  /** When the card was used, from the booking text; null when absent or unreadable. */
  purchasedAt: PurchasedAt | null;
}

export interface PendingRow {
  line: number;
  /** DD.MM.YYYY */
  authorizedOn: string;
  counterparty: string;
  amountCents: number;
  purchasedAt: PurchasedAt | null;
}

export interface ParsedStatement {
  /** The full IBAN; kept in memory and the hash only, never written out. */
  account: string;
  /** In file order. */
  booked: BankRow[];
  pending: PendingRow[];
  errors: { line: number; reason: string }[];
}

export interface BankFormat {
  /** Part of the fingerprint, e.g. "commerzbank". */
  id: string;
  /** Shown to the user, e.g. "Commerzbank CSV". */
  label: string;
  /** `firstLine` has the BOM removed. */
  detect(firstLine: string): boolean;
  parse(text: string): ParsedStatement;
}

export const FORMATS: readonly BankFormat[] = [commerzbank];

/** The one format that recognises the text; throws when none or several do. */
export function detectFormat(text: string, formats: readonly BankFormat[] = FORMATS): BankFormat {
  const firstLine = (stripBom(text).split(/\r?\n/, 1)[0] ?? "").trim();
  const hits = formats.filter((f) => f.detect(firstLine));
  if (hits.length === 1) return hits[0]!;
  throw new Error(
    hits.length === 0
      ? "Unknown statement format: the first line matches none of " + formats.map((f) => f.label).join(", ")
      : `Ambiguous statement format: ${hits.map((f) => f.label).join(", ")} all match`,
  );
}
