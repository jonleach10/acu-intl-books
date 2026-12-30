// The list of finance sheets by year (#434): reading its tab, and the questions the rest of the code asks it.
// Synthetic IDs only.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { formatDate, parseDate, toSheetsSerial } from "../src/shared/dates";
import {
  FINANCE_SHEETS_HEADERS,
  FINANCE_SHEETS_TAB,
  type FinanceSheet,
  inboxYearsOf,
  oldestYearOf,
  OPENED_HEADERS,
  openedCells,
  openSheets,
  readFinanceSheets,
  sheetForDate,
} from "../src/shared/finance-sheets/list";
import type { CellInfo } from "../src/shared/sheet-cells";

const ID_2025 = "demo-sheet-2025_AbCdEf";
const ID_2026 = "demo-sheet-2026_AbCdEf";
const ID_2027 = "demo-sheet-2027_AbCdEf";
const link = (id: string): string => `https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`;

type Row = readonly (string | CellInfo)[];
const cells = (rows: readonly Row[]): CellInfo[][] =>
  rows.map((r) => r.map((c) => (typeof c === "string" ? cell(c) : c)));

/** The tab with its header in row 1, so the first row given is row 2: Year, Finance sheet, Finished on. */
const tab = (...rows: Row[]): CellInfo[][] => cells([FINANCE_SHEETS_HEADERS, ...rows]);

function listOf(tabCells: CellInfo[][]): readonly FinanceSheet[] {
  const read = readFinanceSheets(tabCells);
  if (!read.ok) throw new Error(read.problems.map((p) => p.message).join("\n"));
  return read.list;
}

function problemsOf(tabCells: CellInfo[][]): { row: number | null; message: string }[] {
  const read = readFinanceSheets(tabCells);
  return read.ok ? [] : read.problems;
}

describe("the Finance sheets tab", () => {
  it("is named Finance sheets, with Year, Finance sheet and Finished on", () => {
    expect(FINANCE_SHEETS_TAB).toBe("Finance sheets");
    expect([...FINANCE_SHEETS_HEADERS]).toEqual(["Year", "Finance sheet", "Finished on"]);
  });
});

describe("readFinanceSheets", () => {
  it("reads each row's year, sheet and finished date, oldest year first", () => {
    expect(
      listOf(tab(["2027", link(ID_2027), ""], ["2025", ID_2025, "04.03.2026"], ["2026", link(ID_2026), ""])),
    ).toEqual([
      { year: 2025, spreadsheetId: ID_2025, finishedOn: { year: 2026, month: 3, day: 4 } },
      { year: 2026, spreadsheetId: ID_2026, finishedOn: null },
      { year: 2027, spreadsheetId: ID_2027, finishedOn: null },
    ]);
  });

  it("finds the columns by name in any order, below a note, and ignores a column it doesn't know", () => {
    const read = listOf(
      cells([
        ["Support fills this in"],
        ["finished  on", "Note", "FINANCE SHEET", " year "],
        ["", "made by hand", ID_2026, "2026"],
      ]),
    );
    expect(read).toEqual([{ year: 2026, spreadsheetId: ID_2026, finishedOn: null }]);
  });

  it("reads a year and a date entered as a number and a date", () => {
    const serial = toSheetsSerial(parseDate("04.03.2027"));
    const read = listOf(tab([cell("2026", 2026), ID_2026, cell("04/03/2027", serial)], [cell("2027", 2027), ID_2027]));
    expect(read.map((s) => [s.year, s.finishedOn && formatDate(s.finishedOn)])).toEqual([
      [2026, "04.03.2027"],
      [2027, null],
    ]);
  });

  it("reads a link as Settings does: signed in to a second account, and with nothing after the ID", () => {
    const second = `https://docs.google.com/spreadsheets/u/1/d/${ID_2026}/edit`;
    const bare = `https://docs.google.com/spreadsheets/d/${ID_2027}`;
    expect(listOf(tab(["2026", second], ["2027", bare])).map((s) => s.spreadsheetId)).toEqual([ID_2026, ID_2027]);
  });

  it("skips empty rows, one with only a note in an unknown column included", () => {
    const read = listOf(
      cells([
        [...FINANCE_SHEETS_HEADERS, "Note"],
        [],
        ["2026", ID_2026, "", ""],
        [" ", "", "", "next year's goes here"],
        ["", "", "", ""],
        ["2027", ID_2027],
      ]),
    );
    expect(read.map((s) => s.year)).toEqual([2026, 2027]);
  });
});

describe("readFinanceSheets: errors", () => {
  const OK: Row = ["2026", ID_2026, ""];

  it.each(["27", "20270", "2027a", "2,027", "0027", "next year", "2026/27"])("refuses the year %j", (year) => {
    expect(problemsOf(tab(OK, [year, ID_2027, ""]))).toEqual([
      { row: 3, message: "Row 3, Year: It isn't a four-digit year, such as 2027." },
    ]);
  });

  it.each([
    "the 2027 sheet",
    `https://drive.google.com/file/d/${ID_2027}/view`,
    `https://docs.google.com/document/d/${ID_2027}/edit`,
    `https://example.com/spreadsheets/d/${ID_2027}/edit`,
  ])("refuses %j as a sheet", (sheet) => {
    expect(problemsOf(tab(OK, ["2027", sheet, ""]))).toEqual([
      { row: 3, message: "Row 3, Finance sheet: It is neither a finance sheet link nor a spreadsheet ID." },
    ]);
  });

  it.each([
    ["text", cell("in March")],
    ["a day that doesn't exist", cell("31.02.2027")],
    ["another date format", cell("2027-03-04")],
    ["the year alone, a plain number", cell("2027", 2027)],
  ])("refuses a finished date it can't read: %s", (_what, finished) => {
    expect(problemsOf(tab(["2026", ID_2026, finished], ["2027", ID_2027, ""]))).toEqual([
      { row: 2, message: "Row 2, Finished on: It isn't a date written DD.MM.YYYY." },
    ]);
  });

  it.each([
    ["the year's last day", cell("31.12.2026")],
    ["an earlier year", cell("04.03.2025")],
    ["a time, which reads as 30.12.1899", cell("12:00", 0.5)],
    ["an amount, which reads as a day in 1900", cell("€5.00", 5)],
  ])("refuses a finished date before its year was over: %s", (_what, finished) => {
    const read = problemsOf(tab(["2026", ID_2026, finished], ["2027", ID_2027, ""]));
    expect(read.map((p) => p.row)).toEqual([2]);
    expect(read[0]!.message).toMatch(/^Row 2, Finished on: It isn't a date (after 2026 ended|written DD\.MM\.YYYY)\.$/);
  });

  it("takes the first day after its year as a finished date", () => {
    expect(listOf(tab(["2026", ID_2026, "01.01.2027"], ["2027", ID_2027, ""]))[0]!.finishedOn).not.toBeNull();
  });

  it("asks for a year or a sheet left blank, a row with only a finished date included", () => {
    expect(problemsOf(tab(OK, ["2027", "", ""], ["", ID_2027, ""], ["", "", "01.02.2027"]))).toEqual([
      { row: 3, message: "Row 3, Finance sheet: Fill it in." },
      { row: 4, message: "Row 4, Year: Fill it in." },
      { row: 5, message: "Row 5, Year: Fill it in." },
      { row: 5, message: "Row 5, Finance sheet: Fill it in." },
    ]);
  });

  it("refuses a year in two rows, a finished one included", () => {
    expect(problemsOf(tab(["2026", ID_2026, "04.03.2027"], ["2027", ID_2027], ["2026", ID_2025]))).toEqual([
      { row: 4, message: "2026 is in rows 2 and 4: Keep one." },
    ]);
  });

  it("refuses a sheet in two rows, whether written as a link or an ID", () => {
    expect(problemsOf(tab(["2026", ID_2026], ["2027", link(ID_2026)]))).toEqual([
      { row: 3, message: "Rows 2 and 3 name the same finance sheet: Each year has its own." },
    ]);
  });

  it("says once that a whole row is there twice", () => {
    expect(problemsOf(tab(OK, OK))).toEqual([{ row: 3, message: "2026 is in rows 2 and 3: Keep one." }]);
  });

  it("finds a repeat beside another error in the same row", () => {
    expect(problemsOf(tab(OK, ["27", ID_2026], ["2026", "no sheet yet"])).map((p) => p.message)).toEqual([
      "Row 3, Year: It isn't a four-digit year, such as 2027.",
      "Rows 2 and 3 name the same finance sheet: Each year has its own.",
      "Row 4, Finance sheet: It is neither a finance sheet link nor a spreadsheet ID.",
      "2026 is in rows 2 and 4: Keep one.",
    ]);
  });

  it("names every row with an error, and gives no list to act on", () => {
    const read = readFinanceSheets(tab(["26", ID_2026], ["2027", ID_2027, "soon"], ["2025", ID_2025]));
    expect(read).toEqual({
      ok: false,
      problems: [
        { row: 2, message: "Row 2, Year: It isn't a four-digit year, such as 2027." },
        { row: 3, message: "Row 3, Finished on: It isn't a date written DD.MM.YYYY." },
      ],
    });
  });

  it("refuses a list with no rows", () => {
    const none = [{ row: null, message: "The Finance sheets tab has no finance sheet. Call support." }];
    expect(problemsOf(tab())).toEqual(none);
    expect(problemsOf(tab(["", "", ""], []))).toEqual(none);
  });

  it("refuses a list with every year finished, but not while a row that may be open has an error", () => {
    const finished: Row = ["2026", ID_2026, "04.03.2027"];
    expect(problemsOf(tab(finished))).toEqual([
      { row: null, message: "The Finance sheets tab has no open year. Call support." },
    ]);
    expect(problemsOf(tab(finished, ["2027", ""])).map((p) => p.row)).toEqual([3]);
  });

  it.each([
    ["an empty tab", []],
    [
      "no Finished on column",
      [
        ["Year", "Finance sheet"],
        ["2026", ID_2026],
      ],
    ],
    [
      "a column that is there twice",
      [
        ["Year", "Finance sheet", "Finished on", "Year"],
        ["2026", ID_2026],
      ],
    ],
  ])("refuses a tab without its one header row: %s", (_what, rows) => {
    expect(problemsOf(cells(rows))).toEqual([
      {
        row: null,
        message:
          "The Finance sheets tab needs one header row with Year, Finance sheet and Finished on, each once, in its first 10 rows.",
      },
    ]);
  });

  it("never puts a sheet ID in a sentence, whichever column it was pasted in", () => {
    const drive = `https://drive.google.com/file/d/${ID_2027}/view`;
    for (const value of [ID_2027, link(ID_2027), drive]) {
      for (const row of [
        [value, value, value],
        ["2026", value, value],
        ["2027", value, ""],
      ]) {
        const problems = problemsOf(tab(["2026", ID_2026], ["2025", ID_2027], row));
        expect(problems.length).toBeGreaterThan(0);
        for (const { message } of problems) {
          expect(message).not.toContain(ID_2027);
          expect(message).not.toContain(ID_2026);
        }
      }
    }
  });
});

describe("the questions", () => {
  const list = listOf(tab(["2025", ID_2025, "04.03.2026"], ["2026", ID_2026], ["2027", ID_2027]));

  it("openSheets gives the unfinished years, oldest first", () => {
    expect(openSheets(list).map((s) => s.year)).toEqual([2026, 2027]);
  });

  it.each([
    ["31.12.2026", { kind: "open", sheet: { year: 2026, spreadsheetId: ID_2026, finishedOn: null } }],
    ["01.01.2027", { kind: "open", sheet: { year: 2027, spreadsheetId: ID_2027, finishedOn: null } }],
    ["31.12.2025", { kind: "finished" }],
    ["01.01.2025", { kind: "finished" }],
    ["31.12.2024", { kind: "no sheet" }],
    ["01.01.2028", { kind: "no sheet" }],
  ])("sheetForDate answers for %s", (date, answer) => {
    expect(sheetForDate(list, parseDate(date))).toEqual(answer);
  });

  it.each([
    // While both years are open, both inboxes are read, however late in the year it is.
    ["31.12.2026", [2027, 2026]],
    ["01.01.2027", [2027, 2026]],
    ["30.09.2027", [2027, 2026]],
    // A year with no row yet still has its inbox: this year's is always read.
    ["01.01.2028", [2028, 2027, 2026]],
  ])("inboxYearsOf on %s gives this year and every unfinished one, newest first", (today, years) => {
    expect(inboxYearsOf(list, parseDate(today))).toEqual(years);
  });

  it("inboxYearsOf never gives a finished year, even asked about its own last day", () => {
    const early = listOf(tab(["2026", ID_2026, "01.01.2027"], ["2027", ID_2027]));
    expect(inboxYearsOf(early, parseDate("31.12.2026"))).toEqual([2027]);
    expect(inboxYearsOf(early, parseDate("01.01.2027"))).toEqual([2027]);
  });

  it("inboxYearsOf in January, before the new year has a row", () => {
    const only = listOf(tab(["2026", ID_2026]));
    expect(inboxYearsOf(only, parseDate("02.01.2027"))).toEqual([2027, 2026]);
  });

  it("oldestYearOf counts a finished year, whatever the tab's order, and is null with no list", () => {
    const read = listOf(tab(["2027", ID_2027], ["2025", ID_2025, "04.03.2026"], ["2026", ID_2026]));
    expect([oldestYearOf(read), oldestYearOf(null)]).toEqual([2025, null]);
  });
});

describe("which month of a finished year is open for changes", () => {
  const SIX = [...FINANCE_SHEETS_HEADERS, ...OPENED_HEADERS];
  const MARCH = "(3) March 2025";
  const OPEN: Row = ["2026", ID_2026];
  const finished = (...opened: Row): Row => ["2025", ID_2025, "20.02.2026", ...opened];
  const read = (rows: Row[]) => readFinanceSheets(cells(rows), { opened: true });
  const openedIn = (rows: Row[]) => {
    const list = read(rows);
    if (!list.ok) throw new Error(JSON.stringify(list.problems));
    return list.list.map((s) => s.opened);
  };

  it("pins the three columns", () => {
    expect([...OPENED_HEADERS]).toEqual(["Open month", "Opened on", "Opened by"]);
  });

  it("is told of a finished year only: its month's tab, since when and by whom, or null for none", () => {
    const opened = { tab: MARCH, on: { year: 2027, month: 1, day: 12 }, by: "Demo Admin" };
    expect(openedIn([SIX, finished(MARCH, "12.01.2027", "Demo Admin"), OPEN])).toEqual([opened, undefined]);
    expect(openedIn([SIX, finished(), OPEN])).toEqual([null, undefined]);
    expect(openedIn([SIX, finished(MARCH, "soon", ""), OPEN])[0]).toEqual({ tab: MARCH, on: null, by: "" });
    // A year that isn't finished has nothing to open.
    expect(openedIn([SIX, ["2026", ID_2026, "", "(3) March 2026"]])).toEqual([undefined]);
  });

  it.each(["March", "(3) March 2026", "2025", "Cash", "(13) March 2025"])(
    "is none, and stops nothing, while the cell holds %j",
    (month) => expect(openedIn([SIX, finished(month, "12.01.2027", "Demo Admin"), OPEN])).toEqual([null, undefined]),
  );

  it.each([
    ["none of them", FINANCE_SHEETS_HEADERS],
    ["two of them", SIX.slice(0, 5)],
    ["one of them twice", [...SIX, "Open month"]],
  ])("can't be told from a tab with %s, whose list is as ever", (_what, headers) => {
    const rows: Row[] = [[...headers], finished(MARCH, "12.01.2027", "Demo Admin"), OPEN];
    expect(openedIn(rows)).toEqual([undefined, undefined]);
    expect(openedCells(cells(rows), 2025)).toBeNull();
  });

  it("isn't read by whoever doesn't ask: the list is the same with the columns and without", () => {
    const without = readFinanceSheets(cells([[...FINANCE_SHEETS_HEADERS], finished(), OPEN]));
    const beside = readFinanceSheets(cells([SIX, finished(MARCH, "12.01.2027", "Demo Admin"), OPEN]));
    expect(beside).toEqual(without);
    expect(JSON.stringify(beside)).toBe(JSON.stringify(without));
  });

  it("is written in the year's own row, wherever the row and the columns are", () => {
    const moved = ["Opened by", "Year", "Open month", "Finished on", "Finance sheet", "Opened on"];
    const at = openedCells(
      cells([["The list"], moved, ["", "2026", "", "", ID_2026], ["Demo Admin", "2025", MARCH, "20.02.2026", ID_2025]]),
      2025,
    );
    expect(at).toEqual({
      row: 3,
      own: [
        { col: 1, text: "2025" },
        { col: 4, text: ID_2025 },
        { col: 3, text: "20.02.2026" },
      ],
      opened: [
        { col: 2, text: MARCH },
        { col: 5, text: "" },
        { col: 0, text: "Demo Admin" },
      ],
    });
    expect(openedCells(cells([SIX, OPEN]), 2025)).toBeNull();
  });
});
