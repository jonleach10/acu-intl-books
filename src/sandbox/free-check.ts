// Step 7's check on free reading (docs/sandbox.md, The run): the bank line the app's findLines finds for each inbox
// document, from the document's own text, held against the row the demo data paid it with. A suggestion of another row,
// or one that reads as something else than the document says, fails the run. Nothing here is stored: the fake reader
// still fills the manifest, so what `file` files doesn't change. Pure over the text port it is given. Demo data only.

import { compareDates, formatDate, parseDate } from "../shared/dates";
import { formatMoney } from "../shared/money";
import type { MarkdownReport } from "../shared/report";
import {
  type FindLineContext,
  findLines,
  type FoundLine,
  LINE_ANSWERS,
  type LineAnswer,
} from "../shared/reading/free/find-line";
import type { BankLine } from "../shared/reading/free/line-look";
import type { ReaderPorts } from "../shared/reading/ports";
import { scanText } from "../shared/reading/read-scans";
import type { PurchasedAt } from "../tools/import-bank-statement/bank-format";
import type { ImportedRow } from "../tools/import-bank-statement/run";
import type { Manifest } from "../tools/receipts-inbox/manifest";
import { windowOf } from "../tools/receipts-inbox/match";
import type { InboxSheetRow } from "../tools/receipts-inbox/rows";
import type { DemoDocument } from "./demo-data/types";
import { documentFinder } from "./fake-reader";

/** A month tab's row to look for, with where it is. */
export type SheetLine = BankLine & { tab: string; rowIndex: number };

export interface FreeCheck {
  driveName: string;
  /** Null for a scan with no text of its own: it needs OCR, which the sandbox has none of. */
  answer: LineAnswer | null;
  /** The best line found, suggested or not. */
  best: FoundLine<SheetLine> | null;
  /** The line suggested is the document's own, another, or none is suggested. */
  suggested: "right" | "wrong" | "none";
  /** The suggestion reads as the document does, in vendor, total and date. True when there is none. */
  readsRight: boolean;
}

/** The sheet's rows as lines to look for: what the import knew of each, and when the ledger says it was bought. */
export function sheetLines(
  rows: readonly InboxSheetRow[],
  imported: readonly ImportedRow[],
  purchased: (row: InboxSheetRow) => PurchasedAt | null,
): SheetLine[] {
  return rows.flatMap((row) => {
    if (row.date === null) return [];
    const bank = imported.find((i) => i.tab === row.tab && i.rowIndex === row.rowIndex);
    return [
      {
        tab: row.tab,
        rowIndex: row.rowIndex,
        vendor: row.vendor,
        booked: row.date,
        amountCents: row.amountCents,
        // The demo bank has no payment in another currency.
        foreignCents: null,
        bought: purchased(row),
        counterparty: bank?.counterparty ?? row.vendor,
        texts: bank === undefined ? [] : [bank.details, bank.reference],
        filled: row.hasReceipt,
        ...(row.targetOnly === undefined ? {} : { targetOnly: row.targetOnly }),
      },
    ];
  });
}

/** Looks for the line of each unread document of the inbox, all in one go, as a run would. */
export async function checkFreeReading(
  manifest: Manifest,
  documents: readonly DemoDocument[],
  textLayer: ReaderPorts["textLayer"],
  lines: readonly SheetLine[],
  context: FindLineContext,
): Promise<FreeCheck[]> {
  const documentOf = documentFinder(documents);
  const unread = manifest.entries.filter((e) => e.read === null);
  const texts = await Promise.all(unread.map((entry) => scanText(entry, { textLayer, ocr: null })));
  const receipts = unread.flatMap(({ fileId }, i) => (texts[i] ? [{ id: fileId, pages: texts[i].pages }] : []));
  const found = new Map(findLines(receipts, lines, context).map((f) => [f.id, f]));
  return unread.map((entry): FreeCheck => {
    const { driveName } = entry;
    const lineFound = found.get(entry.fileId);
    if (lineFound === undefined) return { driveName, answer: null, best: null, suggested: "none", readsRight: true };
    const best = lineFound.lines[0] ?? null;
    if (lineFound.answer !== "suggested" || best === null)
      return { driveName, answer: lineFound.answer, best, suggested: "none", readsRight: true };
    const document = documentOf(entry);
    const suggested = document !== undefined && isPaidBy(document, best.line) ? "right" : "wrong";
    return { driveName, answer: "suggested", best, suggested, readsRight: readsAs(best, document) };
  });
}

/** The line is the document's payment: its vendor, its total, and the moment or the days it was paid. */
function isPaidBy({ reading, time }: DemoDocument, line: SheetLine): boolean {
  if ("unreadable" in reading || line.vendor !== reading.vendor || formatMoney(line.amountCents) !== reading.amount)
    return false;
  const date = parseDate(reading.date);
  if (line.bought !== null)
    return compareDates(line.bought.date, date) === 0 && (time === undefined || line.bought.time === time);
  const { from, to } = windowOf({ kind: reading.kind, date });
  return compareDates(line.booked, from) >= 0 && compareDates(line.booked, to) <= 0;
}

function readsAs({ reading }: FoundLine<SheetLine>, document: DemoDocument | undefined): boolean {
  const right = document?.reading;
  return (
    right !== undefined &&
    !("unreadable" in right) &&
    reading.vendor === right.vendor &&
    formatMoney(reading.amountCents) === right.amount &&
    formatDate(reading.date) === right.date
  );
}

/** A suggestion that isn't the document's: the one thing the demo's receipts may never get. */
export const isWrong = (c: FreeCheck): boolean => c.suggested === "wrong" || !c.readsRight;

/** "Finding the bank line: 27 receipts with text, 19 shown the right line, 0 a wrong one, 8 none". */
export function freeReadingLine(checks: readonly FreeCheck[]): string {
  const withText = checks.filter((c) => c.answer !== null);
  const count = (which: FreeCheck["suggested"]): number => withText.filter((c) => c.suggested === which).length;
  return `Finding the bank line: ${withText.length} receipts with text, ${count("right")} shown the right line, ${count("wrong")} a wrong one, ${count("none")} none`;
}

export function addFreeReading(report: MarkdownReport, checks: readonly FreeCheck[]): void {
  report
    .heading(2, "Finding the bank line, before the fake reader")
    .paragraph(
      "The bank line the app finds for each document from its own text, held against the row the demo data paid it with. Nothing of it is stored. Points and how each part was found are the best line's, suggested or not.",
    )
    .paragraph(`${freeReadingLine(checks)}.`)
    .table(
      ["File", "Suggested", "Reads as the document", "Points", "Amount", "Date", "Vendor", "Answer"],
      checks.map((c) => [
        c.driveName,
        c.suggested === "wrong" ? "WRONG" : c.suggested,
        c.suggested === "none" ? "-" : c.readsRight ? "yes" : "NO",
        c.best?.points ?? "-",
        c.best?.look.amount ?? "-",
        c.best?.look.date ?? "-",
        c.best?.look.vendor ?? "-",
        c.answer === null ? "No text of its own." : LINE_ANSWERS[c.answer],
      ]),
    );
}
