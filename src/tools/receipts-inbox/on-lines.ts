// Which lines of the open finance sheets show a receipt's file, or another file with the same content, on a month tab or the
// Cash tab. A load reads its own year's sheet alone, so what it notes of a scan (`row-outside-month`) can't tell that another
// open year's line has it. Whoever puts a receipt on a line, or says that it is on none, asks here, of every open year at
// once. Pure.

import { scrubBankIds } from "../../shared/bank-ids";
import { CASH_TAB } from "../../shared/cash-book/layout";
import { type CashLine, readCashBook } from "../../shared/cash-book/read";
import { filesTo } from "../../shared/files-to";
import type { Program } from "../../shared/program";
import { formatDateFor, formatMoneyFor } from "../../shared/program-format";
import type { CellInfo, TabCells } from "../../shared/sheet-cells";
import { readInboxRows } from "./rows";

/** An open year, as it was loaded: its sheet's tabs, and the checksum of every file that was listed, by its ID. */
export interface YearLoaded {
  loaded: { tabs: readonly TabCells[]; files: ReadonlyMap<string, { md5: string | null }> };
}

/** A line that shows one of the files, in any of its cells. */
export interface LineShowing {
  tab: TabCells;
  /** 0-based. */
  row: number;
  isCash: boolean;
}

function linesIn(tabs: readonly TabCells[], fileIds: readonly string[]): LineShowing[] {
  if (fileIds.length === 0) return [];
  const shows = ({ chipUris, links }: CellInfo): boolean =>
    [...chipUris, ...links].some((uri) => fileIds.some((id) => uri.includes(id)));
  return tabs.flatMap((tab) =>
    tab.cells.flatMap((cells, row) => (cells.some(shows) ? [{ tab, row, isCash: tab.title === CASH_TAB }] : [])),
  );
}

/** The lines of every open year that show one of these files. */
export const linesShowing = (years: readonly YearLoaded[], fileIds: readonly string[]): LineShowing[] =>
  linesIn(
    years.flatMap((y) => y.loaded.tabs),
    fileIds,
  );

/** Whether a Cash tab shows one of these files. `tabs` are every open year's; any other among them is left out. */
export const isOnCashTab = (tabs: readonly TabCells[], fileIds: readonly string[]): boolean =>
  linesIn(
    tabs.filter((t) => t.title === CASH_TAB),
    fileIds,
  ).length > 0;

/** A receipt, as another file with the same content is looked for. */
export interface FilesOf {
  /** The checksum of each of its pages. */
  md5s: readonly string[];
  /** What a line that has the receipt itself points at. */
  own: ReadonlySet<string>;
  /** The digits of the card it was paid with, which no sentence shows. */
  card: string | null;
}

/**
 * Why a receipt goes on no line while another file with the same content is on one, naming that line: somebody may have
 * filed or linked it while this one was on screen, and one payment would then count twice. Null when none is. `contents` has
 * the checksums of the files that these loads didn't list. A page of a combined PDF isn't known by its line.
 */
export function sameFileOnLine(
  years: readonly YearLoaded[],
  { md5s, own, card }: FilesOf,
  contents: ReadonlyMap<string, string>,
  program: Program,
): string | null {
  const known = new Map<string, string | null>(contents);
  for (const { loaded } of years) for (const [id, { md5 }] of loaded.files) known.set(id, md5);
  const equal = [...known].flatMap(([id, md5]) => (md5 !== null && md5s.includes(md5) && !own.has(id) ? [id] : []));
  const [line] = linesShowing(years, equal);
  if (line === undefined) return null;
  const words = wordsOf(line, card, program);
  const where = line.isCash ? "the Cash tab" : "a bank line";
  return `The same file is on ${where} already${words === null ? "" : `: ${words}`}. If that is wrong, call support.`;
}

/** The line as the admin knows it; null for one that can't be read as a line. */
function wordsOf({ tab: { title, cells }, row, isCash }: LineShowing, card: string | null, program: Program) {
  if (isCash) {
    const line = readCashBook(cells, program).find((l) => l.row === row + 1);
    return line === undefined ? null : cashLineWords(line, program);
  }
  const line = readInboxRows(title, cells, program.vendorName, { forTargets: true }).find((r) => r.rowIndex === row);
  if (line === undefined) return null;
  return filesTo({ ...line, vendor: shownVendor(line.vendor, card) }, program).replace("Files to: ", "");
}

/** "Example Kiosk, 12.10.2026, €8.40", without what the line lacks. */
export function cashLineWords({ vendor, date, cents }: Pick<CashLine, "vendor" | "date" | "cents">, program: Program) {
  const words = [
    scrubBankIds(vendor),
    date === null ? "" : formatDateFor(program, date),
    formatMoneyFor(program, cents),
  ];
  return words.filter((w) => w !== "").join(", ");
}

/** With no bank identifier and none of the card's digits in it. */
export function shownVendor(vendor: string, card: string | null): string {
  const scrubbed = scrubBankIds(vendor);
  return card === null ? scrubbed : scrubbed.replaceAll(card, "…");
}
