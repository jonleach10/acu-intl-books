// Pure: the two tie-breaks for receipts matchReceipts left between rows, for autoFile. They need the
// Import ledger's purchase dates (purchased.ts), which are only read. breakByPurchaseDate takes the one
// row of the receipt's vendor bought on the receipt's date; linkTwins pairs as many receipts as rows of one
// vendor, amount and day, one to one. A tie's file is any `{ id, name }`, and its rows are
// any InboxRow, so each caller gets back its own types in `link`.

import { compareDates, formatDate } from "../../shared/dates";
import { comparableName } from "../amazon-receipts/naming";
import type { AliasTable } from "../import-bank-statement/aliases";
import type { PurchasedAt } from "../import-bank-statement/bank-format";
import { type InboxRow, type ReadReceipt, vendorsAgree } from "./match";
import { rowKey } from "./purchased";

/** A file a tie is about: its Drive ID and name. */
export interface TieFile {
  id: string;
  name: string;
}

/** A receipt left between rows (matchReceipts' `ambiguous`). */
export interface Tie<F extends TieFile = TieFile, R extends InboxRow = InboxRow> {
  file: F;
  receipt: ReadReceipt;
  /** Read from its manifest reading, or from its standard file name. */
  source: "manifest" | "name";
  candidates: R[];
}

/**
 * Whether a receipt's vendor and a row's agree: vendorsAgree unless the caller gives another. autoFile
 * passes the stricter vendorsAgreeByWords, so a short row vendor inside the receipt's ("T&E" in "Café Muster")
 * never files by these rules.
 */
export type VendorTest = (receiptVendor: string, rowVendor: string, aliases: AliasTable) => boolean;

/** How a tie-break placed a file, and the row's purchase date and time when the ledger gave one. */
export type TieLink<F extends TieFile = TieFile, R extends InboxRow = InboxRow> = (
  file: F,
  row: R,
  how: "purchase-date" | "twin",
  source: "manifest" | "name",
  purchased?: PurchasedAt,
) => void;

/**
 * A receipt read from the manifest keeps the rows whose vendor agrees with it, then only those the card was
 * used on the receipt's date. Exactly one left, and no other file taking or picking it: it links. No row's
 * vendor agreeing, or one of those rows with no purchase date, leaves the tie to a person. A name-read file
 * is skipped, as a filed scan's name carries its row's bank date, not the receipt's.
 */
export function breakByPurchaseDate<F extends TieFile, R extends InboxRow>(
  ties: readonly Tie<F, R>[],
  purchasedOf: (r: R) => PurchasedAt | null,
  taken: ReadonlySet<R>,
  aliases: AliasTable,
  link: TieLink<F, R>,
  agree: VendorTest = vendorsAgree,
): void {
  const picks = new Map<R, Tie<F, R>[]>();
  for (const t of ties) {
    if (t.source !== "manifest") continue;
    const agreeing = t.candidates.filter((r) => agree(t.receipt.vendor, r.vendor, aliases));
    // A row with no purchase date (a clash, a blank Purchased, no ledger row) may have been bought that day.
    if (agreeing.some((r) => purchasedOf(r) === null)) continue;
    const same = agreeing.filter((r) => compareDates(purchasedOf(r)!.date, t.receipt.date) === 0);
    if (same.length !== 1 || taken.has(same[0]!)) continue;
    picks.set(same[0]!, [...(picks.get(same[0]!) ?? []), t]);
  }
  for (const [row, [t, ...more]] of picks)
    if (more.length === 0) link(t!.file, row, "purchase-date", t!.source, purchasedOf(row)!);
}

/**
 * Twins: receipts of one date left between the same free rows, where the rows share a vendor (the receipt's),
 * the amount and a day (the bank's purchase date, or the booking date when no row has one), and there are as
 * many receipts as rows. They link one to one, rows in sheet order to files in Drive name order: the claim
 * is the same whichever way round. A manifest receipt drops rows bought on another day. The booking date
 * stands in only for rows whose Purchased is blank or missing: a row whose ledger rows clash on Purchased
 * was bought on another day than a row booked with it, so it leaves them all to a person, as do an uneven
 * count and any other file still waiting on one of the rows.
 */
export function linkTwins<F extends TieFile, R extends InboxRow>(p: {
  ties: readonly Tie<F, R>[];
  /** Every file still left to a person, for any reason: none of them may want one of the twins' rows. */
  waiting: readonly { file: F; candidates: readonly R[] }[];
  purchasedOf: (r: R) => PurchasedAt | null;
  clashed: (r: R) => boolean;
  taken: ReadonlySet<R>;
  aliases: AliasTable;
  sheetOrder: ReadonlyMap<R, number>;
  link: TieLink<F, R>;
  /** vendorsAgree when not given. */
  agree?: VendorTest;
}): void {
  const agree = p.agree ?? vendorsAgree;
  const groups = new Map<string, { rows: R[]; members: Tie<F, R>[] }>();
  for (const t of p.ties) {
    const rows = t.candidates
      .filter((r) => !p.taken.has(r) && agree(t.receipt.vendor, r.vendor, p.aliases))
      .filter((r) => {
        const bought = t.source === "manifest" ? p.purchasedOf(r) : null;
        return bought === null || compareDates(bought.date, t.receipt.date) === 0;
      })
      .sort((a, b) => p.sheetOrder.get(a)! - p.sheetOrder.get(b)!);
    if (rows.length < 2 || rows.some(p.clashed) || !oneDay(rows, p.purchasedOf)) continue;
    if (new Set(rows.map((r) => r.vendor.toLowerCase())).size !== 1) continue;
    const key = [formatDate(t.receipt.date), ...rows.map(rowKey)].join("\u0001");
    const group = groups.get(key) ?? { rows, members: [] };
    group.members.push(t);
    groups.set(key, group);
  }

  const pairs: [Tie<F, R>, R][] = [];
  for (const { rows, members } of groups.values()) {
    if (members.length !== rows.length) continue;
    const own = new Set(members.map((m) => m.file));
    if (p.waiting.some((d) => !own.has(d.file) && d.candidates.some((r) => rows.includes(r)))) continue;
    [...members].sort((a, b) => byDriveName(a.file, b.file)).forEach((t, i) => pairs.push([t, rows[i]!]));
  }
  for (const [t, row] of pairs) p.link(t.file, row, "twin", t.source, p.purchasedOf(row) ?? undefined);
}

/** One day for all rows: every row's purchase date the same, or no row with one and every booking date the same. */
export function oneDay<R extends InboxRow>(rows: readonly R[], purchasedOf: (r: R) => PurchasedAt | null): boolean {
  const bought = rows.map(purchasedOf);
  if (bought.every((b) => b !== null)) return new Set(bought.map((b) => formatDate(b!.date))).size === 1;
  return bought.every((b) => b === null) && new Set(rows.map((r) => formatDate(r.date))).size === 1;
}

/** Drive name order: the plain (unsuffixed) name first, then by name. */
function byDriveName(a: TieFile, b: TieFile): number {
  const rank = (f: TieFile) => (comparableName(f.name) === f.name ? 0 : 1);
  return rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}
