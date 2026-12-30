// Which Categories need no receipt, and why: what mark-no-receipt writes in Details, and what tool-setup puts in the
// Categories tab. Pure.

import type { CellInfo } from "./sheet-cells";

/** Category to the reason written in Details. */
export const NO_RECEIPT: Readonly<Record<string, string>> = {
  "Bank Fees": "bank fee",
  "CASH WITHDRAW": "cash withdrawal",
  PAYMENT: "payment in",
  // A sheet may use either spelling.
  refund: "refund",
  Refund: "refund",
};

/** What mark-no-receipt writes in Details beside its N/A. */
export const noReceiptNote = (reason: string): string => `No receipt needed: ${reason}`;

const NOTES: ReadonlySet<string> = new Set(Object.values(NO_RECEIPT).map(noReceiptNote));

/**
 * Whether a line's N/A is a run's, for a Category the line no longer has: its Details are a run's own words, and its
 * Category isn't one that needs no receipt. Any other words there, or none, may be a person's, so their N/A stands.
 */
export function isMarkOutdated(category: string, details: string): boolean {
  return NOTES.has(details.trim()) && !Object.hasOwn(NO_RECEIPT, category.trim());
}

/**
 * Whether a filing may write over the line's N/A: it is an outdated one, and Receipt and Details hold it and its note to the
 * letter, as a run writes them. A space, a link or a formula more is a person's.
 */
export function isOldMark(receipt?: CellInfo, category?: CellInfo, details?: CellInfo): boolean {
  const holds = (cell: CellInfo | undefined, text: string): boolean =>
    cell?.text === text && !cell.formula && cell.links.length + cell.chipUris.length === 0;
  const note = details?.text ?? "";
  return holds(receipt, "N/A") && holds(details, note) && NOTES.has(note) && isMarkOutdated(category?.text ?? "", note);
}
