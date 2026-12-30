// Which years a bank file's lines are booked in. There is one finance sheet a year, and a file that overlaps the year
// end has lines for two of them. Pure.

import type { Program } from "../../shared/program";
import { type BankRow, detectFormat, FORMATS } from "./bank-format";
import { diffAgainstLedger, fingerprint, type Ledger } from "./ledger";

/** A year, and how many lines are booked in it. */
export interface BookedYear {
  year: number;
  lines: number;
}

/**
 * The years with a booked line, oldest first. It takes a file's booked lines (`ParsedStatement.booked`): a pending
 * line has no booking date, so no year yet. A card used in December and booked in January is a January line.
 */
export function importYears(booked: readonly Pick<BankRow, "bookingDate">[]): BookedYear[] {
  const lines = new Map<number, number>();
  for (const { bookingDate } of booked) lines.set(bookingDate.year, (lines.get(bookingDate.year) ?? 0) + 1);
  return [...lines].map(([year, count]) => ({ year, lines: count })).sort((a, b) => a.year - b.year);
}

/**
 * What the import record says of a file's booked lines whose year has no open finance sheet: no sheet can be asked. The
 * file and the record must be ones an import has gone by already, so both can be read and are for one account.
 */
export function againstRecord(
  text: string,
  { program, record, open }: { program: Pick<Program, "bankFormat">; record: Ledger; open: ReadonlySet<number> },
): { new: BookedYear[]; alreadyIn: number; beforeStart: number } {
  const format = detectFormat(
    text,
    FORMATS.filter((f) => f.id === program.bankFormat),
  );
  const { booked, account } = format.parse(text);
  const { toImport, alreadyImported, beforeStart } = diffAgainstLedger(
    booked.filter((r) => !open.has(r.bookingDate.year)),
    record,
    record.start!,
    (row) => fingerprint(format.id, account, row),
  );
  return {
    new: importYears(toImport.map((l) => l.row)),
    alreadyIn: alreadyImported.length,
    beforeStart: beforeStart.length,
  };
}
