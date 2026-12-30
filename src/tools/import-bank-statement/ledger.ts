// The hidden "Import ledger" tab: one row per imported sheet row, append-only. It makes the import
// repeatable (overlapping exports import only the new rows) and holds the import start date and the
// account. Pure: diffing and cell building; the reader is shared/import-record.ts, and run.ts does the I/O.

import { createHash } from "node:crypto";
import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { maskAccount } from "../../shared/bank-ids";
import { compareDates, formatDate, type CalendarDate } from "../../shared/dates";
import { LEDGER_HEADER, LEDGER_TAB, type Ledger, type LedgerRow, readLedger } from "../../shared/import-record";
import type { BankRow } from "./bank-format";

export { LEDGER_HEADER, LEDGER_TAB, type Ledger, type LedgerRow, readLedger };

/**
 * sha256(format | account | DD.MM.YYYY | amount in cents | booking text without whitespace), as hex.
 * The full IBAN goes into the hash so two accounts never collide, but only the hash is stored.
 */
export function fingerprint(formatId: string, account: string, row: BankRow): string {
  const identity = row.identityText.replace(/\s+/g, "");
  const text = [formatId, account, formatDate(row.bookingDate), row.amountCents, identity].join("|");
  return createHash("sha256").update(text).digest("hex");
}

/** Why the ledger lets no import go on: the sentence, and which refusal it is. */
export interface LedgerStop {
  fatal: string;
  refusal: "no-record" | "start-not-needed" | "record-unreadable" | "other-account";
}

/** Why the run may not go on, else null. */
export function ledgerStop(ledger: Ledger, opts: { start: CalendarDate | null; account: string }): LedgerStop | null {
  if (!ledger.exists) {
    return opts.start
      ? null
      : {
          fatal: "First import into this sheet: it needs a start date, the day after the last hand-entered booking.",
          refusal: "no-record",
        };
  }
  if (opts.start) {
    return {
      fatal: `A start date is only for the first import; the ledger already starts on ${ledger.start ? formatDate(ledger.start) : "an unreadable date"}. To move it, edit B1 of the ${LEDGER_TAB} tab by hand.`,
      refusal: "start-not-needed",
    };
  }
  if (!ledger.start) {
    return { fatal: `The ${LEDGER_TAB} tab has no readable start date in B1.`, refusal: "record-unreadable" };
  }
  if (!ledger.accountTail) return { fatal: `The ${LEDGER_TAB} tab has no account in B2.`, refusal: "record-unreadable" };
  if (ledger.accountTail !== opts.account.slice(-4)) {
    return {
      fatal: `This file is for account ${maskAccount(opts.account)}, the sheet imports …${ledger.accountTail}.`,
      refusal: "other-account",
    };
  }
  return null;
}

/** `ledgerStop`'s sentence alone. */
export function checkLedgerPreconditions(
  ledger: Ledger,
  opts: { start: CalendarDate | null; account: string },
): string | null {
  return ledgerStop(ledger, opts)?.fatal ?? null;
}

export interface LedgerDiff {
  /** Rows to write, with their fingerprints, in file order. */
  toImport: { row: BankRow; fingerprint: string }[];
  alreadyImported: BankRow[];
  beforeStart: BankRow[];
  /** Notes that are not errors, such as the ledger holding more copies than the file. */
  info: string[];
}

/**
 * Drops rows booked before the start date, then imports `max(0, in file − in ledger)` rows of each
 * fingerprint. Identical rows are interchangeable; the oldest (last in the file) count as covered.
 */
export function diffAgainstLedger(
  rows: readonly BankRow[],
  ledger: Ledger,
  start: CalendarDate,
  fingerprintOf: (row: BankRow) => string,
): LedgerDiff {
  const diff: LedgerDiff = { toImport: [], alreadyImported: [], beforeStart: [], info: [] };
  const inLedger = new Map<string, number>();
  for (const r of ledger.rows) inLedger.set(r.fingerprint, (inLedger.get(r.fingerprint) ?? 0) + 1);

  const groups = new Map<string, BankRow[]>();
  for (const row of rows) {
    if (compareDates(row.bookingDate, start) < 0) {
      diff.beforeStart.push(row);
      continue;
    }
    const fp = fingerprintOf(row);
    const group = groups.get(fp);
    if (group) group.push(row);
    else groups.set(fp, [row]);
  }

  for (const [fp, group] of groups) {
    const covered = inLedger.get(fp) ?? 0;
    const extra = Math.max(0, group.length - covered);
    group.forEach((row, i) => {
      if (i < extra) diff.toImport.push({ row, fingerprint: fp });
      else diff.alreadyImported.push(row);
    });
    if (group.length < covered) {
      diff.info.push(
        `${formatDate(group[0]!.bookingDate)}, line ${group[0]!.line}: the ledger holds ${covered} rows like this one, the file ${group.length}.`,
      );
    }
  }
  diff.toImport.sort((a, b) => a.row.fileIndex - b.row.fileIndex);
  return diff;
}

export interface LedgerEntry {
  fingerprint: string;
  row: BankRow;
  vendor: string;
  tab: string;
  importedAt: Date;
  /** The file name with the IBAN masked. */
  source: string;
}

/** The cells of one appended ledger row. Text is written as strings so hashes are never read as numbers. */
export function ledgerRowCells(entry: LedgerEntry): sheets_v4.Schema$CellData[] {
  const { row } = entry;
  const purchased = row.purchasedAt ? `${formatDate(row.purchasedAt.date)} ${row.purchasedAt.time}` : "";
  const text = (s: string): sheets_v4.Schema$CellData => (s === "" ? {} : { userEnteredValue: { stringValue: s } });
  return [
    text(entry.fingerprint),
    text(formatDate(row.bookingDate)),
    { userEnteredValue: { numberValue: row.amountCents / 100 } },
    text(entry.vendor),
    text(entry.tab),
    text(entry.importedAt.toISOString()),
    text(entry.source),
    text(purchased),
  ];
}

/** Rows 1 to 4 of a new ledger tab: start date, masked account, a blank row, the header. */
export function ledgerCreationRows(start: CalendarDate, account: string): sheets_v4.Schema$RowData[] {
  const text = (s: string): sheets_v4.Schema$CellData => ({ userEnteredValue: { stringValue: s } });
  return [
    { values: [text("Imports start"), text(formatDate(start))] },
    { values: [text("Account"), text(maskAccount(account))] },
    { values: [] },
    { values: LEDGER_HEADER.map(text) },
  ];
}
