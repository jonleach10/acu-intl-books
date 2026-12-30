// Reimbursable charges, planned: the Reimbursements tab's lines checked against the month tabs and the Import
// ledger. Pure: every input is a plain value (the tab's cells, the month tabs' cells, ledger rows, the program), and
// nothing here writes or calls Google.
//
// It gives totals per debtor, each mismatch between a line and its month row with its case, possible repayments
// (credits by the bank's sign that equal open lines), and repaid lines whose Repaid in doesn't check out.

import { type CalendarDate, compareDates } from "../dates";
import { parseMonthTab } from "../tabs";
import { type LedgerEntry, type ToldRow, tellCredits } from "./credits";
import {
  type Grid,
  type HeaderShape,
  type Line,
  type LineToCheck,
  type TabProgram,
  type Unreadable,
  readTab,
} from "./format";
import { type MonthRow, readMonthTab } from "./month-rows";
import { debtorKey } from "./owed-by";

export interface PlanInput {
  /** The whole Reimbursements tab. */
  cells: Grid;
  monthTabs: readonly { title: string; cells: Grid }[];
  /** The Import ledger's rows; empty when there's no ledger. */
  ledger: readonly LedgerEntry[];
  program: TabProgram;
}

export interface DebtorTotals {
  /** debtorKey of the lines' Owed by. */
  key: string;
  /** The key's first spelling on the tab. */
  owedBy: string;
  openCount: number;
  openCents: number;
  repaidCount: number;
  repaidCents: number;
  /** Withdrawn lines are in no total. */
  withdrawnCount: number;
}

/**
 * moved: the row at Tab and Row is another charge, and one row of the tab has the line's date, amount and vendor.
 * several fit: as moved, with more than one such row.
 * vendor differs: the row at Tab and Row has the line's date and amount but another vendor, and no row fits.
 * gone: the row or the tab is gone, and nothing fits.
 * tab unreadable: the line's tab has no header the rules can read, so nothing can be said.
 */
export type MismatchCase = "moved" | "several fit" | "vendor differs" | "gone" | "tab unreadable";

export interface Mismatch {
  line: Line;
  case: MismatchCase;
  /** The row at the line's Tab and Row; null when there's none. */
  atRow: MonthRow | null;
  /** Other rows of the tab with the line's date, amount and vendor. */
  fits: MonthRow[];
}

export interface Credit {
  tab: string;
  row: number;
  date: CalendarDate;
  vendor: string;
  amountCents: number;
  /** Told by the ledger's sign; false when today's rule told it. */
  bySign: boolean;
}

export interface PossibleRepayment {
  credit: Credit;
  key: string;
  owedBy: string;
  /** one line: the credit equals one open line. all before: it equals all of the debtor's open lines dated before it. */
  kind: "one line" | "all before";
  lineIds: string[];
  sheetRows: number[];
}

export type RepaymentProblem =
  | "repaid in unreadable"
  | "tab unreadable"
  | "row not found"
  | "not a credit"
  | "repaid on unreadable"
  | "date differs";

export interface RepaymentToCheck {
  line: Line;
  problem: RepaymentProblem;
}

export interface Plan {
  header: HeaderShape;
  lines: Line[];
  linesToCheck: LineToCheck[];
  unreadable: Unreadable[];
  /** One per debtor key, in the order the tab first names them. */
  totals: DebtorTotals[];
  mismatches: Mismatch[];
  possibleRepayments: PossibleRepayment[];
  /** Credits with one or more possible repayments. */
  possibleRepaymentCount: number;
  repaymentsToCheck: RepaymentToCheck[];
  /** Credits told by today's rule (PAYMENT or "plus"), with no ledger row: "Credits without the bank's sign". */
  creditsWithoutSign: number;
  /** Month rows whose ledger rows disagree on the sign: neither a credit nor a debit. */
  splitRows: number;
  /** Month tabs whose header couldn't be read. */
  skippedTabs: { title: string; reason: string }[];
}

export function planReimbursements(input: PlanInput): Plan {
  const tab = readTab(input.cells, input.program);

  const skippedTabs: Plan["skippedTabs"] = [];
  const monthRows: MonthRow[] = [];
  const readTabs = new Set<string>();
  for (const t of input.monthTabs) {
    try {
      monthRows.push(...readMonthTab(t.title, t.cells, input.program));
      readTabs.add(t.title);
    } catch (err) {
      skippedTabs.push({ title: t.title, reason: (err as Error).message });
    }
  }
  const unreadableTabs = new Set(skippedTabs.map((s) => s.title).filter((t) => !readTabs.has(t)));
  const told = tellCredits(monthRows, input.ledger);
  const byPlace = new Map(told.rows.map((t) => [place(t.row.tab, t.row.row), t]));
  const rowsByTab = Map.groupBy(monthRows, (r) => r.tab);

  return {
    header: tab.header,
    lines: tab.lines,
    linesToCheck: tab.linesToCheck,
    unreadable: tab.unreadable,
    totals: totals(tab.lines),
    mismatches: tab.lines.filter((l) => l.state !== "withdrawn").flatMap((l) => mismatch(l, rowsByTab, unreadableTabs)),
    ...possibleRepayments(tab.lines, told.rows),
    repaymentsToCheck: tab.lines
      .filter((l) => l.state === "repaid")
      .flatMap((line) => {
        const problem = checkRepayment(line, byPlace, unreadableTabs);
        return problem ? [{ line, problem }] : [];
      }),
    creditsWithoutSign: told.creditsWithoutSign,
    splitRows: told.splitRows,
    skippedTabs,
  };
}

function place(tab: string, row: number): string {
  return `${tab.trim()}\u0000${row}`;
}

function sum(lines: readonly Line[]): number {
  return lines.reduce((s, l) => s + l.amountCents, 0);
}

function totals(lines: readonly Line[]): DebtorTotals[] {
  return [...Map.groupBy(lines, (l) => debtorKey(l.owedBy))].map(([key, ls]) => {
    const open = ls.filter((l) => l.state === "open");
    const repaid = ls.filter((l) => l.state === "repaid");
    return {
      key,
      owedBy: ls[0]!.owedBy,
      openCount: open.length,
      openCents: sum(open),
      repaidCount: repaid.length,
      repaidCents: sum(repaid),
      withdrawnCount: ls.filter((l) => l.state === "withdrawn").length,
    };
  });
}

const sameText = (a: string, b: string) => debtorKey(a) === debtorKey(b);
const sameDate = (r: MonthRow, d: CalendarDate) => r.date !== null && compareDates(r.date, d) === 0;
const isEmpty = (r: MonthRow) => r.dateText === "" && r.vendor === "" && r.amountText === "";

function mismatch(line: Line, rowsByTab: Map<string, MonthRow[]>, unreadableTabs: Set<string>): Mismatch[] {
  if (unreadableTabs.has(line.tab)) return [{ line, case: "tab unreadable", atRow: null, fits: [] }];
  const rows = rowsByTab.get(line.tab) ?? [];
  const found = rows.find((r) => r.row === line.row);
  const atRow = found && !isEmpty(found) ? found : null;
  const dateAndAmount = (r: MonthRow) => sameDate(r, line.date) && r.amountCents === line.amountCents;
  if (atRow && dateAndAmount(atRow) && sameText(atRow.vendor, line.vendor)) return [];

  const fits = rows.filter((r) => r.row !== line.row && dateAndAmount(r) && sameText(r.vendor, line.vendor));
  if (fits.length === 1) return [{ line, case: "moved", atRow, fits }];
  if (fits.length > 1) return [{ line, case: "several fit", atRow, fits }];
  if (atRow && dateAndAmount(atRow)) return [{ line, case: "vendor differs", atRow, fits }];
  return [{ line, case: "gone", atRow, fits }];
}

/** "(10) October 2026 row 12", "(10) October 2026, 12", "(10) October 2026!12" or "…: 12". */
const REPAID_IN = /^(.+?)\s*(?:,|!|:|\s+row)\s*(\d+)$/i;

/** The month row a Repaid in names; null when it doesn't read as a tab and a row. */
export function readRepaidIn(text: string): { tab: string; row: number } | null {
  const m = REPAID_IN.exec(text.trim());
  if (!m || Number(m[2]) < 1) return null;
  return { tab: m[1]!.trim(), row: Number(m[2]) };
}

function possibleRepayments(
  lines: readonly Line[],
  told: readonly ToldRow[],
): Pick<Plan, "possibleRepayments" | "possibleRepaymentCount"> {
  const used = new Set(
    lines.flatMap((l) => {
      const named = readRepaidIn(l.repaidIn);
      return named ? [place(named.tab, named.row)] : [];
    }),
  );
  const credits: Credit[] = told.flatMap(({ row: r, sign, bySign }) =>
    sign === "credit" && r.date !== null && r.amountCents !== null && !used.has(place(r.tab, r.row))
      ? [{ tab: r.tab, row: r.row, date: r.date, vendor: r.vendor, amountCents: r.amountCents, bySign }]
      : [],
  );
  const order = (t: string) => {
    const p = parseMonthTab(t);
    return p ? p.year * 12 + p.month : 0;
  };
  credits.sort((a, b) => compareDates(a.date, b.date) || order(a.tab) - order(b.tab) || a.row - b.row);

  const debtors = Map.groupBy(
    lines.filter((l) => l.state === "open"),
    (l) => debtorKey(l.owedBy),
  );
  const found: PossibleRepayment[] = [];
  for (const credit of credits) {
    for (const [key, open] of debtors) {
      const owedBy = open[0]!.owedBy;
      const before = open.filter((l) => compareDates(l.date, credit.date) < 0);
      const suggest = (kind: PossibleRepayment["kind"], ls: readonly Line[]) =>
        found.push({ credit, key, owedBy, kind, lineIds: ls.map((l) => l.id), sheetRows: ls.map((l) => l.sheetRow) });
      for (const l of before) if (l.amountCents === credit.amountCents) suggest("one line", [l]);
      if (before.length > 1 && sum(before) === credit.amountCents) suggest("all before", before);
    }
  }
  return {
    possibleRepayments: found,
    possibleRepaymentCount: new Set(found.map((f) => place(f.credit.tab, f.credit.row))).size,
  };
}

function checkRepayment(
  line: Line,
  byPlace: Map<string, ToldRow>,
  unreadableTabs: Set<string>,
): RepaymentProblem | null {
  const named = readRepaidIn(line.repaidIn);
  if (!named) return "repaid in unreadable";
  if (unreadableTabs.has(named.tab)) return "tab unreadable";
  const found = byPlace.get(place(named.tab, named.row));
  if (!found || isEmpty(found.row)) return "row not found";
  if (found.sign !== "credit") return "not a credit";
  if (line.repaidOnDate === null) return "repaid on unreadable";
  return sameDate(found.row, line.repaidOnDate) ? null : "date differs";
}
