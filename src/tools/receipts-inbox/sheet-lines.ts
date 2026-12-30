// The bank lines a receipt is looked for among: every line of a finance sheet's month tabs, those with a receipt too,
// with what the sheet and its import record say of each. A line is named by what stays true when rows move, and its tab
// says the year, so the lines of two years' sheets go in one list. What the bank's exports add comes later (bank-side.ts).

import { bankLineSubjects, readAmount } from "../../shared/items/bank-lines";
import type { RowSubject } from "../../shared/items/key";
import { moneyInTeller } from "../../shared/payment-side";
import type { SheetsPorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { moneyOf } from "../../shared/program-format";
import type { BankLine } from "../../shared/reading/free/line-look";
import { findHeader, HeaderNotFoundError, type TabCells } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import { LEDGER_TAB, type LedgerRow, readLedger } from "../import-bank-statement/ledger";
import { purchaseDates, rowKey } from "./purchased";
import { readInboxRows } from "./rows";

export interface SheetLine extends BankLine {
  subject: RowSubject;
  /** The Drive file its Receipt points to, when it points to one. */
  receipt: string | null;
  /**
   * It is money that came in, by the import record, its plus or its Category. The admin is asked before a receipt goes there
   * (by-hand.ts). It says nothing of whether the line is found for a receipt, as a refund's has to be: `targetOnly` does.
   */
  moneyIn?: true;
}

/** A finance sheet. */
export type LinesPort = Pick<SheetsPorts, "listTabs" | "readTabs">;

/**
 * The tool spreadsheet's import record, which has the lines of every year once it is there: the app's import adds to it
 * alone. Null while each finance sheet has its own.
 */
export type ImportRecord = TabCells["cells"] | null;

/** `tabs`: the tool spreadsheet's titles, which its reader has listed already. One request when the record is there. */
export async function readImportRecord(
  tabs: readonly string[],
  open: () => Promise<Pick<SheetsPorts, "readCells">>,
): Promise<ImportRecord> {
  return tabs.includes(LEDGER_TAB) ? (await open()).readCells(LEDGER_TAB) : null;
}

/** Every bank line of the sheet whose date and amount can be read, in the tabs' order. Two requests to Google. */
export async function readSheetLines(
  sheets: LinesPort,
  program: Program,
  record: ImportRecord = null,
): Promise<SheetLine[]> {
  const titles = (await sheets.listTabs()).map((t) => t.title);
  return linesIn(await sheets.readTabs(titles.filter(isLinesTab)), program, record);
}

/** Whether the lines are worked out from this tab: a month's, or the sheet's own import record. */
export const isLinesTab = (title: string): boolean => parseMonthTab(title) !== null || title === LEDGER_TAB;

/** The bank lines of a finance sheet's tabs read already, whatever other tabs are among them. */
export function linesIn(tabs: readonly TabCells[], program: Program, inTool: ImportRecord): SheetLine[] {
  const record = rowsOf(inTool ?? tabs.find((t) => t.title === LEDGER_TAB)?.cells ?? null);
  return tabs.filter((t) => parseMonthTab(t.title) !== null).flatMap((tab) => linesOf(tab, record, program));
}

/** The import record, which has when a card was used. Without one, or with one nobody can read, no line has that. */
function rowsOf(record: ImportRecord): readonly LedgerRow[] {
  try {
    return readLedger(record).rows;
  } catch (err) {
    if (err instanceof HeaderNotFoundError) return [];
    throw err;
  }
}

/** A card payment in another currency, as the import writes it into Details: "30.00 USD @ 1.2000". */
const FOREIGN = /^(\d+)\.(\d{2}) [A-Z]{3} @ /;

function linesOf({ title, cells }: TabCells, record: readonly LedgerRow[], program: Program): SheetLine[] {
  const rows = readInboxRows(title, cells, program.vendorName, { forTargets: true });
  const bought = purchaseDates(record, rows);
  // The import writes money in with no plus, so the row's own look can't tell all of it. The record can't tell a payment
  // from its refund on the same day: the look has to, there.
  const [byRecord, byLook] = [moneyInTeller(record), moneyInTeller([])];
  const money = moneyOf(program);
  const subjects = new Map(bankLineSubjects(title, cells, money).map((l) => [l.row - 1, l.subject]));
  const texts = cells.map((row) => row.map((c) => c.text));
  const { rowIndex: header, columns } = findHeader(texts, ["Date", "Vendor", "Amount", "Details"]);
  // The import added this column later, so a tab made before has none.
  const reference = texts[header]!.findIndex((name) => name.trim().toLowerCase() === "reference");

  return rows.flatMap((row): SheetLine[] => {
    const subject = subjects.get(row.rowIndex) ?? null;
    if (subject === null || subject.cents === 0) return [];
    const at = (col: number): string => texts[row.rowIndex]![col] ?? "";
    const details = at(columns.Details!);
    const foreign = FOREIGN.exec(details);
    const { vendor, category } = row;
    const showsIn = readAmount(cells[row.rowIndex]![columns.Amount!], money)?.moneyIn === true;
    const sided = { tab: title, date: subject.date, amountCents: subject.cents, vendor, category, showsIn };
    const isMoneyIn = byRecord(sided) ?? byLook(sided) ?? false;
    return [
      {
        subject,
        vendor: row.vendor,
        booked: subject.date,
        amountCents: subject.cents,
        foreignCents: foreign && Number(foreign[1]! + foreign[2]!),
        bought: bought.get(rowKey(row)) ?? null,
        counterparty: row.vendor,
        // An exchange rate has as many digits as a reference number, and is none.
        texts: [foreign ? "" : details, at(reference)],
        // The admin's filing replaces an old N/A, so a receipt is found for such a line as for an open one.
        filled: row.hasReceipt && !row.oldMark,
        receipt: row.receiptFileId,
        ...(row.targetOnly === undefined ? {} : { targetOnly: row.targetOnly }),
        ...(isMoneyIn ? { moneyIn: true } : {}),
      },
    ];
  });
}
