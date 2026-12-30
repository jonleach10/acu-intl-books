// Writes receipts into the sheet: a Drive file chip in Receipt, an optional Category (House Items for
// Amazon) in an empty Category, and an optional note in an empty Details (or, with appendNote, after the
// Details text already there). Shared by amazon-receipts and
// receipts-inbox. Every tab is re-read first and every row re-checked against what the
// matcher saw, so a row moved or filled by hand in the meantime is skipped, never overwritten.
// Planning and checking are pure; writeSheetUpdates does the reading and writing through a narrow port.

import { compareDates, fromSheetsSerial, tryParseDate } from "../../shared/dates";
import { describeApiError } from "../../shared/google-errors";
import type { Sheets } from "../../shared/google/sheets";
import { type CellInfo, type CellWrite, findHeader, isCellEmpty } from "../../shared/sheet-cells";
import { moneyInCents, tryParseMoney } from "../../shared/money";
import { columnLetter } from "../migrate-monthly-tabs/issues";
import type { SheetRow } from "./match";
import { referenceOrder } from "./sheet-rows";
import type { ReceiptFile } from "./upload";

export const HOUSE_ITEMS = "House Items";

const COLUMNS = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"] as const;

/** The fields of a sheet row that planning reads; both the Amazon and the receipts-inbox rows have them. */
export type WriteRow = Pick<SheetRow, "tab" | "rowIndex" | "date" | "amountCents" | "category" | "hasReceipt">;

export interface RowToWrite {
  row: WriteRow;
  /** The Vendor text the row must still show. */
  vendor: string;
  /** Written to an empty Category (House Items for Amazon); null leaves Category alone. */
  category: string | null;
  file: ReceiptFile;
  note: string | null; // from detailsNote(); null for ordinary rows
  /**
   * The note goes after any Details text already there ("<text>; <note>"), and is not added again when
   * Details already has it. Without it a note is written only into an empty Details.
   */
  appendNote?: boolean;
  /** For a receipt chosen for the row some time ago. Without it the row is told by its Vendor, Amount and Date alone. */
  rowName?: RowName;
}

/**
 * What tells a row from the others of its tab beside its Vendor, Amount and Date, so a receipt chosen a while ago goes
 * on the row it was chosen for or on none. A row's number doesn't: a row added above, or a sort, gives it to another.
 */
export interface RowName {
  /** The Amazon order its Reference shows; null when it shows none. */
  orderId: string | null;
  /**
   * How many rows of the choice on this tab show this date, amount and order, this one included. When the tab has
   * more or fewer, nothing says which are the choice's, and none is written.
   */
  alike: number;
  /** How many rows of the choice on this tab get this file. Once as many have it, wherever they are, none gets it again. */
  sharing: number;
}

/**
 * The Details text with `note` added after it, or null when it already has the note. The text a person typed is kept
 * whole at the start (only trailing space goes), so the write path takes it as text added after theirs.
 */
export function appendedDetails(existing: string, note: string): string | null {
  const text = existing.trimEnd();
  if (text.trim() === "") return note;
  if (text.toLowerCase().includes(note.toLowerCase())) return null;
  return `${text}; ${note}`;
}

type Filled = {
  status: "filled";
  row: WriteRow;
  file: ReceiptFile;
  receipt: "chip" | "hyperlink";
  category: string | null; // the text written when categorySet
  categorySet: boolean;
  noteSet: string | null;
  noteNotWritten: { note: string; found: string } | null; // note wanted, Details already filled
  notLanded?: true; // the check after writing found no receipt in the cell; it is in the problems too
};

/** Why a row was left as it was. `rows-alike` comes only with a `rowName`. */
export type SkipReason = "receipt-filled" | "row-changed" | "rows-alike" | "tab-missing";

export type RowOutcome =
  | Filled
  | {
      status: "skipped";
      row: WriteRow;
      file: ReceiptFile;
      reason: SkipReason;
      found: string; // what the cell or row shows now, for the report
    }
  | { status: "not-reached"; row: WriteRow; file: ReceiptFile }; // the run was told to stop before this row's tab

export interface SheetWriteResult {
  dryRun: boolean;
  outcomes: RowOutcome[]; // one per input, in input order
  problems: string[]; // failures from the check after writing, e.g. "(7) July 2026 F14: expected chip for <id>"
}

/** The plain view URL; not webViewLink, which carries ?usp=drivesdk. */
export function driveFileUrl(fileId: string): string {
  return `https://drive.google.com/file/d/${fileId}/view`;
}

/**
 * The Details note for a receipt, or null when the row needs none. `shared.charges` counts charge rows only.
 * `items` is the short items note (invoices/items.ts itemsNote); it comes last. Like every note it is
 * written only into an empty Details.
 */
export function detailsNote(c: {
  flag: null | "no-seller-invoice" | "refund-fallback";
  shared: { charges: number; orderId: string } | null;
  items?: string | null;
}): string | null {
  const notes: string[] = [];
  if (c.flag === "refund-fallback") notes.push("Refund – original invoice attached");
  else {
    if (c.flag === "no-seller-invoice") notes.push("No seller invoice – Amazon order summary attached");
    if (c.shared && c.shared.charges >= 2) notes.push(`1 invoice covers ${c.shared.charges} charges · order ${c.shared.orderId}`);
  }
  if (c.items) notes.push(c.items);
  return notes.length > 0 ? notes.join("; ") : null;
}

function isRefundText(category: string): boolean {
  return category.trim().toLowerCase() === "refund";
}

function headerOf(cells: readonly (readonly CellInfo[])[]) {
  return findHeader(
    cells.map((r) => r.map((c) => c.text)),
    COLUMNS,
  );
}

/** What a cell shows, falling back to its link or chip when it has no text. */
function shown(cell: CellInfo | undefined): string {
  return cell?.text.trim() || cell?.links[0] || cell?.chipUris[0] || "";
}

/** Whether the cell has a chip or a link to the Drive file. */
function linksTo(cell: CellInfo | undefined, fileId: string): boolean {
  return [...(cell?.chipUris ?? []), ...(cell?.links ?? [])].some((uri) => uri.includes(fileId));
}

function orderWords(orderId: string | null): string {
  return orderId === null ? "no order" : `order ${orderId}`;
}

function dateMatches(cell: CellInfo | undefined, expected: WriteRow["date"]): boolean {
  if (!cell || !expected) return false;
  const date = tryParseDate(cell.text) ?? (cell.numberValue !== null ? fromSheetsSerial(cell.numberValue) : null);
  return date !== null && compareDates(date, expected) === 0;
}

/** Pure. `cells` is the whole tab, just re-read. Finds the header itself with findHeader. */
export function planTabWrites(
  rows: readonly RowToWrite[],
  cells: readonly (readonly CellInfo[])[],
  receiptStyle: "chip" | "hyperlink",
): { writes: CellWrite[]; outcomes: RowOutcome[] } {
  const header = headerOf(cells);
  const col = header.columns as Record<(typeof COLUMNS)[number], number>;
  // Optional: a tab made before the import has no Reference, so its rows show no order.
  const reference = cells[header.rowIndex]!.findIndex((c) => c.text.trim().toLowerCase() === "reference");
  const orderOn = (of: readonly CellInfo[]): string | null => referenceOrder(of[reference]);
  /** The numbers, as the sheet shows them, of the rows under the header that pass. */
  const rowsWhere = (passes: (of: readonly CellInfo[]) => boolean): number[] =>
    cells.flatMap((of, i) => (i > header.rowIndex && passes(of) ? [i + 1] : []));

  const seen = new Set<string>();
  for (const { row, note } of rows) {
    const key = `${row.tab}\u0000${row.rowIndex}`;
    if (row.hasReceipt) throw new Error(`${describe(row)} already has a receipt`);
    if (seen.has(key)) throw new Error(`${describe(row)} is in the write list twice`);
    if (note === "") throw new Error(`${describe(row)} has an empty note; pass null for no note`);
    seen.add(key);
  }

  const writes: CellWrite[] = [];
  const outcomes = rows.map(({ row, vendor, category, file, note, appendNote, rowName }): RowOutcome => {
    const skip = (reason: SkipReason, found: string): RowOutcome => ({ status: "skipped", row, file, reason, found });
    const cellsOfRow = row.rowIndex > header.rowIndex ? cells[row.rowIndex] : undefined;

    /** Both a refund, or neither. */
    const sameKind = (of: readonly CellInfo[]): boolean =>
      isRefundText(of[col.Category]?.text ?? "") === isRefundText(row.category);
    const isRow = (of: readonly CellInfo[]): boolean => {
      const amountCell = of[col.Amount];
      const amountText = amountCell?.text ?? "";
      return (
        of[col.Vendor]?.text.trim() === vendor &&
        (tryParseMoney(amountText) ?? moneyInCents(amountText, amountCell?.numberValue ?? null)) === row.amountCents &&
        dateMatches(of[col.Date], row.date) &&
        sameKind(of) &&
        (rowName === undefined || orderOn(of) === rowName.orderId)
      );
    };
    // Before the row itself: the file can be on the choice's row while another row has its number. A refund with no
    // credit note holds the purchase's invoice too, and that row is not one the choice fills.
    const holding =
      rowName && file.id !== "" ? rowsWhere((r) => linksTo(r[col.Receipt], file.id) && sameKind(r)) : [];
    if (rowName && holding.length >= rowName.sharing) return skip("receipt-filled", `this file, on row ${holding.join(", ")}`);

    if (!cellsOfRow || !isRow(cellsOfRow)) {
      const found = cellsOfRow ? COLUMNS.slice(0, 3).map((name) => `${name} "${cellsOfRow[col[name]]?.text ?? ""}"`).join(", ") : "no such row";
      return skip("row-changed", cellsOfRow && rowName ? `${found}, ${orderWords(orderOn(cellsOfRow))}` : found);
    }

    const receiptCell = cellsOfRow[col.Receipt];
    if (!isCellEmpty(receiptCell)) return skip("receipt-filled", shown(receiptCell));

    const alike = rowName ? rowsWhere(isRow).length : 1;
    if (rowName && alike !== rowName.alike) {
      const words = `${alike} ${alike === 1 ? "row" : "rows"} with this date, amount and ${orderWords(rowName.orderId)}`;
      return skip("rows-alike", `${words}, where the choice has ${rowName.alike}`);
    }

    const rowWrites: CellWrite[] = [
      {
        row: row.rowIndex,
        col: col.Receipt,
        value:
          receiptStyle === "chip"
            ? { kind: "fileChip", uri: driveFileUrl(file.id) }
            : { kind: "hyperlink", url: driveFileUrl(file.id), label: file.name },
      },
    ];

    // A refund is only ever marked through Category, so an empty Category is never a refund; the
    // refund test is a guard.
    const categorySet = category !== null && isCellEmpty(cellsOfRow[col.Category]) && !isRefundText(row.category);
    if (categorySet) rowWrites.push({ row: row.rowIndex, col: col.Category, value: { kind: "text", text: category } });

    const detailsCell = cellsOfRow[col.Details];
    const noteFits = note !== null && isCellEmpty(detailsCell);
    // With appendNote the whole new Details text, or null when it already has the note.
    const appended = appendNote && note !== null ? appendedDetails(detailsCell?.text ?? "", note) : null;
    const detailsText = appendNote ? appended : noteFits ? note : null;
    if (detailsText !== null) rowWrites.push({ row: row.rowIndex, col: col.Details, value: { kind: "text", text: detailsText } });

    writes.push(...rowWrites);
    return {
      status: "filled",
      row,
      file,
      receipt: receiptStyle,
      category,
      categorySet,
      noteSet: detailsText,
      noteNotWritten: note !== null && !noteFits && !appendNote ? { note, found: shown(detailsCell) } : null,
    };
  });

  // Stable, so Receipt, Category, Details stay in that order within a row.
  return { writes: writes.sort((a, b) => a.row - b.row), outcomes };
}

/** Pure. Checks the tab after writing. Returns the filled outcomes whose receipt did not land, and other problems. */
export function checkTabWrites(
  outcomes: readonly RowOutcome[],
  after: readonly (readonly CellInfo[])[],
): { missingReceipts: RowOutcome[]; problems: string[] } {
  const col = headerOf(after).columns as Record<(typeof COLUMNS)[number], number>;
  const missingReceipts: RowOutcome[] = [];
  const problems: string[] = [];

  for (const outcome of outcomes) {
    if (outcome.status !== "filled") continue;
    const { row, file } = outcome;
    const at = (column: number) => `${row.tab} ${columnLetter(column)}${row.rowIndex + 1}`;
    const cellAt = (column: number) => after[row.rowIndex]?.[column];

    const receipt = cellAt(col.Receipt);
    const uris = (outcome.receipt === "chip" ? receipt?.chipUris : receipt?.links) ?? [];
    if (!uris.some((u) => u.includes(file.id))) missingReceipts.push(outcome);

    const expectText = (column: number, expected: string) => {
      const text = cellAt(column)?.text ?? "";
      if (text !== expected) problems.push(`${at(column)}: expected "${expected}", found "${text}"`);
    };
    if (outcome.categorySet) expectText(col.Category, outcome.category!);
    if (outcome.noteSet !== null) expectText(col.Details, outcome.noteSet);
  }
  return { missingReceipts, problems };
}

export type SheetsPort = Pick<Sheets, "listTabs" | "readCells" | "writeCells">;

/**
 * Re-reads each tab, plans, writes the tab's cells, then re-reads to check. `file.id` may be "" in a dry
 * run. `log` (console.warn by default) says why a chip write was refused.
 *
 * `shouldStop`, the run lock's, is asked before each tab is written, and before each chip that goes on its own. Once
 * true, only the rows whose file this run has uploaded (`uploaded`, by file ID) are still written, so no upload is left
 * without its row, and those with a cell in already. The others come back `not-reached`.
 */
export async function writeSheetUpdates(
  sheets: SheetsPort,
  rows: readonly RowToWrite[],
  opts: {
    dryRun: boolean;
    log?: (line: string) => void;
    shouldStop?: (() => boolean) | undefined;
    uploaded?: ReadonlySet<string>;
  },
): Promise<SheetWriteResult> {
  const log = opts.log ?? ((line: string) => console.warn(line));
  const tabs = await sheets.listTabs();
  const outcomes: RowOutcome[] = new Array(rows.length);
  const problems: string[] = [];

  // Tabs in the order they first appear, each with the input positions of its rows.
  const byTab = new Map<string, number[]>();
  rows.forEach(({ row }, i) => byTab.set(row.tab, [...(byTab.get(row.tab) ?? []), i]));

  for (const [title, all] of byTab) {
    let positions = all;
    if (opts.shouldStop?.()) {
      positions = all.filter((i) => opts.uploaded?.has(rows[i]!.file.id));
      for (const i of all) outcomes[i] = { status: "not-reached", row: rows[i]!.row, file: rows[i]!.file };
      if (positions.length === 0) continue;
    }
    const tabRows = positions.map((i) => rows[i]!);
    const tab = tabs.find((t) => t.title === title);
    if (!tab) {
      positions.forEach((i, n) => {
        const { row, file } = tabRows[n]!;
        outcomes[i] = { status: "skipped", row, file, reason: "tab-missing", found: `no tab named "${title}"` };
      });
      continue;
    }

    const cells = await sheets.readCells(title);
    let plan = planTabWrites(tabRows, cells, "chip");

    if (!opts.dryRun && plan.writes.length > 0) {
      try {
        await sheets.writeCells(tab.sheetId, plan.writes);
      } catch (err) {
        // Only a 400 on chips falls back: every write again, each chip on its own, so one refused chip
        // costs only its own cell. Rewriting cells an earlier batch already wrote is harmless.
        const chips = plan.writes.filter((w) => w.value.kind === "fileChip");
        if (!isBadRequest(err) || chips.length === 0) throw err;
        log(`${title}: the batch of ${chips.length} chips was refused (${describeApiError(err)}); writing each chip on its own`);

        // Told to stop: the rows with nothing in yet are left. The batches before the refused one are in, so look.
        const notBegun = async (begun: ReadonlySet<number>): Promise<Set<number>> => {
          const { missingReceipts } = checkTabWrites(plan.outcomes, await sheets.readCells(title));
          const rowsLeft = missingReceipts.filter((o) => !begun.has(o.row.rowIndex) && !opts.uploaded?.has(o.file.id));
          return new Set(rowsLeft.map((o) => o.row.rowIndex));
        };
        let left = opts.shouldStop?.() ? await notBegun(new Set()) : null;
        const others = plan.writes.filter((w) => w.value.kind !== "fileChip" && !left?.has(w.row));
        if (others.length > 0) await sheets.writeCells(tab.sheetId, others);
        const begun = new Set(others.map((w) => w.row));

        const refusedRows = new Set<number>();
        const notReached = new Set<number>();
        for (const w of chips) {
          if (left === null && opts.shouldStop?.()) left = await notBegun(begun);
          if (left?.has(w.row)) {
            notReached.add(w.row);
            continue;
          }
          try {
            await sheets.writeCells(tab.sheetId, [w]);
          } catch (chipErr) {
            if (!isBadRequest(chipErr)) throw chipErr;
            const { file } = plan.outcomes.find((o): o is Filled => o.status === "filled" && o.row.rowIndex === w.row)!;
            await sheets.writeCells(tab.sheetId, [{ row: w.row, col: w.col, value: { kind: "hyperlink", url: driveFileUrl(file.id), label: file.name } }]);
            log(`${title} ${columnLetter(w.col)}${w.row + 1}: the chip for ${file.id} was refused (${describeApiError(chipErr)}); wrote a hyperlink`);
            refusedRows.add(w.row);
          }
        }
        plan = {
          writes: plan.writes,
          outcomes: plan.outcomes.map((o) => {
            if (o.status !== "filled") return o;
            if (notReached.has(o.row.rowIndex)) return { status: "not-reached", row: o.row, file: o.file };
            return refusedRows.has(o.row.rowIndex) ? { ...o, receipt: "hyperlink" } : o;
          }),
        };
      }

      let planned = plan.outcomes;
      let after = await sheets.readCells(title);
      let check = checkTabWrites(planned, after);

      const droppedChips = check.missingReceipts.filter((o): o is Filled => o.status === "filled" && o.receipt === "chip");
      if (droppedChips.length > 0) {
        const receiptCol = headerOf(after).columns["Receipt"]!;
        await sheets.writeCells(
          tab.sheetId,
          droppedChips.map(({ row, file }) => ({
            row: row.rowIndex,
            col: receiptCol,
            value: { kind: "hyperlink", url: driveFileUrl(file.id), label: file.name },
          })),
        );
        planned = planned.map((o) => (o.status === "filled" && droppedChips.includes(o) ? { ...o, receipt: "hyperlink" } : o));
        after = await sheets.readCells(title);
        check = checkTabWrites(planned, after);
      }

      const missing = new Set(check.missingReceipts);
      planned = planned.map((o) => (o.status === "filled" && missing.has(o) ? { ...o, notLanded: true } : o));
      plan = { writes: plan.writes, outcomes: planned };
      const receiptCol = headerOf(after).columns["Receipt"]!;
      for (const o of check.missingReceipts) {
        if (o.status === "filled") {
          problems.push(`${o.row.tab} ${columnLetter(receiptCol)}${o.row.rowIndex + 1}: expected ${o.receipt} for ${o.file.id}`);
        }
      }
      problems.push(...check.problems);
    }

    positions.forEach((i, n) => {
      outcomes[i] = plan.outcomes[n]!;
    });
  }

  return { dryRun: opts.dryRun, outcomes, problems };
}

function isBadRequest(err: unknown): boolean {
  const e = err as { status?: unknown; code?: unknown } | null;
  return e?.status === 400 || e?.code === 400;
}

function describe(row: WriteRow): string {
  return `${row.tab} row ${row.rowIndex + 1}`;
}
