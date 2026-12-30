// What copying the import records of the finance sheets into the tool spreadsheet's one record would write, and the check
// afterwards. Pure: run.ts reads the tabs and applies the requests.
//
// - A line is copied as its eight cells are, in today's column order. Only a bank identifier in Vendor or Source is
//   blanked, with the import's own scrub: the finance sheet may hold one, the tool spreadsheet may not (ADR 0002).
// - Lines are matched by fingerprint and count, as an import matches them. Of several with one fingerprint, a line that is
//   in the new record cell for cell is matched first, so the one that is copied is the one that isn't there.
// - The new record's lines are never changed. One that has the fingerprint of an old line and other cells is a problem to
//   look at, not a line to copy: copied, the bank line would count twice. So is a line it holds more often than the old
//   record does, the same in every cell: only a second copy leaves one, since a later import has a time of its own.
// - No sentence here quotes a cell. A line is named by its sheet's year and its row.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { scrubBankIds } from "../../shared/bank-ids";
import { type CalendarDate, compareDates, formatDate, tryParseDate } from "../../shared/dates";
import { type CellInfo, findHeader, isCellEmpty } from "../../shared/sheet-cells";
import { LEDGER_HEADER, LEDGER_TAB, ledgerCreationRows, readLedger } from "../import-bank-statement/ledger";

export { LEDGER_TAB };

type Cells = readonly (readonly CellInfo[])[];
/** What a record's cell holds: the amount as a number, the rest as text, "" when empty. */
type Held = string | number;

const FINGERPRINT = LEDGER_HEADER.indexOf("Fingerprint");
const BOOKING_DATE = LEDGER_HEADER.indexOf("Booking date");
/** A SHA-256 in hex, as the import writes it. No bank line ever matches anything else. */
const A_FINGERPRINT = /^[0-9a-f]{64}$/;
/** The columns with words from the bank or a file's name. */
const SCRUBBED = [LEDGER_HEADER.indexOf("Vendor"), LEDGER_HEADER.indexOf("Source")];

interface RecordLine {
  /** As the sheet shows it, from 1. */
  row: number;
  /** In LEDGER_HEADER's order. */
  held: readonly Held[];
}

/** A line of a finance sheet's record, as the new record is to hold it. */
interface OldLine extends RecordLine {
  year: number;
  blanked: boolean;
}

interface RecordRead {
  start: CalendarDate | null;
  /** The account's last four characters. */
  accountTail: string | null;
  lines: RecordLine[];
  /** Rows with something in them but no fingerprint: no import takes them for a line. */
  strays: number;
  /** Its columns are today's, in today's order. */
  isTodaysFormat: boolean;
  /** Why it can't be copied from or added to, a sentence each. */
  wrong: string[];
}

/** One finance sheet's record as read; null cells for a sheet that has none. */
export interface OldRecord {
  year: number;
  cells: Cells | null;
}

/** The tool spreadsheet's record as read. */
export interface NewRecord {
  sheetId: number;
  hidden: boolean;
  cells: Cells;
}

export interface CopyPlan {
  /** Why nothing may be written, a sentence each. */
  refused: string[];
  /** Each finance sheet's lines, null when it has no record, and how many of them the new record lacks. */
  sheets: { year: number; lines: number | null; toCopy: number }[];
  /** The new record has no tab yet. */
  isNewTab: boolean;
  /** Old lines the new record has already, whatever their other cells. */
  alreadyIn: number;
  /** The new record's lines that no finance sheet has. They stay as they are. */
  onlyInNew: number;
  /** Lines to copy whose Vendor or Source held what may be a bank identifier. */
  blanked: number;
  strays: number;
  /** Old lines that the new record holds with other cells, or more often: a sentence for each sheet. */
  differences: string[];
  /** One batch, which Google applies whole or not at all; empty when there is nothing to write. */
  requests: sheets_v4.Schema$Request[];
  expected: {
    /** The start date and account of a new tab; null when the tab was there. */
    head: { start: CalendarDate; accountTail: string } | null;
    /** Every line of the new record once the requests are applied, in order. */
    lines: (readonly Held[])[];
  };
}

/** `old`: every finance sheet in the list, oldest year first. `takenIds`: the tool spreadsheet's tab numbers. */
export function planCopy(input: {
  old: readonly OldRecord[];
  next: NewRecord | null;
  takenIds: readonly number[];
}): CopyPlan {
  const records = input.old.map(({ year, cells }) => ({ year, read: cells === null ? null : readRecord(cells) }));
  const held = records.flatMap(({ year, read }) => (read === null ? [] : [{ year, read }]));
  const next = input.next === null ? null : readRecord(input.next.cells);
  const oldLines = held.flatMap(({ year, read }) => linesToKeep(year, read));
  const strays = held.reduce((n, { read }) => n + read.strays, 0);

  const refused = [...whyNotOld(held), ...(next === null ? [] : whyNotNew(next, held))];
  if (held.length === 0 && next === null) refused.push("No finance sheet in the list has an import record to copy.");
  if (refused.length > 0) {
    return {
      refused,
      sheets: records.map(({ year, read }) => ({ year, lines: read?.lines.length ?? null, toCopy: 0 })),
      isNewTab: false,
      alreadyIn: 0,
      onlyInNew: 0,
      blanked: 0,
      strays,
      differences: [],
      requests: [],
      expected: { head: null, lines: [] },
    };
  }

  const { lacking, differing, doubled, onlyInNew } = compareLines(oldLines, next?.lines ?? []);
  const head = next === null ? { start: earliestStart(held)!, accountTail: held[0]!.read.accountTail! } : null;
  const sheetId = input.next?.sheetId ?? freshId(input.takenIds);
  const requests: sheets_v4.Schema$Request[] = [];
  if (head !== null) {
    requests.push(
      { addSheet: { properties: { sheetId, title: LEDGER_TAB, hidden: true } } },
      {
        updateCells: {
          start: { sheetId, rowIndex: 0, columnIndex: 0 },
          rows: ledgerCreationRows(head.start, head.accountTail),
          fields: "userEnteredValue",
        },
      },
    );
  }
  if (lacking.length > 0) {
    const rows = lacking.map((line) => ({ values: line.held.map(cellData) }));
    requests.push({ appendCells: { sheetId, rows, fields: "userEnteredValue" } });
  }
  return {
    refused,
    sheets: records.map(({ year, read }) => ({
      year,
      lines: read?.lines.length ?? null,
      toCopy: lacking.filter((l) => l.year === year).length,
    })),
    isNewTab: next === null,
    alreadyIn: oldLines.length - lacking.length,
    onlyInNew,
    blanked: lacking.filter((l) => l.blanked).length,
    strays,
    differences: differenceSentences(differing, doubled),
    requests,
    expected: { head, lines: [...(next?.lines ?? []), ...lacking].map((l) => l.held) },
  };
}

/** Both sides as read after the write, against each other and against the plan. No sentence means all is as planned. */
export function checkCopy(
  { expected }: CopyPlan,
  after: { old: readonly OldRecord[]; next: NewRecord | null },
): string[] {
  if (after.next === null) return ["The tool spreadsheet has no import record after the copy."];
  const next = readRecord(after.next.cells);
  if (next.wrong.length > 0) return next.wrong.map((why) => `The tool spreadsheet's import record: ${why}`);

  const problems: string[] = [];
  const { head } = expected;
  if (head !== null) {
    const isAsWritten =
      next.isTodaysFormat && compareDates(next.start!, head.start) === 0 && next.accountTail === head.accountTail;
    if (!isAsWritten) problems.push("The new import record's start date, account or header isn't as it was written.");
    if (!after.next.hidden) problems.push("The new import record's tab should be hidden, but it isn't.");
  }

  const old = after.old.flatMap(({ year, cells }) => (cells === null ? [] : linesToKeep(year, readRecord(cells))));
  const { lacking, differing, doubled } = compareLines(old, next.lines);
  problems.push(
    ...eachYear(lacking).map(
      ({ year, rows }) => `${year}'s import record, ${rowsText(rows)}: not in the new import record after the copy.`,
    ),
    ...differenceSentences(differing, doubled),
  );
  const isInOrder =
    next.lines.length === expected.lines.length && next.lines.every((l, i) => isSameLine(l.held, expected.lines[i]!));
  if (!isInOrder) {
    problems.push(
      "The new import record isn't the lines it had before with the copied ones after them, in their order.",
    );
  }
  return problems;
}

function readRecord(cells: Cells): RecordRead {
  const read: RecordRead = {
    start: null,
    accountTail: null,
    lines: [],
    strays: 0,
    isTodaysFormat: false,
    wrong: [],
  };
  let headerRow: number;
  let columns: number[];
  try {
    const { start, accountTail } = readLedger(cells);
    read.start = start;
    // Someone could have typed the whole account number there. It isn't copied, and no sentence shows it.
    read.accountTail = accountTail !== null && /^\S{4}$/.test(accountTail) ? accountTail : null;
    // As readLedger has it: an older record may have no Purchased column.
    const required = LEDGER_HEADER.filter((name) => name !== "Purchased");
    const header = findHeader(
      cells.map((r) => r.map((c) => c.text)),
      required,
    );
    headerRow = header.rowIndex;
    const purchased = cells[headerRow]!.findIndex((c) => c.text.trim().toLowerCase() === "purchased");
    columns = LEDGER_HEADER.map((name) => (name === "Purchased" ? purchased : header.columns[name]!));
  } catch {
    read.wrong.push("Its header row can't be read.");
    return read;
  }
  read.isTodaysFormat = columns.every((col, i) => col === i);
  if (read.start === null) read.wrong.push("Its start date, in B1, can't be read.");
  if (read.accountTail === null) read.wrong.push("Its account, in B2, isn't the last four characters of one.");

  const above: number[] = [];
  const notAFingerprint: number[] = [];
  const notAsWritten: number[] = [];
  cells.forEach((row, r) => {
    if (r <= headerRow) {
      // A sort by hand moves lines there, and readLedger doesn't see them either.
      if (row.some((c) => A_FINGERPRINT.test(c.text.trim()))) above.push(r + 1);
      return;
    }
    const fingerprint = row[columns[FINGERPRINT]!]?.text.trim() ?? "";
    if (fingerprint === "") {
      if (!row.every(isCellEmpty)) read.strays++;
      return;
    }
    if (!A_FINGERPRINT.test(fingerprint)) notAFingerprint.push(r + 1);
    const held = columns.map((col, i) => heldIn(row[col], LEDGER_HEADER[i] === "Amount"));
    if (held.includes(null)) notAsWritten.push(r + 1);
    read.lines.push({ row: r + 1, held: held.map((h) => h ?? "") });
  });
  if (above.length > 0) {
    read.wrong.push(`In ${rowsText(above)}, a line is above the header row, where no import looks.`);
  }
  if (notAFingerprint.length > 0) {
    read.wrong.push(`In ${rowsText(notAFingerprint)}, the fingerprint isn't one an import writes.`);
  }
  if (notAsWritten.length > 0) {
    read.wrong.push(
      `In ${rowsText(notAsWritten)}, a cell holds a formula, a chip, or a number outside Amount, which no import writes.`,
    );
  }
  return read;
}

/** What a cell holds, or null when writing its text or number again wouldn't give the same cell. */
function heldIn(cell: CellInfo | undefined, isAmount: boolean): Held | null {
  if (cell === undefined) return "";
  if (cell.formula || cell.chipUris.length > 0) return null;
  if (cell.numberValue === null) return cell.text;
  return isAmount ? cell.numberValue : null;
}

function cellData(held: Held): sheets_v4.Schema$CellData {
  if (held === "") return {};
  return { userEnteredValue: typeof held === "number" ? { numberValue: held } : { stringValue: held } };
}

function linesToKeep(year: number, { lines }: RecordRead): OldLine[] {
  return lines.map(({ row, held }) => {
    const kept = held.map((h, i) => (typeof h === "string" && SCRUBBED.includes(i) ? scrubBankIds(h) : h));
    return { year, row, held: kept, blanked: !isSameLine(kept, held) };
  });
}

type HeldRecord = { year: number; read: RecordRead };

/** Why the finance sheets' records can't be made one. */
function whyNotOld(records: readonly HeldRecord[]): string[] {
  const why = records.flatMap(({ year, read }) => {
    const elsewhere = read.lines.filter(({ held }) => tryParseDate(String(held[BOOKING_DATE]))?.year !== year);
    return [
      ...read.wrong.map((w) => `${year}'s import record: ${w}`),
      ...(elsewhere.length === 0
        ? []
        : [`${year}'s import record, ${rowsText(elsewhere.map((l) => l.row))}: the booking date isn't in ${year}.`]),
    ];
  });
  const known = records.filter(({ read }) => read.accountTail !== null);
  const other = known.find(({ read }) => read.accountTail !== known[0]!.read.accountTail);
  if (other !== undefined) {
    why.push(`${known[0]!.year}'s and ${other.year}'s import records are for different accounts.`);
  }

  const yearOf = new Map<string, number>();
  for (const { year, read } of records) {
    const twice = new Map<number, number[]>();
    for (const { row, held } of read.lines) {
      const first = yearOf.get(fingerprintOf(held)) ?? year;
      if (first !== year) twice.set(first, [...(twice.get(first) ?? []), row]);
    }
    for (const { held } of read.lines) if (!yearOf.has(fingerprintOf(held))) yearOf.set(fingerprintOf(held), year);
    for (const [first, rows] of twice) {
      why.push(`${year}'s import record, ${rowsText(rows)}: the same fingerprint is in ${first}'s.`);
    }
  }
  return why;
}

/** Why the record that is in the tool spreadsheet already can't be added to. */
function whyNotNew(next: RecordRead, records: readonly HeldRecord[]): string[] {
  const why = [...next.wrong];
  if (why.length === 0 && !next.isTodaysFormat) why.push("Its columns aren't the import's, in the import's order.");
  const other = records.find(({ read }) => read.accountTail !== null && read.accountTail !== next.accountTail);
  if (next.accountTail !== null && other !== undefined) {
    why.push(`It is for another account than ${other.year}'s.`);
  }
  const start = earliestStart(records);
  if (next.start !== null && start !== null && compareDates(start, next.start) < 0) {
    why.push(`It starts later than the finance sheets' records do. Change its B1 to ${formatDate(start)} by hand.`);
  }
  return why.map((w) => `The tool spreadsheet's import record: ${w}`);
}

function earliestStart(records: readonly HeldRecord[]): CalendarDate | null {
  const starts = records.flatMap(({ read }) => (read.start === null ? [] : [read.start]));
  return starts.sort(compareDates)[0] ?? null;
}

/** Pairs each old line with one in the new record: the same cells first, then the same fingerprint. */
function compareLines(
  old: readonly OldLine[],
  next: readonly RecordLine[],
): { lacking: OldLine[]; differing: OldLine[]; doubled: OldLine[]; onlyInNew: number } {
  const left = new Map<string, (readonly Held[])[]>();
  for (const { held } of next) {
    const same = left.get(fingerprintOf(held));
    if (same) same.push(held);
    else left.set(fingerprintOf(held), [held]);
  }
  const unpaired = old.filter(({ held }) => {
    const same = left.get(fingerprintOf(held)) ?? [];
    const at = same.findIndex((n) => isSameLine(n, held));
    if (at !== -1) same.splice(at, 1);
    return at === -1;
  });
  const lacking: OldLine[] = [];
  const differing: OldLine[] = [];
  for (const line of unpaired) {
    const paired = left.get(fingerprintOf(line.held))?.pop();
    (paired === undefined ? lacking : differing).push(line);
  }
  const doubled = old.filter(({ held }) => left.get(fingerprintOf(held))?.some((n) => isSameLine(n, held)));
  return { lacking, differing, doubled, onlyInNew: [...left.values()].reduce((n, same) => n + same.length, 0) };
}

function differenceSentences(differing: readonly OldLine[], doubled: readonly OldLine[]): string[] {
  return [
    ...eachYear(differing).map(
      ({ year, rows }) =>
        `${year}'s import record, ${rowsText(rows)}: the new import record has the fingerprint, but another cell of the line isn't the same. Neither was changed.`,
    ),
    ...eachYear(doubled).map(
      ({ year, rows }) =>
        `${year}'s import record, ${rowsText(rows)}: the new import record holds the line more often, as if it was copied twice. Nothing was changed.`,
    ),
  ];
}

function eachYear(lines: readonly OldLine[]): { year: number; rows: number[] }[] {
  return [...new Set(lines.map((l) => l.year))].map((year) => ({
    year,
    rows: lines.filter((l) => l.year === year).map((l) => l.row),
  }));
}

const fingerprintOf = (held: readonly Held[]): string => String(held[FINGERPRINT]).trim();

const isSameLine = (a: readonly Held[], b: readonly Held[]): boolean => a.every((held, i) => held === b[i]);

/** The import gives new tabs numbers from 1000 too, skipping any in use. */
function freshId(taken: readonly number[]): number {
  let id = 1000;
  while (taken.includes(id)) id++;
  return id;
}

/** How many rows a sentence names before it only counts the rest. */
const ROWS_NAMED = 10;

function rowsText(rows: readonly number[]): string {
  if (rows.length === 1) return `row ${rows[0]}`;
  const more = rows.length - ROWS_NAMED;
  if (more > 0) return `rows ${rows.slice(0, ROWS_NAMED).join(", ")} and ${more} more`;
  return `rows ${rows.slice(0, -1).join(", ")} and ${rows.at(-1)}`;
}
