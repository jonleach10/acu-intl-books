// What the scenes of a rule offer start from, beside the Categories and tags of plant-lines.ts: a vendor with a long name
// that no rule covers, with lines that a rule would fill, propose and match; one whose line nothing says the side of; and
// two lines with a vendor rule's proposals. Made up.

import { formatDate } from "../../shared/dates";
import { bankLineSubjects } from "../../shared/items/bank-lines";
import { type FoundItem, ITEM_COLUMNS, ITEMS_TAB, lineTexts, newLine, rowOf } from "../../shared/items/line";
import type { RuleProposal } from "../../shared/items/rule-proposal";
import type { Program } from "../../shared/program";
import { moneyOf } from "../../shared/program-format";
import { proposalFingerprint, RECHECK_PROPOSAL } from "../../shared/rules/proposal";
import { localIso } from "../../shared/run-lock/record";
import { findHeader } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import { LEDGER_TAB } from "../../tools/import-bank-statement/ledger";
import { V } from "../demo-data/bookings";
import { cell, type FakeSheets } from "../fakes/sheets";

/** No rule covers it, and its name is as long as a bank's. */
const GARDENER = "Gartenbau Muster am Alten Rathausplatz";
/** The import record doesn't have its October line, so nothing says whether that is a payment out or in. */
const CLUB = "Fiktiver Kulturverein";

interface Line {
  month: number;
  date: string;
  vendor: string;
  /** In euros, and of no other line that day. */
  euros: number;
  category?: string;
  recorded?: false;
}
const LINES: readonly Line[] = [
  ...["02", "05", "09", "16"].map((day, i) => ({
    ...{ month: 9, date: `${day}.09.2026`, vendor: GARDENER, euros: 41.15 + i },
  })),
  { month: 9, date: "21.09.2026", vendor: GARDENER, euros: 47.35, category: "Events" },
  { month: 9, date: "28.09.2026", vendor: GARDENER, euros: 48.45, category: "Academic" },
  { month: 9, date: "29.09.2026", vendor: GARDENER, euros: 49.55, category: "House Items" },
  // Long enough ago to need its receipt, so that it stays where it is once it has a Category.
  { month: 10, date: "06.10.2026", vendor: GARDENER, euros: 51.65 },
  { month: 9, date: "17.09.2026", vendor: CLUB, euros: 61.75 },
  { month: 10, date: "27.10.2026", vendor: CLUB, euros: 62.85, recorded: false },
];

export function plantOffers(finance: FakeSheets, tool: FakeSheets, program: Program, now: Date): void {
  for (const line of LINES) addLine(finance, line);
  const change = "20261101-090000-abcdef-1";
  // On its line that waits for a receipt, so that October still has one open line of the vendor.
  propose(finance, tool, program, now, { vendor: V.cafe.name, date: "10.10.2026" }, [
    { column: "Category", holds: "Events", gives: "Meals", side: "Category", bankText: V.cafe.bank, change },
  ]);
  propose(finance, tool, program, now, { vendor: V.software.name }, [
    { column: "Category", holds: "Software", gives: "Academic", side: "Category", bankText: V.software.bank, change },
    { column: "Tag", holds: "Excursion", gives: "Music Week", side: null, bankText: V.software.bank, change },
  ]);
}

const monthTab = (finance: FakeSheets, month: number) =>
  finance.tabs.find((t) => parseMonthTab(t.title)?.month === month)!;

/** Under the month's last line, as an import would add it, and in the import record unless it says otherwise. */
function addLine(finance: FakeSheets, { month, date, vendor, euros, category = "", recorded }: Line): void {
  const { grid, title } = monthTab(finance, month);
  const { rowIndex, columns } = findHeader(
    grid.map((r) => r.map((c) => c.text)),
    ["Date", "Vendor", "Amount", "Category"],
  );
  const last = grid.findLastIndex((r, i) => i > rowIndex && (r[columns.Date!]?.text ?? "") !== "");
  const row = grid[rowIndex]!.map(() => cell(""));
  row[columns.Date!] = cell(date);
  row[columns.Vendor!] = cell(vendor);
  row[columns.Amount!] = cell(`€${euros.toFixed(2)}`, euros);
  row[columns.Category!] = cell(category);
  grid.splice(last + 1, 0, row);
  if (recorded === false) return;
  const texts = [`${vendor} ${date}`, date, "", vendor, title];
  finance.tab(LEDGER_TAB).grid.push(texts.map((t, i) => (i === 2 ? cell(String(-euros), -euros) : cell(t))));
}

/** Puts proposals on the vendor's October line, as taking a rule does. */
function propose(
  finance: FakeSheets,
  tool: FakeSheets,
  program: Program,
  now: Date,
  { vendor, date }: { vendor: string; date?: string },
  proposals: readonly RuleProposal[],
): void {
  const { grid, title } = monthTab(finance, 10);
  const { columns } = findHeader(
    grid.map((r) => r.map((c) => c.text)),
    ["Date", "Vendor"],
  );
  const textIn = (row: (typeof grid)[number], column: string) => row[columns[column]!]?.text;
  const at = grid.findIndex(
    (r) => textIn(r, "Vendor") === vendor && (date === undefined || textIn(r, "Date") === date),
  );
  const subject = bankLineSubjects(title, grid, moneyOf(program)).find((l) => l.row === at + 1)?.subject;
  if (!subject) throw new Error(`The demo's October has no line of ${vendor}`);
  for (const holds of proposals) {
    const item: FoundItem = {
      key: { kind: RECHECK_PROPOSAL, subject, fingerprint: proposalFingerprint(holds) },
      month: { year: 2026, month: 10 },
      what: `${vendor}, ${formatDate(subject.date)}`,
      where: title,
      waitFrom: null,
      holds,
    };
    const line = rowOf(lineTexts(newLine(item, localIso(now, 0))), ITEM_COLUMNS);
    tool.tab(ITEMS_TAB).grid.push(line.map((text) => cell(text)));
  }
}
