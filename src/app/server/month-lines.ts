// A month's bank lines, each in words with its state and which file its receipt is. The state is the needs-attention
// list's own plan's, with the stored items counted, so these lines add up to the month's counts. Pure.

import { scrubBankIds } from "../../shared/bank-ids";
import { type CellInfo, isCellEmpty, saysNotNeeded } from "../../shared/sheet-cells";
import { receiptFileId } from "../../tools/amazon-receipts/sheet-rows";
import type { LineReceipt, MonthBankLine } from "../api";
import { bankLineWords, type ItemsInput, type ItemsPlan } from "./items";
import type { MonthStatus } from "./month-status";

/** The month's bank lines in the sheet's order: an item's `line.position` counts them. */
export function monthLines(plan: ItemsPlan, month: MonthStatus, program: ItemsInput["program"]): MonthBankLine[] {
  const tab = plan.tabs.find((t) => t.title === month.tab)!;
  return month.lines.map(({ row, state }) => ({
    ...bankLineWords(tab, row, program),
    state,
    receipt: receiptOf(tab.cells[row - 1]![tab.columns.receipt]),
  }));
}

/**
 * A file's ID goes out whole or not at all: part of one opens nothing, and the scrub would now and then take a piece of a
 * real one for an IBAN. One that is a bank identifier from end to end was typed by a person, so it names no file.
 */
function receiptOf(cell: CellInfo | undefined): LineReceipt {
  const fileId = receiptFileId(cell);
  if (fileId !== null && scrubBankIds(fileId.toUpperCase()) !== "…") return { kind: "file", fileId };
  if (isCellEmpty(cell)) return { kind: "none" };
  return { kind: saysNotNeeded(cell!.text) ? "not-needed" : "other" };
}
