// "Files to": the line every filing the admin starts shows before it writes, naming the bank line
// the receipt goes on by vendor, date, amount and month, never a row number. Pure. The words are
// `rowWords`'s, called, never copied, so Pick a Row's choices and this line always name a row the same way.

import { rowWords, type ShowFormat } from "./no-row/rows";
import type { InboxSheetRow } from "../tools/receipts-inbox/rows";

/** "Files to: Example Vendor, 01.10.2026, €12.34, October": the program's date and money, the tab's month by name. */
export function filesTo(row: InboxSheetRow, program: ShowFormat): string {
  const w = rowWords(row, program);
  return `Files to: ${w.vendor}, ${w.date}, ${w.amount}, ${w.month}`;
}
