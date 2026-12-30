// ledger-copy: every finance sheet's hidden import record into the tool spreadsheet's one record. Synthetic data only.

import { describe, expect, it } from "vitest";
import { cell, type FakeSheets } from "../src/sandbox/fakes/sheets";
import type { Ports, SheetsPorts } from "../src/shared/ports";
import { FINANCE_SHEETS_TAB, OPENED_HEADERS } from "../src/shared/finance-sheets/list";
import { AuthError } from "../src/shared/google-errors";
import type { CellInfo } from "../src/shared/sheet-cells";
import { buildLedgerCopyReport, ledgerCopyFinished, ledgerCopySummaryLine } from "../src/tools/ledger-copy/report";
import { hasFailed, LEDGER_TAB, type LedgerCopyResult, runLedgerCopy } from "../src/tools/ledger-copy/run";
import {
  copy,
  FINANCE,
  fp,
  line,
  newLines,
  newNames,
  OLD_2026,
  OLD_2027,
  record,
  type Records,
  SECRET,
  type World,
  world,
  YEARS,
} from "./helpers/ledger-copy";
import { cellsOf } from "./helpers/finance-sheets";
import { logRows } from "./helpers/log-rows";
import { forAllAsync } from "./helpers/property";

const CONTEXT = { today: "2027-01-04", label: "test copy" };
const reportOf = (r: LedgerCopyResult): string => buildLedgerCopyReport(r, CONTEXT).toString();
const summaryOf = (r: LedgerCopyResult): string[] => reportOf(r).match(/^\| .* \| \d+ \|$/gm)!;

/** Everything a run says anywhere: its report, its closing line and the year's log. */
async function said(w: World, r: LedgerCopyResult): Promise<string> {
  const log = (await logRows(w.fakes, w.toolFolder, 2027)).map((row) => Object.values(row).join(" "));
  return [reportOf(r), ledgerCopySummaryLine(r), JSON.stringify(r), ...log].join("\n");
}

/** Nothing of a line: no fingerprint, vendor, amount or file name; and no sheet's ID. */
function expectNothingOfALine(text: string): void {
  for (const secret of [fp("f1"), fp("f3"), "a0b1c2", SECRET.vendor, SECRET.amountText, "…0000", ".csv"])
    expect(text).not.toContain(secret);
  for (const year of YEARS) expect(text).not.toContain(FINANCE[year]);
}

describe("a first copy", () => {
  it("makes the new record in today's format, older year first, each line cell for cell", async () => {
    const w = await world();
    const result = await copy(w);

    expect(result).toMatchObject({ outcome: "copied", refused: [], problems: [], isNewTab: true });
    const tab = w.toolSheet.tab(LEDGER_TAB);
    expect(tab.hidden).toBe(true);
    const old = [OLD_2026(), OLD_2027()];
    const texts = (rows: CellInfo[][]) => rows.map((r) => r.map((c) => c.text));
    expect(texts(tab.grid.slice(0, 4))).toEqual(texts(OLD_2026().slice(0, 4)));
    // The amount is a number and the rest is text, as the import writes them.
    expect(tab.grid.slice(4)).toEqual(old.flatMap((r) => r.slice(4)));
    expect(hasFailed(result)).toBe(false);
  });

  it("takes the earliest start date, whichever year has it", async () => {
    const w = await world({ 2026: record("01.02.2026", []), 2027: record("15.01.2026", []) });
    expect((await copy(w)).outcome).toBe("copied");
    expect(w.toolSheet.tab(LEDGER_TAB).grid[0]![1]!.text).toBe("15.01.2026");
  });

  it("says how many lines each record holds, and leaves a sheet with none out", async () => {
    const w = await world({ 2027: null });
    const result = await copy(w);
    expect(result.sheets).toEqual([
      { year: 2026, lines: 2, copied: 2 },
      { year: 2027, lines: null, copied: 0 },
    ]);
    const report = reportOf(result);
    expect(report).toContain("| 2026 | 2 | 2 |");
    expect(report).toContain("| 2027 | no import record | 0 |");
  });

  it("reads a record from before Purchased was a column, and one whose columns are in another order", async () => {
    const [head, account, blank, header, ...lines] = OLD_2026();
    const short = [head!, account!, blank!, ...[header!, ...lines].map((r) => r.slice(0, 7))];
    const [start, whose, gap, ...rest] = OLD_2027();
    const turned = [start!, whose!, gap!, ...rest.map((r) => [...r].reverse())];
    const w = await world({ 2026: short, 2027: turned });
    expect(await copy(w)).toMatchObject({ outcome: "copied", problems: [] });
    const texts = [...OLD_2026().slice(4), ...OLD_2027().slice(4)].map((r) => r.map((c) => c.text));
    expect(newLines(w)).toEqual(texts);
  });

  it("copies the same from a list that has the app's three columns, and leaves the list as it is", async () => {
    const [plain, wide] = [await world(), await world()];
    const { grid } = wide.toolSheet.tab(FINANCE_SHEETS_TAB);
    grid[0]!.push(...OPENED_HEADERS.map((h) => cell(h)));
    const before = structuredClone(grid);
    expect(await copy(wide)).toEqual(await copy(plain));
    expect(newLines(wide)).toEqual(newLines(plain));
    expect(wide.toolSheet.tab(FINANCE_SHEETS_TAB).grid).toEqual(before);
  });

  it("only reads the finance sheets", async () => {
    const w = await world();
    const before = YEARS.map((y) => cellsOf(w.finance[y]));
    await copy(w);
    expect(YEARS.map((y) => cellsOf(w.finance[y]))).toEqual(before);
    expect(w.fakes.spreadsheets.journal.map((j) => j.id)).not.toContain(FINANCE[2026]);
    expect(w.fakes.spreadsheets.journal.map((j) => j.id)).not.toContain(FINANCE[2027]);
  });

  it("counts rows with no fingerprint and doesn't copy them", async () => {
    const stray = ["", "28.12.2026", "typed by hand"].map((t) => cell(t));
    const w = await world({ 2026: record("01.02.2026", [line(2026, "f1"), [], stray]) });
    expect(await copy(w)).toMatchObject({ strays: 1, problems: [] });
    expect(newNames(w)).toEqual(["f1", "f3"]);
  });

  it("blanks a bank identifier in Vendor or Source, as the app's import does, and counts the line", async () => {
    const iban = "DE00123456780000000000";
    const w = await world({
      2026: record("01.02.2026", [line(2026, "f1", { vendor: `Shop ${iban}` }), line(2026, "f2", { source: iban })]),
    });
    const result = await copy(w);
    expect(result).toMatchObject({ blanked: 2, problems: [] });
    expect(newLines(w).map((r) => [r[3], r[6]])).toEqual([
      ["Shop …", "DE…0000_EUR_30-12-2026_1000.csv"],
      [SECRET.vendor, "…"],
      [SECRET.vendor, "DE…0000_EUR_30-12-2026_1000.csv"],
    ]);
    // The blanked lines are the same lines the next time.
    expect(await copy(w)).toMatchObject({ outcome: "nothing to copy", problems: [], blanked: 0 });
  });
});

describe("refused, with nothing written", () => {
  const formula: CellInfo = { ...cell("Shop"), formula: true };
  const withCell = (at: number, c: CellInfo): CellInfo[] => line(2026, "f1").map((old, i) => (i === at ? c : old));
  const reversed = (rows: CellInfo[][]): CellInfo[][] => [
    ...rows.slice(0, 3),
    ...rows.slice(3).map((r) => [...r].reverse()),
  ];
  const cases: [string, Records, string][] = [
    [
      "two records for different accounts",
      { 2027: record("01.01.2027", [], "…9876") },
      "2026's and 2027's import records are for different accounts.",
    ],
    [
      "a start date that can't be read",
      { 2026: record("in spring", []) },
      "2026's import record: Its start date, in B1, can't be read.",
    ],
    [
      "an account that can't be read",
      { 2027: record("01.01.2027", [], "") },
      "2027's import record: Its account, in B2, isn't the last four characters of one.",
    ],
    [
      "a whole account number typed in",
      { 2027: record("01.01.2027", [], "DE00123456780000000000") },
      "2027's import record: Its account, in B2, isn't the last four characters of one.",
    ],
    ["a header that can't be read", { 2026: [[cell("Moved")]] }, "2026's import record: Its header row can't be read."],
    [
      "a line booked in another year",
      { 2026: record("01.02.2026", [line(2026, "f1"), line(2026, "f2", { date: "02.01.2027" })]) },
      "2026's import record, row 6: the booking date isn't in 2026.",
    ],
    [
      "a booking date that can't be read",
      { 2026: record("01.02.2026", [line(2026, "f1", { date: "2026-12-28" })]) },
      "2026's import record, row 5: the booking date isn't in 2026.",
    ],
    [
      "one fingerprint in two sheets",
      { 2027: record("01.01.2027", [line(2027, "f3"), line(2027, "f2"), line(2027, "f1")]) },
      "2027's import record, rows 6 and 7: the same fingerprint is in 2026's.",
    ],
    [
      "a formula in a line",
      { 2026: record("01.02.2026", [withCell(3, formula)]) },
      "2026's import record: In row 5, a cell holds a formula, a chip, or a number outside Amount, which no import writes.",
    ],
    [
      "a number where the import writes text",
      { 2026: record("01.02.2026", [withCell(3, cell("365", 365))]) },
      "2026's import record: In row 5, a cell holds a formula, a chip, or a number outside Amount, which no import writes.",
    ],
    [
      "a line above the header, as a sort by hand leaves it",
      { 2027: [...record("01.01.2027", []).slice(0, 3), line(2027, "f3"), ...record("", [line(2027, "f4")]).slice(3)] },
      "2027's import record: In row 4, a line is above the header row, where no import looks.",
    ],
    [
      "the start date's row among the lines, as a sort by hand leaves it",
      { 2027: [...record("", []).slice(1), ...record("01.01.2027", []).slice(0, 1), line(2027, "f3")] },
      "2027's import record: In row 4, the fingerprint isn't one an import writes.",
    ],
    [
      "a fingerprint that was cut short",
      { 2026: record("01.02.2026", [withCell(0, cell(fp("f1").slice(0, 40)))]) },
      "2026's import record: In row 5, the fingerprint isn't one an import writes.",
    ],
    [
      "a new record with a fingerprint that was cut short",
      { next: record("01.02.2026", [withCell(0, cell(fp("f1").slice(0, 40)))]) },
      "The tool spreadsheet's import record: In row 5, the fingerprint isn't one an import writes.",
    ],
    ["no record anywhere", { 2026: null, 2027: null }, "No finance sheet in the list has an import record to copy."],
    [
      "a new record for another account",
      { next: record("01.02.2026", [], "…9876") },
      "The tool spreadsheet's import record: It is for another account than 2026's.",
    ],
    [
      "a new record that starts later",
      { next: record("01.03.2026", []) },
      "The tool spreadsheet's import record: It starts later than the finance sheets' records do. Change its B1 to 01.02.2026 by hand.",
    ],
    [
      "a new record with its columns in another order",
      { next: reversed(OLD_2026()) },
      "The tool spreadsheet's import record: Its columns aren't the import's, in the import's order.",
    ],
  ];

  it.each(cases)("%s", async (_what, records, why) => {
    for (const dryRun of [true, false]) {
      const w = await world(records);
      const before = cellsOf(w.toolSheet);
      const result = await copy(w, { dryRun });
      expect(result).toMatchObject({ outcome: "refused", refused: [why] });
      expect(result.sheets.map((s) => s.copied)).toEqual([0, 0]);
      expect(cellsOf(w.toolSheet)).toEqual(before);
      expect(w.toolSheet.batches).toEqual([]);
      expect([hasFailed(result), ledgerCopyFinished(result)]).toEqual([true, null]);
      expect(reportOf(result)).toContain(why);
      expect(await said(w, result)).not.toMatch(/9876|DE00|…0000|a0b1c2|in spring/);
    }
  });

  it("still says how many lines each record holds", async () => {
    const w = await world({ 2027: record("01.01.2027", [line(2027, "f3")], "…9876") });
    expect((await copy(w)).sheets.map((s) => s.lines)).toEqual([2, 1]);
  });

  it("a tool spreadsheet with no list, or one with a row to fix", async () => {
    const w = await world();
    w.toolSheet.tab(FINANCE_SHEETS_TAB).grid[1]![0] = cell("next year");
    expect((await copy(w)).refused).toEqual(["Finance sheets: Row 2, Year: It isn't a four-digit year, such as 2027."]);
    w.toolSheet.tabs = [];
    expect((await copy(w)).refused).toEqual(["The tool spreadsheet has no Finance sheets tab. Run tool-setup first."]);
  });

  it("a live copy that isn't logged", async () => {
    const w = await world();
    const openFinanceSheet = async () => w.finance[2026];
    const ports = {
      tool: w.toolSheet,
      openFinanceSheet,
      isItsSheet: () => true,
      mustBeListed: [],
      others: [],
      openUnlisted: openFinanceSheet,
    };
    const result = await runLedgerCopy(ports, { dryRun: false });
    expect(result.refused).toEqual(["This copy isn't logged, so it can't be made."]);
    expect(w.toolSheet.batches).toEqual([]);
  });

  it("a list with a sheet of the other kind, a test copy's in production's list or the other way round", async () => {
    const w = await world();
    for (const dryRun of [true, false]) {
      const result = await copy(w, { dryRun, notIts: 2027 });
      expect(result.refused).toEqual([
        expect.stringMatching(/^Finance sheets: 2027's sheet doesn't go with this tool/),
      ]);
      expect(result.sheets).toEqual([]);
    }
    expect(w.toolSheet.batches).toEqual([]);
  });

  it("a list without the folder's own sheet, whose lines would be left out with no word", async () => {
    const w = await world();
    for (const dryRun of [true, false]) {
      const result = await copy(w, { dryRun, mustBeListed: [...Object.values(FINANCE), "finance-2028"] });
      expect(result.refused).toEqual([
        "Finance sheets: The finance sheet of this folder's config.json isn't in the list, so its lines would be left out. Run tool-setup --from-config in this folder first.",
      ]);
      expect(result.refused.join()).not.toContain("finance-2028");
      expect(hasFailed(result)).toBe(true);
    }
    expect(w.toolSheet.batches).toEqual([]);
  });

  it("a run told to stop before it writes", async () => {
    const w = await world();
    const result = await copy(w, { shouldStop: () => true });
    expect(result).toMatchObject({ outcome: "refused", refused: ["The run was stopped before it wrote anything."] });
    expect(result.sheets.map((s) => s.copied)).toEqual([0, 0]);
    expect(w.toolSheet.batches).toEqual([]);
  });
});

describe("another finance sheet that config.json names and the list doesn't", () => {
  const others = ["finance-other-1", "finance-other-2"];
  /** Gives the unlisted sheets their tabs; one with a record has it hidden, as the import makes it. */
  async function unlisted(w: World, tabs: string[][]): Promise<void> {
    for (const [i, titles] of tabs.entries()) {
      for (const title of titles) {
        const cells = title === LEDGER_TAB ? record("01.01.2025", []) : [];
        await w.fakes.sheet(others[i]!).addTab(title, cells, { hidden: title === LEDGER_TAB });
      }
    }
  }

  it("goes on without two sheets of an older year that hold no record, and the report says so", async () => {
    const w = await world();
    // One with month tabs, and one with none.
    await unlisted(w, [["Archive", "(11) November 2025", "(12) December 2025"], ["Sheet1"]]);
    const before = others.map((id) => cellsOf(w.fakes.sheet(id)));
    for (const dryRun of [true, false]) {
      const result = await copy(w, { dryRun, others });
      expect(result).toMatchObject({ outcome: dryRun ? "dry run" : "copied", problems: [] });
      expect(result.sheets.map((s) => [s.year, s.copied])).toEqual([
        [2026, 2],
        [2027, 1],
      ]);
      expect(reportOf(result)).toContain(
        "config.json names 2 finance sheet(s) that aren't in the list. They have no import record, so there was nothing to copy from them: 2025's; the one in place 2 of \"otherSpreadsheetIds\", which has no month tab, so check that its ID is right.",
      );
      expect(await said(w, result)).not.toContain("finance-other");
    }
    expect(newNames(w)).toEqual(["f1", "f2", "f3"]);
    // Only their tabs' names were read.
    expect(others.map((id) => cellsOf(w.fakes.sheet(id)))).toEqual(before);
    expect(others.map((id) => w.fakes.sheet(id).reads.size)).toEqual([0, 0]);
  });

  it("goes on without a second sheet of a year that the list has as finished", async () => {
    const w = await world();
    w.toolSheet.tab(FINANCE_SHEETS_TAB).grid.push([cell("2025"), cell("finance-2025"), cell("31.03.2026")]);
    await unlisted(w, [["(12) December 2025"]]);
    expect(await copy(w, { others: others.slice(0, 1) })).toMatchObject({
      outcome: "copied",
      leftOut: [{ place: 1, year: 2025 }],
    });
  });

  const OPEN_YEAR =
    "Finance sheets: 2028's finance sheet, which config.json names, isn't in the list, so its lines would be left out. Run tool-setup --from-config from 2028's folder first.";
  it.each<[string, string[], string]>([
    ["a newer year's with a record", ["(1) January 2028", LEDGER_TAB], OPEN_YEAR],
    ["a newer year's, not imported yet", ["(1) January 2028"], OPEN_YEAR],
    [
      // tool-setup would add no row for it, so the message doesn't send support there.
      "an older year's that goes on into an open year, which the list has another sheet for",
      ["(12) December 2025", "(1) January 2026"],
      "Finance sheets: The finance sheet in place 1 of config.json's \"otherSpreadsheetIds\" isn't in the list, and its latest month tab is of 2026, which has another finance sheet in the list. Find out which sheet it is first.",
    ],
    [
      "one with a record and no month tab",
      ["Sheet1", LEDGER_TAB],
      "Finance sheets: The finance sheet in place 1 of config.json's \"otherSpreadsheetIds\" isn't in the list and has an import record, but no month tab that says its year. Find out which year it is first.",
    ],
  ])("refuses %s, with nothing written", async (_what, tabs, why) => {
    const w = await world();
    await unlisted(w, [tabs]);
    for (const dryRun of [true, false]) {
      const result = await copy(w, { dryRun, others: others.slice(0, 1) });
      expect(result).toMatchObject({ outcome: "refused", refused: [why] });
      expect(hasFailed(result)).toBe(true);
    }
    expect(w.toolSheet.batches).toEqual([]);
  });

  it("refuses a forgotten year that is older than every listed one, by its record", async () => {
    const w = await world();
    const { grid } = w.toolSheet.tab(FINANCE_SHEETS_TAB);
    grid.splice(
      grid.findIndex((r) => r[0]?.text === "2026"),
      1,
    );
    const result = await copy(w, { mustBeListed: [FINANCE[2027]], others: [FINANCE[2026]] });
    expect(result.refused).toEqual([
      "Finance sheets: 2026's finance sheet, which config.json names, isn't in the list and has an import record, whose lines would be left out. Only if 2026 is still open, run tool-setup --from-config from its folder first. A finished year stays off the list: find out where its record comes from.",
    ]);
    expect(w.toolSheet.batches).toEqual([]);
  });

  it("stops at one that can't be read, and says which, never its ID", async () => {
    const w = await world();
    await unlisted(w, [["(12) December 2025"], []]);
    w.fakes.sheet(others[1]!).listTabs = async () => {
      throw Object.assign(new Error(`GET ${others[1]}`), { status: 403 });
    };
    await expect(copy(w, { others })).rejects.toThrow(
      /^The finance sheet in place 2 of config\.json's "otherSpreadsheetIds" couldn't be read \(Google answered 403\)\.$/,
    );
    expect(w.toolSheet.batches).toEqual([]);
  });
});

describe("with a record in the tool spreadsheet already", () => {
  it("adds only the lines it lacks, after the ones it has, and changes none", async () => {
    // As after a first import in the app: a line that no finance sheet's record has.
    const app = line(2027, "e9", { at: "2027-01-03T10:00:00.000Z" });
    const w = await world({ next: record("01.02.2026", [line(2026, "f2", { amount: 50 }), app]) });
    const before = structuredClone(w.toolSheet.tab(LEDGER_TAB).grid);

    const result = await copy(w);

    expect(result).toMatchObject({ outcome: "copied", problems: [], isNewTab: false, alreadyIn: 1, onlyInNew: 1 });
    expect(result.sheets.map((s) => s.copied)).toEqual([1, 1]);
    expect(w.toolSheet.tab(LEDGER_TAB).grid.slice(0, 6)).toEqual(before);
    expect(newNames(w)).toEqual(["f2", "e9", "f1", "f3"]);
    expect(reportOf(result)).toContain("| Lines only the new record has, left alone | 1 |");
  });

  it("writes nothing the second time", async () => {
    const w = await world();
    await copy(w);
    const batches = w.toolSheet.batches.length;
    const again = await copy(w);
    expect(again).toMatchObject({ outcome: "nothing to copy", problems: [], alreadyIn: 3, isNewTab: false });
    expect(w.toolSheet.batches).toHaveLength(batches);
    expect(ledgerCopyFinished(again)).toBe(
      "Copied 0 line(s) from 2 import record(s); 3 already in the new one; 0 problem(s)",
    );
  });

  it("leaves it alone once support has removed the old ones", async () => {
    const w = await world({ 2026: null, 2027: null, next: OLD_2026() });
    expect(await copy(w)).toMatchObject({ outcome: "nothing to copy", problems: [], onlyInNew: 2 });
  });

  it("counts lines with one fingerprint, and copies the one that isn't there", async () => {
    const [early, late] = ["2026-12-29T10:00:00.000Z", "2026-12-30T10:00:00.000Z"];
    const twins = [line(2026, "f1", { at: early }), line(2026, "f1", { at: late })];
    for (const [i, other] of [
      [0, late],
      [1, early],
    ] as const) {
      const w = await world({ 2026: record("01.02.2026", twins), next: record("01.02.2026", [twins[i]!]) });
      expect(await copy(w)).toMatchObject({ outcome: "copied", problems: [], alreadyIn: 1 });
      expect(newLines(w).map((r) => r[5])).toEqual([twins[i]![5]!.text, other, "2027-12-30T10:00:00.000Z"]);
    }
  });

  it("copies no second line for a fingerprint it holds with other cells, and says so, dry and live", async () => {
    const mine = line(2026, "f1", { at: "2027-01-03T10:00:00.000Z" });
    const w = await world({ next: record("01.02.2026", [mine]) });
    const dry = await copy(w, { dryRun: true });
    const live = await copy(w);
    const why =
      "2026's import record, row 5: the new import record has the fingerprint, but another cell of the line isn't the same. Neither was changed.";
    expect([dry.problems, live.problems]).toEqual([[why], [why]]);
    expect([hasFailed(dry), hasFailed(live)]).toEqual([true, true]);
    expect(newNames(w)).toEqual(["f1", "f2", "f3"]);
    expect(w.toolSheet.tab(LEDGER_TAB).grid[4]).toEqual(mine);
  });

  it("finds a record that was copied twice, dry and live, and leaves it alone", async () => {
    const w = await world();
    await copy(w);
    const { grid } = w.toolSheet.tab(LEDGER_TAB);
    grid.push(...structuredClone(grid.slice(4)));
    // A bank line like an old one that the app imported later has a time of its own.
    grid.push(line(2027, "f3", { at: "2027-01-03T10:00:00.000Z", purchased: "01.01.2027 09:12:05" }));
    const before = structuredClone(grid);
    const twice = "the new import record holds the line more often, as if it was copied twice. Nothing was changed.";
    for (const dryRun of [true, false]) {
      const result = await copy(w, { dryRun });
      expect(result.problems).toEqual([
        `2026's import record, rows 5 and 6: ${twice}`,
        `2027's import record, row 5: ${twice}`,
      ]);
      expect([hasFailed(result), result.onlyInNew]).toEqual([true, 4]);
      expectNothingOfALine(await said(w, result));
    }
    expect(w.toolSheet.tab(LEDGER_TAB).grid).toEqual(before);
  });

  it("takes a line like an old one that the app imported later for one of its own", async () => {
    const w = await world();
    await copy(w);
    w.toolSheet.tab(LEDGER_TAB).grid.push(line(2026, "f1", { at: "2027-01-03T10:00:00.000Z" }));
    expect(await copy(w)).toMatchObject({ outcome: "nothing to copy", problems: [], onlyInNew: 1 });
  });

  it("holds each fingerprint as often as the fuller side did, whatever the two held", async () => {
    const names = ["b1", "b2", "b3"];
    await forAllAsync(
      { seed: 609, runs: 60 },
      (g) => ({ old: g.array(0, 6, () => g.pick(names)), next: g.array(0, 6, () => g.pick(names)) }),
      async ({ old, next }) => {
        const lines = (list: string[]) => list.map((n) => line(2026, n));
        const w = await world({
          2026: record("01.02.2026", lines(old)),
          2027: null,
          next: record("01.02.2026", lines(next)),
        });
        const { problems } = await copy(w);
        const count = (list: string[], name: string) => list.filter((n) => n === name).length;
        // These lines are the same in every cell, so more of one than the old record has is one copied twice.
        const isTwice = names.some((n) => count(old, n) > 0 && count(next, n) > count(old, n));
        expect(problems).toEqual(isTwice ? [expect.stringContaining("as if it was copied twice")] : []);
        expect(newNames(w).slice(0, next.length)).toEqual(next);
        for (const name of names) expect(count(newNames(w), name)).toBe(Math.max(count(old, name), count(next, name)));
      },
    );
  });
});

describe("a dry run", () => {
  it.each<[string, Records]>([
    ["a first copy", {}],
    ["one that adds what is missing", { next: record("01.02.2026", [line(2026, "f1"), line(2027, "e9")]) }],
    ["one with nothing to copy", { next: record("01.02.2026", [...OLD_2026().slice(4), ...OLD_2027().slice(4)]) }],
  ])("writes nothing, and its Summary is the live run's: %s", async (_what, records) => {
    const w = await world(records);
    const before = w.fakes.spreadsheets.journal.length;
    const dry = await copy(w, { dryRun: true });
    expect(w.fakes.spreadsheets.journal).toHaveLength(before);
    expect(dry.outcome).toBe("dry run");
    expect(reportOf(dry)).toContain("Dry run: nothing written.");
    expect(summaryOf(dry)).toHaveLength(10 + 2);
    expect(summaryOf(dry)).toEqual(summaryOf(await copy(w)));
  });
});

describe("the check afterwards", () => {
  const spoiled: [string, (tab: ReturnType<FakeSheets["tab"]>) => void, string][] = [
    [
      "a cell that landed differently",
      ({ grid }) => void (grid[5]![5] = cell("another time")),
      "2026's import record, row 6: the new import record has the fingerprint, but another cell of the line isn't the same. Neither was changed.",
    ],
    [
      "a line that is missing",
      ({ grid }) => void grid.pop(),
      "2027's import record, row 5: not in the new import record after the copy.",
    ],
    [
      "lines in another order",
      ({ grid }) => void grid.push(...grid.splice(4, 1)),
      "The new import record isn't the lines it had before with the copied ones after them, in their order.",
    ],
    [
      "a start date that landed differently",
      ({ grid }) => void (grid[0]![1] = cell("02.02.2026")),
      "The new import record's start date, account or header isn't as it was written.",
    ],
    [
      "a tab that shows",
      (tab) => void (tab.hidden = false),
      "The new import record's tab should be hidden, but it isn't.",
    ],
  ];

  it.each(spoiled)("finds %s", async (_what, spoil, why) => {
    const w = await world();
    w.toolSheet.afterWrite = (s) => spoil(s.tab(LEDGER_TAB));
    const result = await copy(w);
    expect(result.outcome).toBe("copied");
    expect(result.problems).toContain(why);
    expect(hasFailed(result)).toBe(true);
    expectNothingOfALine(await said(w, result));
  });

  it("says the lines weren't checked when they can't be read again", async () => {
    const w = await world();
    w.toolSheet.afterWrite = () => {
      w.finance[2027].listTabs = async () => {
        throw Object.assign(new Error(`no ${FINANCE[2027]}`), { status: 503 });
      };
    };
    const result = await copy(w);
    expect(result.outcome).toBe("copied");
    expect(result.problems).toEqual([
      "The lines were copied, but not checked. 2027's finance sheet couldn't be read (Google answered 503). Run it again: it compares both sides and copies nothing twice.",
    ]);
  });
});

/** The world's ports, whose nth write of any spreadsheet fails, applied or not. */
function stopping(w: World, stop: { at: number; applied: boolean } | null): { ports: Ports; writes: () => number } {
  let writes = 0;
  const failing =
    <A extends unknown[], R>(write: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      writes++;
      if (writes !== stop?.at) return write(...args);
      if (stop.applied) await write(...args);
      throw new Error("socket hang up");
    };
  const openSheets = async ({ id }: { id: string }): Promise<SheetsPorts> => {
    const inner = w.fakes.sheet(id);
    return {
      overview: () => inner.overview(),
      listTabs: () => inner.listTabs(),
      contents: (part) => inner.contents(part),
      readCells: (title, range) => inner.readCells(title, range),
      readTabs: (titles) => inner.readTabs(titles),
      readValidation: (title, column) => inner.readValidation(title, column),
      writeCells: failing((sheetId, cells) => inner.writeCells(sheetId, cells)),
      batchUpdate: failing((requests) => inner.batchUpdate(requests)),
      addTab: failing((title) => inner.addTab(title)),
    };
  };
  return { ports: { ...w.fakes, openSheets }, writes: () => writes };
}

describe("a stop at each write", () => {
  it.each<[string, Records]>([
    ["a first copy", {}],
    ["one that adds to a record", { next: record("01.02.2026", [line(2026, "f1"), line(2027, "e9")]) }],
  ])("leaves what running it again completes: %s", async (_what, records) => {
    const whole = await world(records);
    const counting = stopping(whole, null);
    await copy(whole, { ports: counting.ports });
    const wanted = cellsOf(whole.toolSheet)[LEDGER_TAB];
    // At least the log's own rows and the copy.
    expect(counting.writes()).toBeGreaterThanOrEqual(3);

    const outcomes: string[] = [];
    for (let at = 1; at <= counting.writes(); at++) {
      for (const applied of [false, true]) {
        const w = await world(records);
        const { ports } = stopping(w, { at, applied });
        // The run's own first log row comes before the copy, and stops the command itself.
        const stopped = await copy(w, { ports }).catch(() => null);
        if (stopped !== null) {
          expect(stopped).toMatchObject({ outcome: "not known", isNewTab: false });
          expect([hasFailed(stopped), ledgerCopyFinished(stopped)]).toEqual([true, null]);
        }
        const again = await copy(w, { run: "20270104-110000-d4e5f6" });
        expect(again.problems).toEqual([]);
        outcomes.push(again.outcome);
        expect(cellsOf(w.toolSheet)[LEDGER_TAB]).toEqual(wanted);
      }
    }
    // Only the copy's own write, applied before it failed, leaves nothing to do.
    expect(outcomes.filter((o) => o === "nothing to copy")).toHaveLength(1);
    expect(outcomes.at(-1)).toBe("nothing to copy");
  });
});

describe("the log and the errors", () => {
  it("logs the copy before it is made, as one row for its lines, as the import logs its own", async () => {
    const w = await world();
    const result = await copy(w);

    const log = (await w.fakes.drive.findSpreadsheet(w.toolFolder, "Log 2027"))!;
    expect(w.fakes.spreadsheets.journal.slice(-2).map((j) => j.id)).toEqual([log, w.tool.id]);
    const rows = (await logRows(w.fakes, w.toolFolder, 2027)).filter((r) => r.Change !== "");
    // The four rows above the lines count too, as when an import starts a record.
    expect(rows.map((r) => [r.Kind, r.Where, r.Tab, r.Row, r["New value"], r.Masked])).toEqual([
      ["tab added", "Tool spreadsheet", LEDGER_TAB, "", "", ""],
      ["row added", "Tool spreadsheet", LEDGER_TAB, "", "7 lines", ""],
    ]);
    expect(new Set(rows.map((r) => r.Change)).size).toBe(1);
    expectNothingOfALine(await said(w, result));
  });

  it("copies nothing when the log can't take its row", async () => {
    const w = await world();
    // The year's log is made first, so the second write is the copy's own log rows.
    await copy(w, { shouldStop: () => true });
    const { ports } = stopping(w, { at: 2, applied: false });
    expect((await copy(w, { ports })).outcome).toBe("not known");
    expect(w.toolSheet.batches).toEqual([]);
  });

  it("never quotes what Google says of a failed write", async () => {
    const w = await world();
    w.toolSheet.throwOnBatch = Object.assign(new Error(`Invalid value "${SECRET.vendor}" ${fp("f1")}`), {
      status: 400,
    });
    const result = await copy(w);
    expect(result).toMatchObject({ outcome: "not copied", isNewTab: false });
    expect(result.sheets.map((s) => s.copied)).toEqual([0, 0]);
    expect(result.problems).toEqual([
      "The write was refused (Google answered 400), so no line was copied. Run it again: it copies only what is missing.",
    ]);
    expectNothingOfALine(await said(w, result));
  });

  it("names the year of a finance sheet that can't be read, never its ID, and passes a sign-in to fix on", async () => {
    const w = await world();
    const failWith = (err: Error) => {
      w.finance[2026].listTabs = async () => {
        throw err;
      };
    };
    failWith(Object.assign(new Error(`GET ${FINANCE[2026]}`), { status: 403 }));
    await expect(copy(w)).rejects.toThrow(/^2026's finance sheet couldn't be read \(Google answered 403\)\.$/);
    failWith(new AuthError("Sign in again."));
    await expect(copy(w)).rejects.toThrow(AuthError);
    expect(w.toolSheet.batches).toEqual([]);
  });
});

describe("the report", () => {
  it("warns about the command line and says who removes the old records, whatever came of the run", async () => {
    const results = [
      await copy(await world()),
      await copy(await world(), { dryRun: true }),
      await copy(await world({ 2026: null, 2027: null })),
    ];
    for (const result of results) {
      const report = reportOf(result);
      expect(report).toContain("Never import from the command line after the first import in the app.");
      expect(report).toContain(
        "Support removes them by hand after the first clean import in the app, and only once a new dry run of this copy finds 0 lines to copy and 0 problems.",
      );
    }
  });

  it("holds nothing of a line, and no sheet's ID", async () => {
    const w = await world();
    for (const dryRun of [true, false]) expectNothingOfALine(await said(w, await copy(w, { dryRun })));
  });
});
