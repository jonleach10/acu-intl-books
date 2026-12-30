// Rows that need no receipt (bank fees, cash withdrawals, payments in, refunds) get "N/A" in Receipt and the
// reason in Details. The plan is pure and works on a tab just read; markNoReceipt reads, plans and writes
// through a narrow port. A Details text already there is never overwritten; the row is reported instead.

import type { Sheets } from "../../shared/google/sheets";
import { NO_RECEIPT, noReceiptNote } from "../../shared/no-receipt";
import { type CellInfo, type CellWrite, findHeader, isCellEmpty } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import { type ChangeKeys, NO_KEYS } from "../../shared/write-path/changes";

const COLUMNS = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"] as const;

export interface NoReceiptMark {
  tab: string;
  rowIndex: number; // 0-based
  dateText: string;
  vendor: string;
  amountText: string;
  category: string;
  reason: string;
  detailsWritten: boolean;
  /** The Details text that stopped the note, when it did. */
  detailsFound: string | null;
}

/** Pure. `cells` is the whole tab as just read. */
export function planNoReceipt(
  tab: string,
  cells: readonly (readonly CellInfo[])[],
): { writes: CellWrite[]; marks: NoReceiptMark[] } {
  const header = findHeader(
    cells.map((r) => r.map((c) => c.text)),
    COLUMNS,
  );
  const col = header.columns as Record<(typeof COLUMNS)[number], number>;

  const writes: CellWrite[] = [];
  const marks: NoReceiptMark[] = [];
  for (let rowIndex = header.rowIndex + 1; rowIndex < cells.length; rowIndex++) {
    const r = cells[rowIndex]!;
    const category = r[col.Category]?.text.trim() ?? "";
    const reason = Object.hasOwn(NO_RECEIPT, category) ? NO_RECEIPT[category]! : null;
    if (reason === null || !isCellEmpty(r[col.Receipt])) continue;

    writes.push({ row: rowIndex, col: col.Receipt, value: { kind: "text", text: "N/A" } });
    const detailsWritten = isCellEmpty(r[col.Details]);
    if (detailsWritten)
      writes.push({ row: rowIndex, col: col.Details, value: { kind: "text", text: noReceiptNote(reason) } });
    marks.push({
      tab,
      rowIndex,
      dateText: r[col.Date]?.text ?? "",
      vendor: r[col.Vendor]?.text.trim() ?? "",
      amountText: r[col.Amount]?.text ?? "",
      category,
      reason,
      detailsWritten,
      detailsFound: detailsWritten ? null : (r[col.Details]?.text.trim() ?? ""),
    });
  }
  return { writes, marks };
}

export type NoReceiptSheets = Pick<Sheets, "listTabs" | "readCells" | "writeCells">;

export interface NoReceiptOptions {
  dryRun: boolean;
  /** One Change per marked row in the log, so undo works row by row; none when not logged. */
  keys?: ChangeKeys;
  /** The command line's run lock: asked before each tab's writes. Once true, the tabs left aren't marked. */
  shouldStop?: () => boolean;
}

/** A mark's Why in the log. */
export const markWhy = noReceiptNote;

/** Reads every month tab, plans from that read and writes one batch per tab. A dry run writes nothing. */
export async function markNoReceipt(sheets: NoReceiptSheets, opts: NoReceiptOptions): Promise<NoReceiptMark[]> {
  const marks: NoReceiptMark[] = [];
  for (const tab of await monthTabs(sheets)) marks.push(...(await markNoReceiptTab(sheets, tab, opts)));
  return marks;
}

/** The finance sheet's month tabs, in the sheet's order. */
export async function monthTabs(
  sheets: Pick<NoReceiptSheets, "listTabs">,
): Promise<{ title: string; sheetId: number }[]> {
  return (await sheets.listTabs()).filter((t) => parseMonthTab(t.title));
}

/**
 * One month tab: reads it, plans from that read and writes one batch. The app's run does one tab per step.
 * A run stopped between tabs and started again re-reads each tab and writes only the cells still empty.
 */
export async function markNoReceiptTab(
  sheets: Pick<NoReceiptSheets, "readCells" | "writeCells">,
  tab: { title: string; sheetId: number },
  opts: NoReceiptOptions,
): Promise<NoReceiptMark[]> {
  const plan = planNoReceipt(tab.title, await sheets.readCells(tab.title));
  const keys = opts.keys ?? NO_KEYS;
  for (const m of plan.marks) {
    keys.assign(`${m.tab}:${m.rowIndex}`, markWhy(m.reason), { cells: [{ tab: m.tab, row: m.rowIndex }] });
  }
  if (!opts.dryRun && plan.writes.length > 0) {
    if (opts.shouldStop?.()) return [];
    await sheets.writeCells(tab.sheetId, plan.writes);
  }
  return plan.marks;
}
