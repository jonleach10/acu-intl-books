// A year's log in use that a person changed by hand: the next run goes on with it. Each edit here also went on before a
// half-made log could be finished, so none may be refused now. The file imports nothing newer than the log itself, so it
// runs on that older store too. Hidden or filtered rows and columns aren't here: Google gives their cells like any other.
// On the fakes; synthetic data.

import { describe, expect, it } from "vitest";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell, type FakeSheets } from "../src/sandbox/fakes/sheets";
import { LOG_COLUMNS, LOG_TAB } from "../src/shared/log/format";
import type { CellInfo } from "../src/shared/sheet-cells";
import { withLog } from "../src/shared/write-path/run";
import { DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./helpers/log-rows";

const NEXT = "20261114-153005-bbbbbb";

/** A log with its header, its `log made` row, a run's two rows and one change. */
async function inUse() {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z") });
  const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
  const first = withLog(fakes, demoContext(tool));
  await first.start();
  await (await first.openDrive()).createFolder(toolFolder, "October");
  await first.finish("Made 1 folder");
  const file = fakes.drive.files.find((f) => f.folderId === toolFolder && f.name === "Log 2026")!;
  return { fakes, tool, sheet: fakes.sheet(file.id) };
}

const grid = (s: FakeSheets): CellInfo[][] => s.tab(LOG_TAB).grid;
const filled = (s: FakeSheets) =>
  grid(s)
    .map((r) => r.map((c) => c.text))
    .filter((r) => r.some((t) => t !== ""));
const at = (name: (typeof LOG_COLUMNS)[number]) => LOG_COLUMNS.indexOf(name);

const eachRow = (s: FakeSheets, edit: (row: CellInfo[]) => void): void => grid(s).forEach(edit);
const clearColumn = (s: FakeSheets, col: number): void => eachRow(s, (r) => void (r[col] = cell("")));
const deleteColumn = (s: FakeSheets, col: number): void => eachRow(s, (r) => void r.splice(col, 1));
const moveColumn = (s: FakeSheets, from: number, to: number): void =>
  eachRow(s, (r) => void r.splice(to, 0, ...r.splice(from, 1)));
const clearRows = (s: FakeSheets, from: number): void =>
  grid(s).forEach((r, i) => void (i >= from && r.fill(cell(""))));

type Edit = (sheet: FakeSheets) => unknown;

const COLUMN_EDITS: [string, Edit][] = [
  ["nothing", () => {}],
  ["an empty column put in front", (s) => eachRow(s, (r) => void r.unshift(cell("")))],
  ["a column of ticks put in front", (s) => eachRow(s, (r) => void r.unshift(cell("FALSE")))],
  ["a column put between Time and Run", (s) => eachRow(s, (r) => void r.splice(1, 0, cell("")))],
  ["a column added at the right", (s) => eachRow(s, (r) => void r.push(cell("mine")))],
  ["the Person column moved to the front", (s) => moveColumn(s, at("Person"), 0)],
  ["the Time column moved to the end", (s) => moveColumn(s, at("Time"), LOG_COLUMNS.length - 1)],
  ["the Run column moved to the end", (s) => moveColumn(s, at("Run"), LOG_COLUMNS.length - 1)],
  ["the Time column cleared", (s) => clearColumn(s, at("Time"))],
  ["the Time column deleted", (s) => deleteColumn(s, at("Time"))],
  ["the Run column cleared", (s) => clearColumn(s, at("Run"))],
  ["the Run column deleted", (s) => deleteColumn(s, at("Run"))],
  ["the Time and Run columns deleted", (s) => [1, 0].forEach((col) => deleteColumn(s, col))],
];

const EDITS: [string, Edit][] = [
  ...COLUMN_EDITS,
  // Again with no header, whose names would tell the log too.
  ...COLUMN_EDITS.map(([what, edit]): [string, Edit] => [
    `${what}, and the header deleted`,
    (s) => [edit(s), grid(s).splice(0, 1)],
  ]),
  // Rows.
  ["sorted by time, newest first", (s) => grid(s).splice(1, 9, ...grid(s).slice(1).reverse())],
  ["sorted whole, the header now last", (s) => grid(s).reverse()],
  ["the first row cleared", (s) => void grid(s)[0]!.fill(cell(""))],
  ["the first two rows cleared", (s) => [0, 1].forEach((i) => grid(s)[i]!.fill(cell("")))],
  ["the first two rows deleted", (s) => grid(s).splice(0, 2)],
  ["three title rows put above", (s) => grid(s).splice(0, 0, [cell("Our log")], [], [])],
  ["the header moved down one row", (s) => grid(s).splice(1, 0, ...grid(s).splice(0, 1))],
  ["the header's words changed", (s) => void (grid(s)[0] = LOG_COLUMNS.map((_, i) => cell(`Column ${i}`)))],
  // Every row cleared or deleted, and what is left beside them.
  ["every row under the header cleared", (s) => clearRows(s, 1)],
  ["every row under the header deleted", (s) => grid(s).splice(1)],
  ["every row cleared", (s) => clearRows(s, 0)],
  ["every row deleted", (s) => grid(s).splice(0)],
  [
    "every row under the header cleared, and a line typed there",
    (s) => [clearRows(s, 1), (grid(s)[2]![0] = cell("x"))],
  ],
  ["every row under a changed header cleared", (s) => [clearRows(s, 1), (grid(s)[0]![0] = cell("When"))]],
  ["every row under a header with a column more cleared", (s) => [clearRows(s, 1), grid(s)[0]!.push(cell("Later"))]],
  ["every row under a header with a column in front cleared", (s) => [clearRows(s, 1), grid(s)[0]!.unshift(cell(""))]],
  ["every row under a header lower down cleared", (s) => [clearRows(s, 1), grid(s).unshift([cell("")])]],
  ["every row under the header cleared, beside a tab of notes", (s) => [clearRows(s, 1), notes(s)]],
  ["every row cleared, beside a tab of notes", (s) => [clearRows(s, 0), notes(s)]],
  ["every row under the header cleared, and a note left", (s) => [clearRows(s, 1), (s.tab(LOG_TAB).unseen = true)]],
  ["every row cleared, and a note left", (s) => [clearRows(s, 0), (s.tab(LOG_TAB).unseen = true)]],
  ["every row cleared, and spaces typed", (s) => [clearRows(s, 0), (grid(s)[0]![0] = cell(" "))]],
  // Tabs, and what shows no text.
  ["a tab of notes added", (s) => notes(s)],
  [
    "an empty tab put in front",
    (s) => s.tabs.unshift({ ...structuredClone(s.tab(LOG_TAB)), sheetId: 99, title: "Sheet2", grid: [] }),
  ],
  ["the tab hidden", (s) => (s.tab(LOG_TAB).hidden = true)],
  ["a note on the log", (s) => (s.tab(LOG_TAB).unseen = true)],
  ["the tab renamed, and a new one named Log", (s) => [(s.tab(LOG_TAB).title = "Old log"), void s.addTab(LOG_TAB)]],
];
const notes = (s: FakeSheets) => void s.addTab("Notes", [[cell("Call support")]]);

describe("a log in use that somebody changed by hand", () => {
  it.each(EDITS)("is gone on with: %s", async (_what, edit) => {
    const { fakes, tool, sheet } = await inUse();
    edit(sheet);
    const before = filled(sheet);
    const others = structuredClone(sheet.tabs.filter((t) => t.title !== LOG_TAB));

    await withLog(fakes, demoContext(tool, { run: NEXT })).start();

    const after = filled(sheet);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.at(-1)![at("Run")]).toBe(NEXT);
    expect(after.at(-1)![at("Kind")]).toBe("run started");
    expect(sheet.tabs.filter((t) => t.title !== LOG_TAB)).toEqual(others);
  });

  it("is gone on with: 20,000 rows, the top two cleared", async () => {
    const { fakes, tool, sheet } = await inUse();
    const row = grid(sheet).at(-1)!;
    sheet.tab(LOG_TAB).grid = [[], [], ...Array.from({ length: 20_000 }, () => row)];

    await withLog(fakes, demoContext(tool, { run: NEXT })).start();

    expect(grid(sheet)).toHaveLength(20_003);
  });

  it("is refused, as before, when its tab was renamed: there is no Log tab", async () => {
    const { fakes, tool, sheet } = await inUse();
    sheet.tab(LOG_TAB).title = "Old log";
    const before = structuredClone(sheet.tabs);

    await expect(withLog(fakes, demoContext(tool, { run: NEXT })).start()).rejects.toThrow("has no Log tab");

    expect(sheet.tabs).toEqual(before);
  });
});
