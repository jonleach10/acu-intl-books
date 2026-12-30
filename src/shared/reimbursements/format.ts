// The Reimbursements tab, read: one line per charge the program paid for someone else, who owes it back. Pure: it
// takes the tab's cells and the program, and returns lines. Nothing here writes or calls Google.
//
// Columns are found by header name. A new tab has HEADERS in that order. A tab made before the header update has
// Program in place of Owed by and no Withdrawn column; it reads the same, with no line withdrawn, and the header's
// shape says what's missing so a writer can refuse with a plain reason.
//
// A line is open (no Repaid on and not withdrawn), repaid (Repaid on filled) or withdrawn (Withdrawn filled). The
// Withdrawn cell holds a date and a reason in one cell, `DD.MM.YYYY: <reason>`.

import { createHash } from "node:crypto";
import { type CalendarDate, fromSheetsSerial, tryParseDate } from "../dates";
import { type MoneyFormat, moneyOf } from "../program-format";
import { type CellInfo, HeaderNotFoundError, findHeader } from "../sheet-cells";

/** The Reimbursements tab's columns, in the order a new tab has them. */
export const HEADERS = [
  "Owed by",
  "Tab",
  "Row",
  "Date",
  "Vendor",
  "Amount",
  "Repaid on",
  "Repaid in",
  "Withdrawn",
  "Notes",
] as const;
export type Column = (typeof HEADERS)[number];

/** The old header's name for Owed by. */
export const OLD_OWED_BY = "Program";

export type Grid = readonly (readonly CellInfo[])[];

/** The program, as far as reading the tab needs it. */
export interface TabProgram {
  readonly moneyFormat: MoneyFormat;
}

export interface HeaderShape {
  /** current: every column of HEADERS under its own name. old: one or more missing (Program read as Owed by). */
  kind: "current" | "old";
  /** Columns of HEADERS the header doesn't have under their own name, in HEADERS order. */
  missing: ("Owed by" | "Withdrawn")[];
  /** Which header the Owed by column was read from. */
  owedByAs: "Owed by" | typeof OLD_OWED_BY;
  /** 0-based row of the header. */
  rowIndex: number;
  /** 0-based column of each column found; Owed by is Program's column on an old header. */
  columns: Partial<Record<Column, number>>;
}

export type LineState = "open" | "repaid" | "withdrawn";

export interface Withdrawn {
  date: CalendarDate;
  reason: string;
}

export interface Line {
  /** For the screens: the sheet row and a hash of the cells. Changes when any cell changes. Never shown. */
  id: string;
  /** Row on the Reimbursements tab, 1-based as the sheet shows it. */
  sheetRow: number;
  /** Each column's text as the sheet shows it, untrimmed; "" for a column the tab doesn't have. */
  cells: Record<Column, string>;
  owedBy: string;
  tab: string;
  /** The charge's row on its month tab, 1-based. */
  row: number;
  date: CalendarDate;
  vendor: string;
  /** Positive integer cents. */
  amountCents: number;
  /** The Repaid on text; "" when not repaid. */
  repaidOn: string;
  /** Repaid on read as a date; null when empty or not a date. */
  repaidOnDate: CalendarDate | null;
  repaidIn: string;
  /** The Withdrawn cell read; null when empty or when it doesn't read as `DD.MM.YYYY: <reason>`. */
  withdrawn: Withdrawn | null;
  notes: string;
  state: LineState;
}

export type CheckKind = "repaid and withdrawn" | "withdrawn unreadable";

/** A line read, but with something a person should look at. */
export interface LineToCheck {
  sheetRow: number;
  lineId: string;
  kind: CheckKind;
}

export interface Unreadable {
  sheetRow: number;
  reason: string;
}

export interface Tab {
  header: HeaderShape;
  lines: Line[];
  linesToCheck: LineToCheck[];
  unreadable: Unreadable[];
}

/** Every column but Owed by and Withdrawn: a header must have each one. */
const REQUIRED = HEADERS.filter((h) => h !== "Owed by" && h !== "Withdrawn");

/** Reads the tab. Throws a HeaderNotFoundError when no header row has the columns it needs. */
export function readTab(cells: Grid, program: TabProgram): Tab {
  const header = readHeader(cells);
  const money = moneyOf(program);
  const lines: Line[] = [];
  const linesToCheck: LineToCheck[] = [];
  const unreadable: Unreadable[] = [];
  for (let i = header.rowIndex + 1; i < cells.length; i++) {
    const r = cells[i]!;
    const texts = Object.fromEntries(
      HEADERS.map((h) => [h, header.columns[h] === undefined ? "" : (r[header.columns[h]]?.text ?? "")]),
    ) as Record<Column, string>;
    if (HEADERS.every((h) => texts[h].trim() === "")) continue;
    const parsed = parseLine(i + 1, r, header, texts, money.tryParse);
    if (typeof parsed === "string") {
      unreadable.push({ sheetRow: i + 1, reason: parsed });
      continue;
    }
    lines.push(parsed);
    if (parsed.repaidOn !== "" && parsed.state === "withdrawn") {
      linesToCheck.push({ sheetRow: parsed.sheetRow, lineId: parsed.id, kind: "repaid and withdrawn" });
    }
    if (parsed.state === "withdrawn" && parsed.withdrawn === null) {
      linesToCheck.push({ sheetRow: parsed.sheetRow, lineId: parsed.id, kind: "withdrawn unreadable" });
    }
  }
  return { header, lines, linesToCheck, unreadable };
}

function readHeader(cells: Grid): HeaderShape {
  const rows = cells.map((r) => r.map((c) => c.text));
  let owedByAs: HeaderShape["owedByAs"] = "Owed by";
  let found;
  try {
    found = findHeader(rows, ["Owed by", ...REQUIRED]);
  } catch (first) {
    try {
      found = findHeader(rows, [OLD_OWED_BY, ...REQUIRED]);
      owedByAs = OLD_OWED_BY;
    } catch (second) {
      throw /more than once/.test((second as Error).message) ? second : first;
    }
  }
  const columns: Partial<Record<Column, number>> = { "Owed by": found.columns[owedByAs]! };
  for (const h of REQUIRED) columns[h] = found.columns[h]!;
  const headerRow = rows[found.rowIndex] ?? [];
  const withdrawn = headerRow.flatMap((t, c) =>
    t.trim().replace(/\s+/g, " ").toLowerCase() === "withdrawn" ? [c] : [],
  );
  if (withdrawn.length > 1) {
    throw new HeaderNotFoundError(`Header "Withdrawn" appears more than once in row ${found.rowIndex + 1}`);
  }
  if (withdrawn.length === 1) columns.Withdrawn = withdrawn[0]!;

  const missing: HeaderShape["missing"] = [];
  if (owedByAs !== "Owed by") missing.push("Owed by");
  if (columns.Withdrawn === undefined) missing.push("Withdrawn");
  return { kind: missing.length === 0 ? "current" : "old", missing, owedByAs, rowIndex: found.rowIndex, columns };
}

function readDate(cell: CellInfo | undefined): CalendarDate | null {
  if (!cell) return null;
  return tryParseDate(cell.text) ?? (cell.numberValue !== null ? fromSheetsSerial(cell.numberValue) : null);
}

function parseLine(
  sheetRow: number,
  r: readonly CellInfo[],
  header: HeaderShape,
  cells: Record<Column, string>,
  tryParseMoney: (input: string) => number | null,
): Line | string {
  const text = (h: Column) => cells[h].trim();
  const owedBy = text("Owed by");
  const tab = text("Tab");
  if (owedBy === "") return `${header.owedByAs} is empty`;
  if (tab === "") return "Tab is empty";
  if (!/^\d+$/.test(text("Row")) || Number(text("Row")) < 1) return `Row "${text("Row")}" is not a row number`;
  const date = readDate(r[header.columns.Date!]);
  if (!date) return `Date "${text("Date")}" is not DD.MM.YYYY`;
  const cents = tryParseMoney(text("Amount"));
  if (cents === null) return `Amount "${text("Amount")}" is not an amount`;

  const repaidOn = text("Repaid on");
  const withdrawnText = text("Withdrawn");
  const state: LineState = withdrawnText !== "" ? "withdrawn" : repaidOn !== "" ? "repaid" : "open";
  return {
    id: lineId(sheetRow, cells),
    sheetRow,
    cells,
    owedBy,
    tab,
    row: Number(text("Row")),
    date,
    vendor: text("Vendor"),
    amountCents: Math.abs(cents),
    repaidOn,
    repaidOnDate: repaidOn === "" ? null : readDate(r[header.columns["Repaid on"]!]),
    repaidIn: text("Repaid in"),
    withdrawn: withdrawnText === "" ? null : readWithdrawn(withdrawnText),
    notes: text("Notes"),
    state,
  };
}

/** The date runs to the first colon, so a reason may hold colons of its own, with or without a space after the date. */
const WITHDRAWN = /^([^\s:]+):(.*)$/s;

/** `DD.MM.YYYY: <reason>`, the reason required; null for anything else. */
export function readWithdrawn(text: string): Withdrawn | null {
  const m = WITHDRAWN.exec(text.trim());
  const date = m ? tryParseDate(m[1]!) : null;
  const reason = m ? m[2]!.trim() : "";
  return date && reason !== "" ? { date, reason } : null;
}

/** base64url of "<sheet row>:<hash of the cells>". The hash holds no cell text. */
function lineId(sheetRow: number, cells: Record<Column, string>): string {
  const hash = createHash("sha256")
    .update(JSON.stringify(HEADERS.map((h) => cells[h])))
    .digest("hex")
    .slice(0, 24);
  return Buffer.from(`${sheetRow}:${hash}`).toString("base64url");
}

/** The sheet row a line ID names; null when it isn't a line ID. */
export function lineIdRow(id: string): number | null {
  const m = /^(\d+):[0-9a-f]{24}$/.exec(Buffer.from(id, "base64url").toString());
  return m && Number(m[1]) >= 1 ? Number(m[1]) : null;
}
