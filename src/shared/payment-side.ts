// Whether a bank line is a payment in or a payment out. A month tab holds both as positive amounts, so the import record,
// which keeps the bank's sign, says it. A line with no record there goes by the "+" before its amount, else by its
// Category. When none of them says, or the record's lines disagree, nobody knows, and nothing may be offered or filled.
//
// The record is in the tool spreadsheet once it was copied there, for every year, and in the finance sheet before that.
// The app, fill-categories and gap-export all ask here, so they can't tell a line two ways.

import type { Sheets } from "./google/sheets";
import { LEDGER_TAB, readLedger } from "./import-record";
import { type JoinedRow, type LedgerEntry, ledgerSigns } from "./reimbursements/credits";
import { sameName } from "./rules/match";
import type { CategoryEntry } from "./settings";
import { type CellInfo, HeaderNotFoundError } from "./sheet-cells";

/** A line of the import record. */
export type RecordLine = LedgerEntry;

/** A bank line as its side is told: its amount is positive, and `showsIn` is what its look says. */
export interface SidedLine extends JoinedRow {
  showsIn: boolean;
  category: string;
}

/** True for a payment in, false for one out, null when nobody can say. */
export type TellMoneyIn = (line: SidedLine) => boolean | null;

export function hasRecord(tabs: readonly { title: string }[]): boolean {
  return tabs.some((t) => t.title === LEDGER_TAB);
}

/** The record's lines from its tab's cells. None when its columns aren't there: the import refuses it then, and says so. */
export function recordLines(cells: readonly (readonly CellInfo[])[]): RecordLine[] {
  try {
    return readLedger(cells).rows;
  } catch (err) {
    if (err instanceof HeaderNotFoundError) return [];
    throw err;
  }
}

/**
 * The record's lines for a command-line run, in one read: the tool spreadsheet's when it is there, else the finance
 * sheet's, whose tabs the caller has listed. Null when neither has one, "unreadable" when its columns aren't all there:
 * the run says which, since either way it can tell far fewer lines.
 */
export async function readRecord(
  sheets: Pick<Sheets, "readCells">,
  tabs: readonly { title: string }[],
  openTool?: OpenTool,
): Promise<RecordLine[] | "unreadable" | null> {
  const tool = await openTool?.();
  const from = tool && hasRecord(await tool.listTabs()) ? tool : hasRecord(tabs) ? sheets : null;
  if (from === null) return null;
  const cells = await from.readCells(LEDGER_TAB);
  try {
    return readLedger(cells).rows;
  } catch (err) {
    if (err instanceof HeaderNotFoundError) return "unreadable";
    throw err;
  }
}

/** Opens the tool spreadsheet, for a program that has one. Only read. */
export type OpenTool = () => Promise<Pick<Sheets, "listTabs" | "readCells">>;

/** The Categories that are always for payments in, as mark-no-receipt knows them. */
const ALWAYS_IN = ["payment", "refund"];

/** `categories`: the Categories tab's, when the caller has read it. */
export function moneyInTeller(
  record: readonly RecordLine[],
  categories: readonly Pick<CategoryEntry, "name" | "usedFor">[] = [],
): TellMoneyIn {
  const signOf = ledgerSigns(record);
  return (line) => {
    const sign = signOf(line);
    if (sign !== null) return sign === "split" ? null : sign === "credit";
    if (line.showsIn || ALWAYS_IN.some((c) => sameName(c, line.category))) return true;
    const use = categories.find((c) => sameName(c.name, line.category))?.usedFor;
    return use === undefined || use === "both" ? null : use === "credit";
  };
}

export { LEDGER_TAB as RECORD_TAB };
