// A receipt with no row: Personal Card's card. Pure. The card's last four come from the
// reading, else from what the admin typed. The action adds the card to Settings' Personal cards Value by
// appending to the cell's text as it stands: the earlier cards keep their places, and the write path accepts
// text added after a text cell's whole text (write-path/plan.ts, keepsWholeText). Rebuilding the text from the
// parsed list would change "1111,2222" to "1111, 2222", which the write path refuses as a filled cell. That rule
// takes only a text cell: one card typed by hand is stored as a number (4321), so for a filled cell that isn't
// text the result says `overwrite`, and the action writes it with the admin's overwrite, seen as the cell's text.

import { exactOf } from "../log/format";
import { type CellInfo, isCellEmpty } from "../sheet-cells";

const LAST_FOUR = /^\d{4}$/;

export function personalCardDigits(
  readingCard: string | null,
  typed: string | null,
): { ok: true; card: string; from: "reading" | "typed" } | { ok: false; why: string } {
  if (readingCard !== null && LAST_FOUR.test(readingCard)) return { ok: true, card: readingCard, from: "reading" };
  const card = (typed ?? "").trim();
  if (card === "") return { ok: false, why: "Type the card's last four from the receipt, or choose Not Business." };
  if (!LAST_FOUR.test(card)) return { ok: false, why: "Type the card's last four digits, such as 1234." };
  return { ok: true, card, from: "typed" };
}

/**
 * Settings' Personal cards Value with the card added at the end, the cell's own text kept whole at the start.
 * `overwrite` is true when the write path's append rule won't take the cell (filled, but not text), so the
 * action needs the admin's overwrite for it.
 */
export function cardsCellAfterAdding(
  cell: CellInfo,
  card: string,
): { add: false } | { add: true; text: string; overwrite: boolean } {
  const cellText = cell.text;
  const overwrite = !isCellEmpty(cell) && exactOf(cell)?.kind !== "text";
  if (cellText.trim() === "") return { add: true, text: card, overwrite };
  if (cellText.split(",").some((c) => c.trim() === card)) return { add: false };
  return { add: true, text: `${cellText.trimEnd()}, ${card}`, overwrite };
}
