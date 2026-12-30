// Planning an undo (#55 v3 §5.3, §5.4): pure. The planner takes Changes the log reader grouped, and what is there
// now, and gives the steps to write, the Changes it keeps and why, and a digest of what it read. Rows are built with
// `buildLogRow`, as tests/log-read.test.ts does, and one filing goes through the real write path on the fakes.
// Synthetic data only.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { describe, expect, it } from "vitest";
import type { SpreadsheetTarget } from "../src/shared/config";
import { buildLogRow, type Exact, LOG_KINDS, type LogEntry } from "../src/shared/log/format";
import { groupLog, type LogChange, type LogGroups, type LogRow, parseLog } from "../src/shared/log/read";
import { LogStore } from "../src/shared/log/store";
import { buildUpdateCellsRequest, type CellInfo, EMPTY_CELL } from "../src/shared/sheet-cells";
import { handlerFor, HANDLERS, type UndoHandler } from "../src/shared/undo/handlers";
import {
  type DriveNow,
  planUndo,
  type UndoNow,
  type UndoPlan,
  type UndoReads,
  undoReads,
} from "../src/shared/undo/plan";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { LABEL_MADE_WHY } from "../src/shared/write-path/gmail";
import { LANDED_DIFFERENTLY, UNDONE_WHOLE, withLog } from "../src/shared/write-path/run";
import { supportRepair } from "../src/shared/write-path/support-repair";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./helpers/log-rows";

const RUN = "20261114-152005-a1b2c3";
const LATER = "20261115-090000-b2c3d4";
const ADMIN = "20261116-100400-c3d4e5";
const OCT = "(10) October 2026";
const SHOP = "01.10.2026 · Example Shop · €12.50";
const MARKET = "02.10.2026 · Example Market · €7.20";
const CHIP = (id: string) => `https://drive.google.com/file/d/${id}/view`;
const INBOX = { path: "2026 Demo Finances / Demo scans", id: "folder-inbox" };
const MONTH = { path: "2026 Demo Finances / (10) October 2026 Receipts", id: "folder-month" };
const YEAR = "folder-year";

const text = (t: string): Exact => ({ kind: "text", text: t });
const EMPTY: Exact = { kind: "empty" };

/** A log entry of the run, at 14.11.2026 15:20:05 CET; `over` changes any of it. */
function entry(over: Partial<LogEntry> = {}): LogEntry {
  return {
    time: new Date("2026-11-14T14:20:05.000Z"),
    offsetMinutes: 60,
    run: RUN,
    person: DEMO_PERSON,
    why: "Filed: exact amount, one open row",
    change: `${RUN}-1`,
    kind: "cell",
    where: "Finance sheet",
    via: "CLI receipts-inbox file",
    version: "0.1.0",
    ...over,
  };
}

/** A cell row on the Example Shop row of October (row 2 as the sheet shows it). */
function cellEntry(column: string, old: Exact | null, now: Exact | null, over: Partial<LogEntry> = {}): LogEntry {
  return entry({ tab: OCT, row: 2, column, rowIs: SHOP, oldExact: old, newExact: now, ...over });
}

function moveEntry(id: string, name: string, over: Partial<LogEntry> = {}): LogEntry {
  return entry({
    kind: "file moved",
    where: "Drive",
    what: { name, id },
    oldValue: "Scan 0001.pdf",
    newValue: name,
    from: INBOX,
    to: MONTH,
    ...over,
  });
}

/** Run rows around the entries, so the reader sees a run. */
function runRows(run: string, why: string): { start: LogEntry; finish: LogEntry } {
  const base = { run, change: "", where: "Tool spreadsheet" as const };
  return {
    start: entry({ ...base, kind: "run started", why }),
    finish: entry({ ...base, kind: "run finished", why: "Done" }),
  };
}

function logOf(...entries: LogEntry[]): LogGroups {
  const { start, finish } = runRows(RUN, "File receipts");
  return groupLog(parseLog([start, ...entries, finish].map(buildLogRow), 2026));
}

/** The groups' Changes, as `planUndo` takes them. */
function changes(groups: LogGroups, ...ids: string[]): LogChange[] {
  return ids.map((id) => groups.changes.get(id)!);
}

/** October as a grid: the header, then each line's Date, Vendor, Amount, Category, Details, Receipt. */
function october(...lines: CellInfo[][]): CellInfo[][] {
  return [headerRow(), ...lines];
}
const line = (
  date: string,
  vendor: string,
  amount: string,
  rest: Partial<Record<"cat" | "det" | "rec", CellInfo>> = {},
) => [
  cell(date),
  cell(vendor),
  cell(amount),
  rest.cat ?? cell("Groceries"),
  rest.det ?? cell(""),
  rest.rec ?? cell(""),
];
const chipCell = (id: string, name = "Example Shop.pdf"): CellInfo => cell(name, { chipUris: [CHIP(id)] });

/** What is there now, from plain maps. */
function nowOf(over: {
  tabs?: Record<string, CellInfo[][]>;
  files?: Record<string, DriveNow>;
  messages?: Record<string, string[]>;
  labelIds?: Record<string, string>;
  testCopy?: boolean;
  inboxes?: string[];
  gone?: string[];
  twice?: string[];
}): UndoNow {
  return {
    cells: (where, tab) => over.tabs?.[`${where}/${tab}`] ?? null,
    file: (id) => over.files?.[id] ?? null,
    labels: (id) => over.messages?.[id] ?? null,
    labelId: (name) => (name === "INBOX" || name === "UNREAD" ? name : (over.labelIds?.[name] ?? null)),
    testCopy: over.testCopy ?? false,
    inboxes: over.inboxes ?? [INBOX.id],
    folderGone: (id) => over.gone?.includes(id) ?? false,
    duplicatesTwice: (year) => over.twice?.includes(year) ?? false,
    monthFolder: (to) => to.endsWith(`[${MONTH.id}]`),
  };
}
const tab = (grid: CellInfo[][]) => ({ [`Finance sheet/${OCT}`]: grid });

function only(plan: UndoPlan) {
  return {
    steps: plan.steps.map((s) => {
      const copy: Partial<typeof s> = { ...s };
      delete copy.change;
      return copy;
    }),
    undone: plan.undo.map((c) => c.id),
    kept: plan.kept.map((k) => [k.change.id, k.reason.kind]),
    untouched: plan.untouched.map((c) => c.id),
  };
}

describe("cells", () => {
  it("clears a cell that was empty before, naming what it shows now as seen", () => {
    const groups = logOf(cellEntry("Receipt", EMPTY, text("N/A")));
    const now = nowOf({ tabs: tab(october(line("01.10.2026", "Example Shop", "€12.50", { rec: cell("N/A") }))) });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(only(plan)).toEqual({
      steps: [
        {
          kind: "cell",
          where: "Finance sheet",
          tab: OCT,
          row: 1,
          col: 5,
          column: "Receipt",
          value: { kind: "clear" },
          showed: "",
          seen: { text: "N/A", exact: "text:N/A" },
          rowIs: SHOP,
        },
      ],
      undone: [`${RUN}-1`],
      kept: [],
      untouched: [],
    });
  });

  it.each<[string, Exact, CellInfo, unknown]>([
    ["text", text("Office"), cell("Office"), { kind: "text", text: "Office" }],
    ["a number", { kind: "number", value: 12.5 }, cell("12.50", 12.5), { kind: "number", value: 12.5 }],
    ["a chip", { kind: "chip", fileId: "scan-0" }, chipCell("scan-0"), { kind: "fileChip", uri: CHIP("scan-0") }],
    [
      "a link",
      { kind: "link", url: "https://example.org/r/1", label: "Receipt" },
      cell("Receipt", { links: ["https://example.org/r/1"] }),
      { kind: "hyperlink", url: "https://example.org/r/1", label: "Receipt" },
    ],
  ])("puts back %s over what the change wrote", (_, old, __, value) => {
    const groups = logOf(cellEntry("Category", old, text("Groceries")));
    const now = nowOf({ tabs: tab(october(line("01.10.2026", "Example Shop", "€12.50"))) });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(plan.steps).toEqual([
      expect.objectContaining({ col: 3, value, seen: { text: "Groceries", exact: "text:Groceries" } }),
    ]);
  });

  it("puts the old Details back after a Missing Receipt Form note was added to them (Q-B)", () => {
    const groups = logOf(cellEntry("Details", text("Team lunch"), text("Team lunch; MRF filed")));
    const now = nowOf({
      tabs: tab(october(line("01.10.2026", "Example Shop", "€12.50", { det: cell("Team lunch; MRF filed") }))),
    });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(plan.steps).toEqual([
      expect.objectContaining({ column: "Details", value: { kind: "text", text: "Team lunch" } }),
    ]);
  });

  it("writes nothing for a cell the change left as it found it (the same chip again)", () => {
    const chip: Exact = { kind: "chip", fileId: "scan-1" };
    const groups = logOf(cellEntry("Receipt", chip, chip), cellEntry("Category", EMPTY, text("Groceries")));
    const now = nowOf({
      tabs: tab(october(line("01.10.2026", "Example Shop", "€12.50", { rec: chipCell("scan-1") }))),
    });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(plan.steps.map((s) => s.kind === "cell" && s.column)).toEqual(["Category"]);
  });

  it("checks a follow-up row's value, and puts back the first row's", () => {
    const groups = logOf(
      cellEntry("Receipt", EMPTY, { kind: "chip", fileId: "scan-1" }),
      cellEntry("Receipt", { kind: "chip", fileId: "scan-1" }, text("@"), { why: LANDED_DIFFERENTLY }),
    );
    const now = nowOf({ tabs: tab(october(line("01.10.2026", "Example Shop", "€12.50", { rec: cell("@") }))) });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(plan.steps).toEqual([
      expect.objectContaining({ value: { kind: "clear" }, seen: expect.objectContaining({ text: "@" }) }),
    ]);
  });

  it("keeps a change whose cell was changed by hand since", () => {
    const groups = logOf(cellEntry("Category", EMPTY, text("Groceries")));
    const now = nowOf({
      tabs: tab(october(line("01.10.2026", "Example Shop", "€12.50", { cat: cell("Office") }))),
    });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(only(plan).kept).toEqual([[`${RUN}-1`, "changed by hand"]]);
    expect(plan.kept[0]!.reason).toEqual({ kind: "changed by hand", target: "cell" });
    expect(plan.steps).toEqual([]);
  });

  it("keeps a change a later logged change wrote over, naming that row", () => {
    const later = runRows(LATER, "Fill categories");
    const rows = [
      runRows(RUN, "File receipts").start,
      cellEntry("Category", EMPTY, text("Groceries")),
      runRows(RUN, "File receipts").finish,
      later.start,
      cellEntry("Category", text("Groceries"), text("Office"), {
        run: LATER,
        change: `${LATER}-1`,
        why: "Vendor rule: Example Shop is Office",
        time: new Date("2026-11-15T08:00:00.000Z"),
      }),
      later.finish,
    ];
    const groups = groupLog(parseLog(rows.map(buildLogRow), 2026));
    const now = nowOf({
      tabs: tab(october(line("01.10.2026", "Example Shop", "€12.50", { cat: cell("Office") }))),
    });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);
    const reason = plan.kept[0]!.reason;

    expect(reason.kind).toBe("changed by a later change");
    expect(reason.kind === "changed by a later change" && [reason.by, reason.row.why]).toEqual([
      "run",
      "Vendor rule: Example Shop is Office",
    ]);
  });

  it("keeps a masked value, and a blank exact with Masked blank, each with its own reason", () => {
    const masked: LogRow = { ...logOf(cellEntry("Details", EMPTY, text("x"))).rows[1]!, oldExact: "", masked: true };
    const link: LogRow = { ...masked, masked: false };
    const now = nowOf({ tabs: tab(october(line("01.10.2026", "Example Shop", "€12.50", { det: cell("x") }))) });

    const reasons = [masked, link].map((row) => {
      const groups = groupLog([row]);
      return planUndo(changes(groups, `${RUN}-1`), groups, now).kept[0]!.reason.kind;
    });

    expect(reasons).toEqual(["masked", "not recorded"]);
  });

  it("takes a filing's note off a masked text, and keeps a correction of one, which can have put another number in", () => {
    const [old, noted] = ["Booking 10000000", "Booking 10000000; Missing Receipt Form"];
    const details = cellEntry("Details", text(old), text(noted), { oldValue: old, newValue: noted });
    const receipt = cellEntry("Receipt", EMPTY, text("N/A"));
    const now = nowOf({
      tabs: tab(october(line("01.10.2026", "Example Shop", "€12.50", { det: cell(noted), rec: cell("N/A") }))),
    });
    const planOf = (...entries: LogEntry[]) => {
      const groups = logOf(...entries);
      return planUndo(changes(groups, `${RUN}-1`), groups, now);
    };

    // What the step says the cell showed is the log's own, masked.
    expect(planOf(receipt, details).steps).toContainEqual(
      expect.objectContaining({ column: "Details", value: { kind: "text", text: old }, showed: "Booking …" }),
    );
    expect(planOf(details).kept.map((k) => k.reason.kind)).toEqual(["masked"]);
  });

  it("finds a row that moved by its Row is, and keeps a change whose row is gone or doubled", () => {
    const groups = logOf(cellEntry("Category", EMPTY, text("Groceries")));
    const shop = line("01.10.2026", "Example Shop", "€12.50");
    const market = line("02.10.2026", "Example Market", "€7.20");

    const moved = planUndo(changes(groups, `${RUN}-1`), groups, nowOf({ tabs: tab(october(market, shop)) }));
    const gone = planUndo(changes(groups, `${RUN}-1`), groups, nowOf({ tabs: tab(october(market)) }));
    const doubled = planUndo(changes(groups, `${RUN}-1`), groups, nowOf({ tabs: tab(october(market, shop, shop)) }));
    const noTab = planUndo(changes(groups, `${RUN}-1`), groups, nowOf({}));

    expect(moved.steps).toEqual([expect.objectContaining({ row: 2, col: 3 })]);
    expect([gone, doubled, noTab].map((p) => only(p).kept)).toEqual([
      [[`${RUN}-1`, "row not found"]],
      [[`${RUN}-1`, "rows alike"]],
      [[`${RUN}-1`, "row not found"]],
    ]);
  });

  it("keeps a change whose column was renamed", () => {
    const groups = logOf(cellEntry("Category", EMPTY, text("Groceries")));
    const grid = october(line("01.10.2026", "Example Shop", "€12.50"));
    grid[0]![3] = cell("Kind");

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, nowOf({ tabs: tab(grid) }));

    expect(plan.kept[0]!.reason).toEqual({ kind: "column not found", column: "Category" });
  });

  it("keeps a change whole when one part of it changed since (Q5)", () => {
    const groups = logOf(cellEntry("Receipt", EMPTY, text("N/A")), cellEntry("Details", EMPTY, text("Bank fee")));
    const now = nowOf({
      tabs: tab(
        october(line("01.10.2026", "Example Shop", "€12.50", { rec: cell("N/A"), det: cell("Bank fee, by hand") })),
      ),
    });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(only(plan)).toEqual({ steps: [], undone: [], kept: [[`${RUN}-1`, "changed by hand"]], untouched: [] });
  });

  it("undoes two changes on one cell newest first, checking the older against what the newer leaves", () => {
    const groups = logOf(
      cellEntry("Details", EMPTY, text("Lunch"), { change: `${RUN}-1` }),
      cellEntry("Details", text("Lunch"), text("Lunch; MRF filed"), { change: `${RUN}-2` }),
    );
    const now = nowOf({
      tabs: tab(october(line("01.10.2026", "Example Shop", "€12.50", { det: cell("Lunch; MRF filed") }))),
    });

    const plan = planUndo(changes(groups, `${RUN}-1`, `${RUN}-2`), groups, now);

    expect(only(plan).undone).toEqual([`${RUN}-2`, `${RUN}-1`]);
    expect(plan.steps.map((s) => s.kind === "cell" && [s.value, s.seen])).toEqual([
      [
        { kind: "text", text: "Lunch" },
        { text: "Lunch; MRF filed", exact: "text:Lunch; MRF filed" },
      ],
      [{ kind: "clear" }, { leftBy: 0 }],
    ]);
  });

  it("undoes a Settings row on the tool spreadsheet, found by its row alone", () => {
    const groups = logOf(
      entry({
        where: "Tool spreadsheet",
        tab: "Settings",
        row: 3,
        column: "Value",
        oldExact: text("Copies"),
        newExact: text("Duplicates"),
        why: "Settings: the Duplicates folder",
      }),
    );
    const settings = [
      [cell("Setting"), cell("Value")],
      [cell("Money format"), cell("€1,234.56")],
      [cell("Duplicates folder"), cell("Duplicates")],
    ];
    const now = nowOf({ tabs: { "Tool spreadsheet/Settings": settings } });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(plan.steps).toEqual([
      expect.objectContaining({
        where: "Tool spreadsheet",
        row: 2,
        col: 1,
        value: { kind: "text", text: "Copies" },
      }),
    ]);
  });
});

describe("finding a row by its words (Row is)", () => {
  const MAY = "(5) May 2026";
  const TEST_COPY: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };

  /** One fix of a repair: the filled cell it changes, as it read it, and what it sends. */
  interface Fix {
    row: number;
    col: number;
    seen: string;
    requests: (sheetId: number) => sheets_v4.Schema$Request[];
  }

  const one = (sheetId: number, row: number, col: number): sheets_v4.Schema$GridRange => ({
    sheetId,
    startRowIndex: row,
    endRowIndex: row + 1,
    startColumnIndex: col,
    endColumnIndex: col + 1,
  });

  /**
   * A repair run on the fakes, logged by the real write path, over May's rows as given: each fix its own batch and its
   * own Change, as support's repair of a sheet writes them. That command isn't in this repo, but its name stays here: a
   * program's log is never pruned, so the app goes on reading such runs in it, and can undo them.
   */
  async function repaired(rows: CellInfo[][], fixes: readonly Fix[]) {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
    const { tool } = await toolSpreadsheetIn(fakes);
    const finance = fakes.sheet(TEST_COPY.id);
    const headers = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"];
    const { sheetId } = await finance.addTab(MAY, [headerRow(headers), ...rows]);
    const logged = withLog(
      fakes,
      demoContext(tool, { run: RUN, via: "CLI repair-sheet", why: "Repair the month tabs" }),
    );
    const sheets = await logged.openSheets(TEST_COPY);
    await logged.start();
    for (const { row, col, seen, requests } of fixes)
      await logged.under(
        `repair:${row}:${col}`,
        "Repair",
        () => sheets.batchUpdate(requests(sheetId)),
        supportRepair([{ tab: MAY, row, col, seen }]),
      );
    await logged.finish("Repaired");
    return { fakes, finance, groups: await groupsIn(fakes, tool.id) };
  }

  it("undoes a change that wrote its own row's Amount: the repair of a text amount", async () => {
    const { fakes, finance, groups } = await repaired(
      [
        [cell("22.05.2026"), cell("Example Shop"), cell("€5.00", 5), cell("Food"), cell(""), cell("N/A")],
        [cell("23.05.2026"), cell("Example Market"), cell("12.35"), cell("Food"), cell(""), cell("N/A")],
      ],
      [
        {
          row: 2,
          col: 2,
          seen: "12.35",
          requests: (id) => [
            buildUpdateCellsRequest(id, { row: 2, col: 2, value: { kind: "number", value: 12.35 } }),
            { copyPaste: { source: one(id, 1, 2), destination: one(id, 2, 2), pasteType: "PASTE_FORMAT" } },
          ],
        },
      ],
    );
    expect(finance.cellAt(MAY, 2, 2).text).toBe("€12.35");
    const now = await readNow(fakes, undoReads(changes(groups, `${RUN}-1`), groups), { "Finance sheet": TEST_COPY.id });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(only(plan).kept).toEqual([]);
    expect(plan.steps).toEqual([expect.objectContaining({ kind: "cell", tab: MAY, row: 2, col: 2, column: "Amount" })]);
  });

  it("undoes the admin's overwrite of the row's own Vendor (an accepted correction)", async () => {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
    const { tool } = await toolSpreadsheetIn(fakes);
    const finance = fakes.sheet(TEST_COPY.id);
    const sheet = await finance.addMonth(OCT, [line("01.10.2026", "Example Shpo", "€12.50")]);
    const logged = withLog(
      fakes,
      demoContext(tool, { run: RUN, via: "app", why: "Correction accepted", holdsLock: false }),
    );
    const sheets = await logged.openSheets(TEST_COPY);
    await logged.under(
      "correction:1",
      "Correction accepted: vendor name",
      () => sheets.writeCells(sheet.sheetId, [{ row: 1, col: 1, value: { kind: "text", text: "Example Shop" } }]),
      adminOverwrite([{ tab: OCT, row: 1, col: 1, seen: "Example Shpo" }]),
    );
    expect(logged.refused()).toEqual([]);
    const groups = await groupsIn(fakes, tool.id);
    expect(groups.changes.get(`${RUN}-1`)!.rows.map((r) => [r.column, r.rowIs])).toEqual([
      ["Vendor", "01.10.2026 · Example Shpo · €12.50"],
    ]);
    const now = await readNow(fakes, undoReads(changes(groups, `${RUN}-1`), groups), { "Finance sheet": TEST_COPY.id });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(only(plan).kept).toEqual([]);
    expect(plan.steps).toEqual([
      expect.objectContaining({ row: 1, col: 1, column: "Vendor", value: { kind: "text", text: "Example Shpo" } }),
    ]);
  });

  it("finds an older change's row by what the newer change's undo leaves: Undo Last Run of a re-dated row", async () => {
    const name = "Example Shop_€5.00_22.05.2026.pdf";
    const { fakes, finance, groups } = await repaired(
      [[cell("22.05.2025"), cell("Example Shop"), cell("€5.00", 5), cell("Food"), cell(name), EMPTY_CELL]],
      [
        {
          row: 1,
          col: 4,
          seen: name,
          requests: (id) => [
            {
              cutPaste: {
                source: one(id, 1, 4),
                destination: { sheetId: id, rowIndex: 1, columnIndex: 5 },
                pasteType: "PASTE_NORMAL",
              },
            },
          ],
        },
        {
          row: 1,
          col: 0,
          seen: "22.05.2025",
          requests: (id) => [
            buildUpdateCellsRequest(id, { row: 1, col: 0, value: { kind: "text", text: "22.05.2026" } }),
          ],
        },
      ],
    );
    expect([0, 4, 5].map((c) => finance.cellAt(MAY, 1, c).text)).toEqual(["22.05.2026", "", name]);
    const run = changes(groups, `${RUN}-1`, `${RUN}-2`);
    const now = await readNow(fakes, undoReads(run, groups), { "Finance sheet": TEST_COPY.id });

    const plan = planUndo(run, groups, now);

    expect(only(plan).kept).toEqual([]);
    expect(only(plan).undone).toEqual([`${RUN}-2`, `${RUN}-1`]);
    expect(plan.steps.map((s) => s.kind === "cell" && s.column).sort()).toEqual(["Date", "Details", "Receipt"]);
  });

  it("matches a row whose words the log scrubbed: a vendor holding a long number", async () => {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
    const { tool } = await toolSpreadsheetIn(fakes);
    const finance = fakes.sheet(TEST_COPY.id);
    const sheet = await finance.addMonth(OCT, [line("01.10.2026", "Example Energy 1000000001", "€12.50")]);
    const logged = withLog(fakes, demoContext(tool, { run: RUN }));
    await logged.start();
    await (
      await logged.openSheets(TEST_COPY)
    ).writeCells(sheet.sheetId, [{ row: 1, col: 5, value: { kind: "text", text: "N/A" } }]);
    await logged.finish("Marked 1");
    const groups = await groupsIn(fakes, tool.id);
    expect(groups.changes.get(`${RUN}-1`)!.rows[0]!.rowIs).not.toContain("1000000001");
    const now = await readNow(fakes, undoReads(changes(groups, `${RUN}-1`), groups), { "Finance sheet": TEST_COPY.id });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(only(plan).kept).toEqual([]);
    expect(plan.steps).toEqual([
      expect.objectContaining({ row: 1, col: 5, column: "Receipt", value: { kind: "clear" } }),
    ]);
  });

  it("matches a row logged before the scrub knew a grouping its vendor holds", () => {
    const vendor = `Example Energy ${["1234", "567890", "12345"].join(" ")}`;
    const rowIs = `01.10.2026 · ${vendor} · €12.50`;
    const written = logOf(cellEntry("Receipt", EMPTY, text("N/A"), { rowIs }));
    // The log never changes, so an older row still shows the words whole.
    const groups = groupLog(written.rows.map((r) => (r.rowIs === "" ? r : { ...r, rowIs })));
    const now = nowOf({ tabs: tab(october(line("01.10.2026", vendor, "€12.50", { rec: cell("N/A") }))) });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(only(plan).kept).toEqual([]);
    expect(plan.steps).toHaveLength(1);
  });

  describe("when two rows differ only in a number the log leaves out", () => {
    const energy = (...groups: string[]): string => `Example Energy ${groups.join(" ")}`;
    const mine = energy("4711", "567890", "12345");
    const twin = energy("4712", "567890", "12345");
    const row = (vendor: string): CellInfo[] => line("01.10.2026", vendor, "€12.50", { rec: cell("N/A") });

    /** The rows' vendors where undo clears Receipt, or why it keeps the change logged on row 2 with this vendor. */
    function undone(vendor: string, ...rows: CellInfo[][]): string[] {
      const rowIs = `01.10.2026 · ${vendor} · €12.50`;
      const written = logOf(cellEntry("Receipt", EMPTY, text("N/A"), { rowIs: SHOP }));
      // An older version's log can hold any part of the number, so the words are put in as they stand.
      const groups = groupLog(written.rows.map((r) => (r.rowIs === "" ? r : { ...r, rowIs })));
      const grid = october(...rows);
      const plan = planUndo(changes(groups, `${RUN}-1`), groups, nowOf({ tabs: tab(grid) }));
      return [
        ...plan.kept.map((k) => k.reason.kind),
        ...plan.steps.map((s) => (s.kind === "cell" ? grid[s.row]![1]!.text : s.kind)),
      ];
    }

    it("finds the one an older log names whole, wherever it stands now", () => {
      expect(undone(mine, row(twin), row(mine))).toEqual([mine]);
      expect(undone(mine, row(mine), row(twin))).toEqual([mine]);
    });

    it("never takes the other when the one an older log names whole is gone", () => {
      expect(undone(mine, row(twin))).toEqual(["row not found"]);
      expect(undone(mine, line("02.10.2026", "Example Market", "€7.20"), row(twin))).toEqual(["row not found"]);
    });

    it("keeps the change when the log left the number out, wherever they stand", () => {
      const market = line("02.10.2026", "Example Market", "€7.20");
      expect(undone(energy("…"), row(mine), row(twin))).toEqual(["row unclear"]);
      expect(undone(energy("…"), row(twin), row(mine))).toEqual(["row unclear"]);
      expect(undone(energy("…"), market, row(mine), row(twin))).toEqual(["row unclear"]);
      const long = (last: string): CellInfo[] => row(`Example Energy 100000000${last}`);
      expect(undone(energy("…"), long("1"), long("2"))).toEqual(["row unclear"]);
    });

    it("goes by what an older log left of the number, in its order", () => {
      const konto = (last: string, first = "123", next = "456"): string =>
        `Konto ${[first, next, last].join(" ")}. Danke`;
      expect(undone("Konto … 789. Danke", row(konto("788")), row(konto("789")))).toEqual([konto("789")]);
      expect(undone("Konto … 789. Danke", row(konto("788")))).toEqual(["row not found"]);
      expect(undone("Konto … 789. Danke", row(konto("123", "789")))).toEqual(["row not found"]);
      const other = konto("789", "321");
      expect(undone("Konto … 789. Danke", row(konto("789")), row(other))).toEqual(["row unclear"]);
      // The last digit of a card in groups of 4, 4 and 5, which the scrub left in once.
      const uneven = energy("4711", "5678", "90123");
      expect(undone(energy("…3"), row(energy("4711", "5678", "90124")), row(uneven))).toEqual([uneven]);
    });

    it("still finds a lone row, and the one of two that show the same number which holds the change's value", () => {
      const blank = line("01.10.2026", mine, "€12.50");
      expect(undone(energy("…"), row(mine))).toEqual([mine]);
      expect(undone(energy("…"), row(mine), blank)).toEqual([mine]);
      expect(undone(energy("…"), row(mine), row(mine))).toEqual(["rows alike"]);
    });
  });

  it("still keeps a change whose row's other words changed since", () => {
    const groups = logOf(cellEntry("Vendor", text("Example Shpo"), text("Example Shop"), { rowIs: SHOP }));
    const now = nowOf({ tabs: tab(october(line("01.10.2026", "Example Shop", "€99.00"))) });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(only(plan).kept).toEqual([[`${RUN}-1`, "row not found"]]);
  });
});

describe("files", () => {
  const filing = (over: Partial<LogEntry> = {}) =>
    logOf(
      cellEntry("Receipt", EMPTY, { kind: "chip", fileId: "scan-1" }),
      moveEntry("scan-1", "Example Shop.pdf", over),
    );
  const shopFiled = october(line("01.10.2026", "Example Shop", "€12.50", { rec: chipCell("scan-1") }));

  it("moves a filed scan back to the folder it left, keeping the name it has now (Q4 a)", () => {
    const now = nowOf({
      tabs: tab(shopFiled),
      files: { "scan-1": { folder: MONTH.id, name: "Example Shop.pdf", properties: {} } },
    });
    const groups = filing();

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(only(plan).steps).toEqual([
      expect.objectContaining({ kind: "cell", value: { kind: "clear" } }),
      { kind: "move file", fileId: "scan-1", from: MONTH.id, to: INBOX.id, name: "Example Shop.pdf" },
    ]);
  });

  it("moves a masked move back by its IDs, whatever the file is called now", () => {
    const groups = filing();
    const rows = groups.rows.map((r) => (r.kind === "file moved" ? { ...r, masked: true, newValue: "Example …" } : r));
    const masked = groupLog(rows);
    const now = nowOf({
      tabs: tab(shopFiled),
      files: { "scan-1": { folder: MONTH.id, name: "Renamed.pdf", properties: {} } },
    });

    const plan = planUndo(changes(masked, `${RUN}-1`), masked, now);

    expect(plan.steps[1]).toEqual(expect.objectContaining({ kind: "move file", to: INBOX.id, name: "Renamed.pdf" }));
  });

  it("keeps a filing whose scan was moved or renamed in Drive since", () => {
    const groups = filing();
    const elsewhere = nowOf({
      tabs: tab(shopFiled),
      files: { "scan-1": { folder: "folder-other", name: "Example Shop.pdf", properties: {} } },
    });
    const renamed = nowOf({
      tabs: tab(shopFiled),
      files: { "scan-1": { folder: MONTH.id, name: "Other.pdf", properties: {} } },
    });
    const gone = nowOf({ tabs: tab(shopFiled) });

    const reasons = [elsewhere, renamed, gone].map(
      (now) => planUndo(changes(groups, `${RUN}-1`), groups, now).kept[0]!.reason,
    );

    expect(reasons).toEqual([
      { kind: "changed by hand", target: "file" },
      { kind: "changed by hand", target: "file" },
      { kind: "changed by hand", target: "file" },
    ]);
  });

  it("moves a group's combined upload to Duplicates in its year folder, keeping its name", () => {
    const groups = logOf(
      cellEntry("Receipt", EMPTY, { kind: "chip", fileId: "combined-1" }),
      moveEntry("scan-1", "Example Shop (1).pdf"),
      moveEntry("scan-2", "Example Shop (2).pdf", { oldValue: "Scan 0002.pdf" }),
      entry({ kind: "file uploaded", where: "Drive", what: { name: "Example Shop.pdf", id: "combined-1" }, to: MONTH }),
    );
    const now = nowOf({
      tabs: tab(october(line("01.10.2026", "Example Shop", "€12.50", { rec: chipCell("combined-1") }))),
      files: {
        "scan-1": { folder: MONTH.id, name: "Example Shop (1).pdf", properties: {} },
        "scan-2": { folder: MONTH.id, name: "Example Shop (2).pdf", properties: {} },
        "combined-1": { folder: MONTH.id, name: "Example Shop.pdf", properties: {} },
        [MONTH.id]: { folder: YEAR, name: "(10) October 2026 Receipts", properties: {} },
      },
    });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(only(plan).steps.slice(1)).toEqual([
      { kind: "move file", fileId: "scan-1", from: MONTH.id, to: INBOX.id, name: "Example Shop (1).pdf" },
      { kind: "move file", fileId: "scan-2", from: MONTH.id, to: INBOX.id, name: "Example Shop (2).pdf" },
      { kind: "file to duplicates", fileId: "combined-1", from: MONTH.id, yearFolder: YEAR, name: "Example Shop.pdf" },
    ]);
  });

  it("keeps a filing whose upload another row's receipt points at", () => {
    const groups = logOf(
      cellEntry("Receipt", EMPTY, { kind: "chip", fileId: "combined-1" }),
      entry({ kind: "file uploaded", where: "Drive", what: { name: "Example Shop.pdf", id: "combined-1" }, to: MONTH }),
      cellEntry(
        "Receipt",
        EMPTY,
        { kind: "chip", fileId: "combined-1" },
        { change: `${RUN}-2`, row: 3, rowIs: MARKET },
      ),
    );
    const now = nowOf({
      tabs: tab(
        october(
          line("01.10.2026", "Example Shop", "€12.50", { rec: chipCell("combined-1") }),
          line("02.10.2026", "Example Market", "€7.20", { rec: chipCell("combined-1") }),
        ),
      ),
      files: {
        "combined-1": { folder: MONTH.id, name: "Example Shop.pdf", properties: {} },
        [MONTH.id]: { folder: YEAR, name: "(10) October 2026 Receipts", properties: {} },
      },
    });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(plan.kept[0]!.reason).toEqual({ kind: "file in use", line: { rowIs: MARKET, tab: "(10) October 2026" } });
  });

  it("keeps a filing's upload when it can't find the other row the log gave a chip to it", () => {
    const groups = logOf(
      cellEntry("Receipt", EMPTY, { kind: "chip", fileId: "combined-1" }),
      entry({ kind: "file uploaded", where: "Drive", what: { name: "Example Shop.pdf", id: "combined-1" }, to: MONTH }),
      cellEntry(
        "Receipt",
        EMPTY,
        { kind: "chip", fileId: "combined-1" },
        { change: `${RUN}-2`, row: 3, rowIs: MARKET },
      ),
    );
    // The market row's vendor was corrected by hand since: its Row is no longer matches, and its chip is still there.
    const now = nowOf({
      tabs: tab(
        october(
          line("01.10.2026", "Example Shop", "€12.50", { rec: chipCell("combined-1") }),
          line("02.10.2026", "Example Market East", "€7.20", { rec: chipCell("combined-1") }),
        ),
      ),
      files: {
        "combined-1": { folder: MONTH.id, name: "Example Shop.pdf", properties: {} },
        [MONTH.id]: { folder: YEAR, name: "(10) October 2026 Receipts", properties: {} },
      },
    });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(plan.steps.filter((s) => s.kind === "file to duplicates")).toEqual([]);
    expect(only(plan).kept).toEqual([[`${RUN}-1`, "file maybe in use"]]);
  });

  describe("a hyperlink to the upload keeps it too", () => {
    // The Amazon tool writes a hyperlink to the file when Sheets refuses or drops a chip, and a later run can give a
    // second row the same file. Ported from the review probe of 933a3d7.
    const LINK: Exact = { kind: "link", url: CHIP("upload-1"), label: "Example Shop.pdf" };
    const linkCell = (): CellInfo => cell("Example Shop.pdf", { links: [CHIP("upload-1")] });
    const amazon = { why: "Amazon receipt: order matched by amount and date", via: "CLI amazon-receipts run" };
    const files = {
      "upload-1": { folder: MONTH.id, name: "Example Shop.pdf", properties: {} },
      [MONTH.id]: { folder: YEAR, name: "(10) October 2026 Receipts", properties: {} },
    };
    function linkedTwice(): LogGroups {
      const first = runRows(RUN, "Amazon receipts");
      const later = runRows(LATER, "Amazon receipts");
      const at = { run: LATER, time: new Date("2026-11-15T08:00:00.000Z") };
      const rows = [
        first.start,
        entry({
          ...amazon,
          kind: "file uploaded",
          where: "Drive",
          what: { name: "Example Shop.pdf", id: "upload-1" },
          to: MONTH,
        }),
        cellEntry("Receipt", EMPTY, LINK, amazon),
        first.finish,
        { ...later.start, ...at },
        cellEntry("Receipt", EMPTY, LINK, { ...amazon, ...at, change: `${LATER}-1`, row: 3, rowIs: MARKET }),
        { ...later.finish, ...at },
      ];
      return groupLog(parseLog(rows.map(buildLogRow), 2026));
    }

    it("doesn't send the upload to Duplicates while another row's Receipt holds a hyperlink to it", () => {
      const groups = linkedTwice();
      const now = nowOf({
        tabs: tab(
          october(
            line("01.10.2026", "Example Shop", "€12.50", { rec: linkCell() }),
            line("02.10.2026", "Example Market", "€7.20", { rec: linkCell() }),
          ),
        ),
        files,
      });

      const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

      expect(plan.steps.filter((s) => s.kind === "file to duplicates")).toEqual([]);
      expect(only(plan).kept).toEqual([[`${RUN}-1`, "file in use"]]);
    });

    it("keeps the upload when it can't find the other row the log gave a hyperlink to it", () => {
      const groups = linkedTwice();
      // The market row's vendor was corrected by hand since: its Row is no longer matches, and its link is still there.
      const now = nowOf({
        tabs: tab(
          october(
            line("01.10.2026", "Example Shop", "€12.50", { rec: linkCell() }),
            line("02.10.2026", "Example Market East", "€7.20", { rec: linkCell() }),
          ),
        ),
        files,
      });

      const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

      expect(plan.steps.filter((s) => s.kind === "file to duplicates")).toEqual([]);
      expect(only(plan).kept).toEqual([[`${RUN}-1`, "file maybe in use"]]);
    });
  });

  it("moves an upload into a month folder whose chip the write path refused to Duplicates, not as the inbox's", async () => {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
    const { tool } = await toolSpreadsheetIn(fakes);
    const finance: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
    const inbox = fakes.drive.addPath(["2026 Demo Finances", "Demo scans"]);
    const month = fakes.drive.addPath(["2026 Demo Finances", "(10) October 2026 Receipts"]);
    await fakes.disk.writeFile("/demo/invoice.pdf", new TextEncoder().encode("a made-up invoice"));
    // The admin typed into Receipt after the run planned its write.
    const sheet = await fakes
      .sheet(finance.id)
      .addMonth(OCT, [line("01.10.2026", "Example Shop", "€12.50", { rec: cell("on paper") })]);
    const why = "Amazon receipt: order matched by amount and date";
    const logged = withLog(
      fakes,
      demoContext(tool, { run: RUN, via: "CLI amazon-receipts run", why: "Amazon receipts" }),
    );
    await logged.start();
    logged.assign("order-1", why, { cells: [{ tab: OCT, row: 1 }] });
    const drive = await logged.openDrive();
    const uploaded = await logged.under("order-1", why, () =>
      drive.upload({
        folderId: month,
        name: "Example Shop.pdf",
        localPath: "/demo/invoice.pdf",
        mimeType: "application/pdf",
      }),
    );
    await (
      await logged.openSheets(finance)
    ).writeCells(sheet.sheetId, [{ row: 1, col: 5, value: { kind: "fileChip", uri: CHIP(uploaded.id) } }]);
    await logged.finish("Uploaded 1, refused 1");
    expect(logged.refused().map((r) => [r.column, r.reason])).toEqual([["Receipt", "filled"]]);
    const groups = await groupsIn(fakes, tool.id);
    expect(groups.changes.get(`${RUN}-1`)!.rows.map((r) => r.kind)).toEqual(["file uploaded"]);
    const read = await readNow(fakes, undoReads(changes(groups, `${RUN}-1`), groups), { "Finance sheet": finance.id });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, { ...read, inboxes: [inbox], monthFolder: () => true });

    expect(only(plan).kept).toEqual([]);
    expect(only(plan).steps).toEqual([
      {
        kind: "file to duplicates",
        fileId: uploaded.id,
        from: month,
        yearFolder: expect.any(String),
        name: "Example Shop.pdf",
      },
    ]);
  });

  it("keeps an upload into the inbox, which no row holds (Q18 a)", () => {
    const groups = logOf(
      entry({
        kind: "file uploaded",
        where: "Drive",
        what: { name: "Invoice.pdf", id: "pulled-1" },
        to: INBOX,
        why: "Email from a vendor",
      }),
    );
    const now = nowOf({ files: { "pulled-1": { folder: INBOX.id, name: "Invoice.pdf", properties: {} } } });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(only(plan).kept).toEqual([[`${RUN}-1`, "inbox upload"]]);
  });

  it("leaves a folder made as it is: the change has nothing to undo", () => {
    const groups = logOf(
      entry({
        kind: "folder made",
        where: "Drive",
        what: { name: "(10) October 2026 Receipts", id: MONTH.id },
        to: { path: "2026 Demo Finances", id: YEAR },
      }),
    );

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, nowOf({}));

    expect(only(plan)).toEqual({ steps: [], undone: [], kept: [], untouched: [`${RUN}-1`] });
  });
});

describe("a filing whose scan Google didn't move", () => {
  const OTHER = { path: "2026 Demo Finances / (11) November 2026 Receipts", id: "folder-other" };
  const NAME = "Example Shop.pdf";
  const LATER_ONE = { run: LATER, change: `${LATER}-1` };
  const filed = cellEntry("Receipt", EMPTY, { kind: "chip", fileId: "scan-1" });
  const detail = (key: string, now: string, over: Partial<LogEntry> = {}): LogEntry =>
    entry({
      ...{ kind: "file properties", where: "Drive", what: { name: NAME, id: "scan-1" }, column: key },
      ...{ oldExact: EMPTY, newExact: text(now), ...over },
    });
  /** The move of the next run. */
  const later = (over: Partial<LogEntry> = {}): LogEntry => moveEntry("scan-1", NAME, { ...LATER_ONE, ...over });
  const file = (folder: string, name: string, properties: Record<string, string> = {}): DriveNow => ({
    ...{ folder, name, properties },
  });
  const line1 = line("01.10.2026", "Example Shop", "€12.50", { rec: chipCell("scan-1", "Scan 0001.pdf") });
  const planned = (rows: LogEntry[], scan: DriveNow | null, over: Parameters<typeof nowOf>[0] = {}) => {
    const groups = logOf(filed, ...rows);
    const now = nowOf({ tabs: tab(october(line1)), files: scan === null ? {} : { "scan-1": scan }, ...over });
    return only(planUndo(changes(groups, `${RUN}-1`), groups, now));
  };
  const CLEARS = expect.objectContaining({ kind: "cell", value: { kind: "clear" } }) as unknown;
  const back = (name = NAME) => ({ kind: "move file", fileId: "scan-1", from: MONTH.id, to: INBOX.id, name });
  const STAYS = {
    ...{ kind: "file stays", fileId: "scan-1", name: "Scan 0001.pdf" },
    folder: `${INBOX.path} [${INBOX.id}]`,
  };
  const moved = moveEntry("scan-1", NAME);

  it("clears the line, and leaves the scan and its details that were never stored", () => {
    const now = file(INBOX.id, "Scan 0001.pdf");
    expect(planned([moved], now).steps).toEqual([CLEARS, STAYS]);
    expect(planned([moved, detail("scan.target", "test")], now).steps).toEqual([CLEARS, STAYS]);
  });

  it("puts back a later run's move with it, under the name and with the details that move gave", () => {
    const stores = detail("scan.target", "test");
    expect(planned([moved, later()], file(MONTH.id, NAME)).steps).toEqual([CLEARS, back()]);
    // The month's folder has that name by now.
    const second = "Example Shop (2).pdf";
    expect(planned([moved, later({ newValue: second })], file(MONTH.id, second)).steps).toEqual([CLEARS, back(second)]);
    expect(
      planned([moved, stores, later(), { ...stores, ...LATER_ONE }], file(MONTH.id, NAME, { "scan.target": "test" }))
        .steps,
    ).toEqual([
      CLEARS,
      back(),
      { kind: "file properties", fileId: "scan-1", key: "scan.target", value: "none", was: "test" },
    ]);
    expect(planned([moved, stores, later()], file(MONTH.id, NAME)).steps).toEqual([CLEARS, back()]);
  });

  it.each<[string, LogEntry[], DriveNow]>([
    ["wrote a cell too", [later(), cellEntry("Details", EMPTY, text("x"), LATER_ONE)], file(MONTH.id, NAME)],
    [
      "stored something the filing didn't",
      [later(), detail("scan.reading", "new", LATER_ONE)],
      file(MONTH.id, NAME, { "scan.reading": "new" }),
    ],
    ["moved another file too", [later(), moveEntry("scan-9", "Other.pdf", LATER_ONE)], file(MONTH.id, NAME)],
    ["took the scan out of another folder", [later({ from: OTHER })], file(MONTH.id, NAME)],
    ["put the scan in another folder", [later({ to: OTHER })], file(OTHER.id, NAME)],
    ["found the scan with the name the filing gave it", [later({ oldValue: NAME })], file(MONTH.id, NAME)],
  ])("keeps the filing for a later change that %s", (_, rows, now) => {
    expect(planned([moved, ...rows], now)).toMatchObject({
      steps: [],
      kept: [[`${RUN}-1`, "changed by a later change"]],
    });
  });

  it("keeps the filing for a later change that stored another value, or one the scan has by now", () => {
    const stores = detail("scan.target", "test");
    const other = detail("scan.target", "mine", LATER_ONE);
    expect(planned([moved, stores, later(), other], file(MONTH.id, NAME, { "scan.target": "mine" })).undone).toEqual(
      [],
    );
    expect(planned([moved, stores, later()], file(MONTH.id, NAME, { "scan.target": "mine" })).undone).toEqual([]);
  });

  it.each<[string, DriveNow | null]>([
    ["has the name the filing gave it, so a person put it back", file(INBOX.id, NAME)],
    ["has another name", file(INBOX.id, "Other.pdf")],
    ["is in another folder", file(OTHER.id, "Scan 0001.pdf")],
    ["is gone", null],
  ])("keeps the filing by hand when the scan %s", (_, now) => {
    expect(planned([moved], now)).toMatchObject({ steps: [], kept: [[`${RUN}-1`, "changed by hand"]] });
  });

  it("goes by the details when the scan had its name already, and keeps the filing when neither tells", () => {
    const same = moveEntry("scan-1", NAME, { oldValue: NAME });
    const stores = detail("scan.target", "test");
    const shown = tab(october(line("01.10.2026", "Example Shop", "€12.50", { rec: chipCell("scan-1") })));
    const plan = (rows: LogEntry[], scan: DriveNow) => planned(rows, scan, { tabs: shown });
    expect(plan([same], file(INBOX.id, NAME)).kept).toEqual([[`${RUN}-1`, "changed by hand"]]);
    expect(plan([same, later({ oldValue: NAME })], file(MONTH.id, NAME)).kept).toEqual([
      [`${RUN}-1`, "changed by a later change"],
    ]);
    // A person put it back.
    expect(plan([same, stores], file(INBOX.id, NAME, { "scan.target": "test" })).undone).toEqual([]);
    expect(plan([same, stores], file(INBOX.id, NAME)).steps).toEqual([CLEARS, { ...STAYS, name: NAME }]);
  });

  it("keeps both moves when another line has the scan, or the folder it came from is gone", () => {
    const rows = [moved, later()];
    const now = file(MONTH.id, NAME);
    const market = cellEntry(
      "Receipt",
      EMPTY,
      { kind: "chip", fileId: "scan-1" },
      { change: `${RUN}-2`, row: 3, rowIs: MARKET },
    );
    const both = october(line1, line("02.10.2026", "Example Market", "€7.20", { rec: chipCell("scan-1") }));
    expect(planned([...rows, market], now, { tabs: tab(both) }).kept).toEqual([[`${RUN}-1`, "file in use"]]);
    expect(planned(rows, now, { gone: [INBOX.id] }).kept).toEqual([[`${RUN}-1`, "folder gone"]]);
  });

  it("takes along a page it has no row for only when the later change moved it as it did the other, and stored nothing else", () => {
    const upload = entry({ kind: "file uploaded", where: "Drive", what: { name: NAME, id: "combined-1" }, to: MONTH });
    const page = (over: Partial<LogEntry> = {}) => moveEntry("scan-2", "Page 2.pdf", { ...LATER_ONE, ...over });
    const both = october(line("01.10.2026", "Example Shop", "€12.50", { rec: chipCell("combined-1") }));
    const plan = (...rows: LogEntry[]) => {
      const groups = logOf(cellEntry("Receipt", EMPTY, { kind: "chip", fileId: "combined-1" }), upload, moved, ...rows);
      const files = {
        ...{ "combined-1": file(MONTH.id, NAME), "scan-1": file(MONTH.id, NAME) },
        ...{ "scan-2": file(MONTH.id, "Page 2.pdf"), [MONTH.id]: file(YEAR, "October") },
      };
      const own = changes(groups, `${RUN}-1`);
      return {
        ...only(planUndo(own, groups, nowOf({ tabs: tab(both), files }))),
        reads: undoReads(own, groups).files,
      };
    };
    const { steps, reads } = plan(later(), page());
    expect(steps.filter((s) => s.kind === "move file")).toEqual([back(), { ...back("Page 2.pdf"), fileId: "scan-2" }]);
    expect(reads).toContain("scan-2");
    for (const rows of [
      [later(), page({ from: OTHER })],
      [later(), page({ to: OTHER })],
      [later(), page(), detail("scan.reading", "new", { ...LATER_ONE, what: { name: "Page 2.pdf", id: "scan-2" } })],
      [later(), page(), cellEntry("Details", EMPTY, text("x"), LATER_ONE)],
    ])
      expect(plan(...rows)).toMatchObject({ steps: [], kept: [[`${RUN}-1`, "changed by a later change"]] });
  });

  describe("when the log has no move of it", () => {
    const FILED = `${RUN}-1`;
    const SHOP_LINE = ["01.10.2026", "Example Shop", "€11.11"] as const;
    const MARKET_LINE = ["02.10.2026", "Example Market", "€22.22"] as const;
    const filing = (fileId: string): LogEntry =>
      cellEntry("Receipt", EMPTY, { kind: "chip", fileId }, { rowIs: SHOP_LINE.join(" · ") });
    const inMonth = file(MONTH.id, NAME);
    const onLine = line(...SHOP_LINE, { rec: chipCell("scan-1", "@") });
    const plan = (rows: LogEntry[], files: Record<string, DriveNow>, over: Parameters<typeof nowOf>[0] = {}) => {
      const groups = logOf(filing("scan-1"), ...rows);
      const own = changes(groups, FILED);
      return planUndo(own, groups, nowOf({ tabs: tab(october(onLine)), files, ...over }));
    };

    describe("and its chip shows the name the scan had when it was filed", () => {
      const OLD = "Scan 0001.pdf";
      const SECOND = "Example Shop (2).pdf";
      // The log leaves a long number out of a name.
      const NUMBERED = `Scan ${"1".repeat(14)}.pdf`;
      const showing = (name: string, id = "scan-1") => ({
        tabs: tab(october(line(...SHOP_LINE, { rec: chipCell(id, name) }))),
      });
      /** A second run's move of it, inside the month's folder. */
      const again = (over: Partial<LogEntry> = {}): LogEntry =>
        moveEntry("scan-1", SECOND, {
          ...{ run: ADMIN, change: `${ADMIN}-1`, oldValue: NAME, from: MONTH },
          ...over,
        });
      const movedBack = again({ newValue: NAME, to: INBOX, undoes: `${LATER}-1` });

      it.each<[string, LogEntry[], DriveNow, string?]>([
        ["no run renamed it", [], file(INBOX.id, OLD)],
        ["a run gave it that name again", [later(), again({ newValue: OLD })], file(MONTH.id, OLD)],
      ])("clears the line when %s", (_, rows, scan, shown = OLD) => {
        expect(only(plan(rows, { "scan-1": scan }, showing(shown))).steps).toEqual([CLEARS]);
      });

      it.each<[string, LogEntry[], DriveNow, string?]>([
        ["a run renamed it", [later()], inMonth],
        ["two runs renamed it", [later(), again()], file(MONTH.id, SECOND)],
        [
          "a run moved it and the next renamed it",
          [later({ newValue: OLD }), again({ oldValue: OLD })],
          file(MONTH.id, SECOND),
        ],
        ["a run renamed it, and Google failed the next one's move", [later(), again()], inMonth],
        ["a run renamed it, and that move was undone", [later(), movedBack], file(INBOX.id, NAME)],
        ["a run renamed it from a name with a long number", [later({ oldValue: NUMBERED })], inMonth, NUMBERED],
      ])("clears the line and nothing else when %s", (_, rows, scan, shown = OLD) => {
        expect(only(plan(rows, { "scan-1": scan }, showing(shown))).steps).toEqual([CLEARS]);
      });

      it.each<[string, LogEntry[], DriveNow | null, string?]>([
        ["a person renamed it, and no run did", [], file(INBOX.id, "Mine.pdf")],
        ["a person renamed it before the run did", [later({ oldValue: "Mine.pdf" })], inMonth],
        ["a person renamed it after the run did", [later()], file(MONTH.id, "Mine.pdf")],
        ["a person renamed it between two runs", [later(), again({ oldValue: "Mine.pdf" })], file(MONTH.id, SECOND)],
        [
          "Google failed the run's rename, a person renamed it, and the next run did",
          [later(), again({ oldValue: "Mine.pdf", newValue: NAME })],
          inMonth,
        ],
        [
          "a person renamed it after the run did, and the next run kept that name",
          [later(), again({ oldValue: "Mine.pdf", newValue: "Mine.pdf" })],
          file(MONTH.id, "Mine.pdf"),
        ],
        ["a run renamed another file from that name", [later({ what: { name: NAME, id: "scan-9" } })], inMonth],
        ["the chip has text after it", [later()], inMonth, `${OLD} and a note`],
        ["the chip has text before it", [later()], inMonth, `See ${OLD}`],
        ["the chip shows a name from between two runs", [later(), again()], file(MONTH.id, SECOND), NAME],
        ["the scan is gone", [later()], null],
      ])("keeps the filing when %s", (_, rows, scan, shown = OLD) => {
        const { undo, kept, leftInMonth } = plan(rows, scan === null ? {} : { "scan-1": scan }, showing(shown));
        expect([undo, kept.map((k) => k.reason.kind), leftInMonth]).toEqual([[], ["words by the chip"], []]);
      });

      it("keeps the filing when the run renamed it before it was filed", () => {
        const groups = logOf(later(), filing("scan-1"));
        const now = nowOf({ ...showing(OLD), files: { "scan-1": inMonth } });
        expect(only(planUndo(changes(groups, FILED), groups, now)).kept).toEqual([[FILED, "words by the chip"]]);
      });

      it("keeps the filing when the chip is another file's, by the same name", () => {
        const { undo, kept } = plan([later()], { "scan-1": inMonth }, showing(OLD, "scan-9"));
        expect([undo, kept.map((k) => k.reason)]).toEqual([[], [{ kind: "changed by hand", target: "cell" }]]);
      });

      it("asks again when the log showed the run's rename only after the preview", () => {
        const [before, after] = [[], [later()]].map((rows) => plan(rows, { "scan-1": inMonth }, showing(OLD)));
        expect([before!.undo.length, after!.undo.length]).toEqual([0, 1]);
        expect(after!.digest).not.toBe(before!.digest);
      });
    });

    it("clears the line and nothing else, and tells of the later run's move", () => {
      const { leftInMonth, ...rest } = plan([later()], { "scan-1": inMonth });
      expect(only({ ...rest, leftInMonth }).steps).toEqual([CLEARS]);
      expect(leftInMonth).toEqual([
        {
          ...{
            change: FILED,
            names: [NAME],
            canMoveBack: true,
            movedBy: expect.objectContaining({ id: `${LATER}-1` }),
          },
          ...{ folder: `${MONTH.path} [${MONTH.id}]`, from: `${INBOX.path} [${INBOX.id}]` },
        },
      ]);
    });

    it("says that the app can't move it back when the inbox it came from is gone", () => {
      const { leftInMonth } = plan([later()], { "scan-1": inMonth }, { gone: [INBOX.id] });
      expect(leftInMonth).toMatchObject([{ canMoveBack: false }]);
    });

    const market = { run: LATER, change: `${LATER}-2`, row: 3, rowIs: MARKET_LINE.join(" · ") };
    const onMarket = cellEntry("Receipt", EMPTY, { kind: "chip", fileId: "scan-1" }, market);
    const both = october(onLine, line(...MARKET_LINE, { rec: chipCell("scan-1", NAME) }));
    const undoneMove = entry({
      ...{ kind: "undo", where: "Tool spreadsheet", why: UNDONE_WHOLE },
      ...{ run: ADMIN, change: `${ADMIN}-1`, undoes: `${LATER}-1` },
    });
    it.each<[string, LogEntry[], DriveNow, Parameters<typeof nowOf>[0]?]>([
      ["no run has moved the scan", [], file(INBOX.id, "Scan 0001.pdf")],
      ["the filing has the move itself", [moved], inMonth],
      ["the filing has a move Google failed, and a later run made it", [moved, later()], inMonth],
      ["a person moved the scan, and no change did", [], inMonth],
      ["a person put the scan back in the inbox", [later()], file(INBOX.id, NAME)],
      ["a person moved the scan on", [later()], file(OTHER.id, NAME)],
      ["the later change set the scan aside in another folder", [later({ to: OTHER })], file(OTHER.id, NAME)],
      ["the later change was undone", [later(), undoneMove], inMonth],
      ["a later change filed the scan on another line", [onMarket, later(market)], inMonth, { tabs: tab(both) }],
      ["the scan is on another line too", [later(), onMarket], inMonth, { tabs: tab(both) }],
    ])("tells of nothing when %s", (_, rows, scan, over) => {
      const { undo, leftInMonth } = plan(rows, { "scan-1": scan }, over);
      expect([undo.map((c) => c.id), leftInMonth]).toEqual([[FILED], []]);
    });

    it("tells of the pages of its combined file, and of no other receipt's scan in that folder", () => {
      const upload = entry({
        kind: "file uploaded",
        where: "Drive",
        what: { name: NAME, id: "combined-1" },
        to: MONTH,
      });
      const page = (n: number, change: string) =>
        moveEntry(`scan-${n}`, `Page ${n}.pdf`, { run: LATER, change: `${LATER}-${change}` });
      const groups = logOf(...[filing("combined-1"), upload], ...[page(1, "1"), page(2, "1"), page(3, "2")]);
      const pageOf = (n: number, mergedInto: string) => ({ ...file(MONTH.id, `Page ${n}.pdf`), mergedInto });
      const files = {
        ...{ "combined-1": file(MONTH.id, NAME), [MONTH.id]: file(YEAR, "October") },
        ...{ "scan-1": pageOf(1, "combined-1"), "scan-2": pageOf(2, "combined-1"), "scan-3": pageOf(3, "combined-2") },
      };
      const own = changes(groups, FILED);
      const shown = october(line(...SHOP_LINE, { rec: chipCell("combined-1") }));
      expect(undoReads(own, groups).files).toEqual(expect.arrayContaining(["scan-1", "scan-2", "scan-3"]));
      const { steps, leftInMonth } = planUndo(own, groups, nowOf({ tabs: tab(shown), files }));
      expect(steps.map((s) => s.kind)).toEqual(["cell", "file to duplicates"]);
      expect(leftInMonth).toMatchObject([{ names: ["Page 1.pdf", "Page 2.pdf"], canMoveBack: true }]);
    });
  });

  it("leaves a move alone that no filing was to make, whether Google made it or not", () => {
    const groups = logOf(moved);
    const plan = planUndo(
      changes(groups, `${RUN}-1`),
      groups,
      nowOf({ files: { "scan-1": file(INBOX.id, "Scan 0001.pdf") } }),
    );
    expect(only(plan).kept).toEqual([[`${RUN}-1`, "changed by hand"]]);
  });
});

describe("file properties (#59 P0: one row per key)", () => {
  const props = (key: string, old: Exact, now: Exact, over: Partial<LogEntry> = {}) =>
    entry({
      kind: "file properties",
      where: "Drive",
      what: { name: "Example Shop.pdf", id: "scan-1" },
      column: key,
      oldExact: old,
      newExact: now,
      ...over,
    });

  it("writes each key's old value back, and `none` for a key the file didn't hold: no key is removed", () => {
    const groups = logOf(props("scan.target", EMPTY, text("test")), props("scan.v", text("0"), text("1")));
    const now = nowOf({
      files: {
        "scan-1": { folder: MONTH.id, name: "Example Shop.pdf", properties: { "scan.target": "test", "scan.v": "1" } },
      },
    });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(only(plan).steps).toEqual([
      { kind: "file properties", fileId: "scan-1", key: "scan.target", value: "none", was: "test" },
      { kind: "file properties", fileId: "scan-1", key: "scan.v", value: "0", was: "1" },
    ]);
  });

  it("keeps the change when a key holds something else now", () => {
    const groups = logOf(props("scan.target", EMPTY, text("test")));
    const now = nowOf({
      files: { "scan-1": { folder: MONTH.id, name: "Example Shop.pdf", properties: { "scan.target": "none" } } },
    });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(plan.kept[0]!.reason).toEqual({ kind: "changed by hand", target: "property" });
  });

  it("undoes a filing's move and its property rows together, on rows the real write path logged", async () => {
    const { fakes, groups, finance, tool } = await filedThroughTheWritePath();
    const reads = undoReads(changes(groups, `${RUN}-1`), groups);
    const now = await readNow(fakes, reads, { "Finance sheet": finance, "Tool spreadsheet": tool });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(reads).toEqual({
      tabs: [{ where: "Finance sheet", tab: OCT }],
      everyLine: false,
      files: ["scan-1"],
      folders: [expect.any(String)],
      uploadsIn: [],
      messages: [],
      labelNames: [],
    });
    expect(only(plan).steps).toEqual([
      expect.objectContaining({ kind: "cell", column: "Receipt", value: { kind: "clear" }, row: 1, col: 5 }),
      {
        kind: "move file",
        fileId: "scan-1",
        from: expect.any(String),
        to: expect.any(String),
        name: "Example Shop.pdf",
      },
      { kind: "file properties", fileId: "scan-1", key: "scan.target", value: "none", was: "test" },
    ]);
  });
});

describe("a form the program made and put in the month's folder itself (#74)", () => {
  const FORM = "Example Shop_MDR.pdf";
  const what = { name: FORM, id: "form-1" };
  const property = (column: string, value: string) =>
    entry({ kind: "file properties", where: "Drive", what, column, oldExact: EMPTY, newExact: text(value) });
  const uploaded = (isRecord = true) => [
    entry({ kind: "file uploaded", where: "Drive", what, to: MONTH }),
    property("scan.v", "1"),
    ...(isRecord ? [property("scan.record", "missing-receipt-form")] : []),
  ];
  const cells = [
    cellEntry("Receipt", EMPTY, { kind: "chip", fileId: "form-1" }),
    cellEntry("Details", text("Snacks"), text("Snacks; Missing Receipt Form")),
  ];
  const planned = (entries: LogEntry[], shown: Parameters<typeof line>[3], isRecord = true) => {
    const properties = { "scan.v": "1", ...(isRecord ? { "scan.record": "missing-receipt-form" } : {}) };
    const groups = logOf(...entries);
    const now = nowOf({
      tabs: tab(october(line("01.10.2026", "Example Shop", "€12.50", shown))),
      files: {
        "form-1": { folder: MONTH.id, name: FORM, properties },
        [MONTH.id]: { folder: YEAR, name: "(10) October 2026 Receipts", properties: {} },
      },
    });
    return only(planUndo(changes(groups, `${RUN}-1`), groups, now));
  };
  const TO_DUPLICATES = {
    kind: "file to duplicates",
    fileId: "form-1",
    from: MONTH.id,
    yearFolder: YEAR,
    name: FORM,
  };
  const VERSION_BACK = { kind: "file properties", fileId: "form-1", key: "scan.v", value: "none", was: "1" };

  it("goes to Duplicates and still says what it is: only its kind isn't taken back", () => {
    const { steps, kept } = planned([...uploaded(), ...cells], {
      det: cell("Snacks; Missing Receipt Form"),
      rec: chipCell("form-1", FORM),
    });
    expect(kept).toEqual([]);
    expect(steps).toEqual([
      TO_DUPLICATES,
      VERSION_BACK,
      expect.objectContaining({ kind: "cell", column: "Receipt", value: { kind: "clear" } }),
      expect.objectContaining({ kind: "cell", column: "Details", value: { kind: "text", text: "Snacks" } }),
    ]);
  });

  // A write is logged before it is made, so the log has cells of a write that Google then refused.
  it("goes there too when its line's cells never landed: they show what they did before", () => {
    const { steps, kept } = planned([...uploaded(), ...cells], { det: cell("Snacks") });
    expect(kept).toEqual([]);
    expect(steps).toEqual([TO_DUPLICATES, VERSION_BACK]);
  });

  it("goes there too, and leaves alone what somebody put on the line since", () => {
    const { steps, kept } = planned([...uploaded(), ...cells], { det: cell("Asked the shop"), rec: cell("N/A") });
    expect(kept).toEqual([]);
    expect(steps).toEqual([TO_DUPLICATES, VERSION_BACK]);
  });

  it("goes there with its note, whatever somebody put in Receipt, unless that is a form another change filed", () => {
    const shown = { det: cell("Snacks; Missing Receipt Form"), rec: chipCell("other-1", "Other_MDR.pdf") };
    const NOTE_BACK = { kind: "cell", column: "Details", value: { kind: "text", text: "Snacks" } };
    const stopped = [...uploaded(), ...cells];
    expect(planned(stopped, shown).steps).toEqual([TO_DUPLICATES, VERSION_BACK, expect.objectContaining(NOTE_BACK)]);
    const change = `${RUN}-2`;
    const onLine = cellEntry("Receipt", EMPTY, { kind: "chip", fileId: "other-1" }, { change });
    // The command line's `file` uploads nothing: it only fills the line. What it leaves on an equal line looks the same.
    const noted = cellEntry("Details", text("Snacks"), text("Snacks; Missing Receipt Form"), { change });
    const other = { name: "Other_MDR.pdf", id: "other-1" };
    const made = [
      entry({ kind: "file uploaded", where: "Drive", what: other, to: MONTH, change }),
      entry({
        ...{ kind: "file properties", where: "Drive", what: other, column: "scan.record", change },
        ...{ oldExact: EMPTY, newExact: text("missing-receipt-form") },
      }),
    ];
    for (const its of [
      [onLine, noted],
      [...made, onLine],
    ]) {
      const { steps } = planned([...stopped, ...its], shown);
      expect(steps.filter((s) => s.kind === "cell")).toEqual([]);
    }
  });

  it("is looked for on every line's tab only when its filing stopped at its line", () => {
    const item = { kind: "row added", where: "Tool spreadsheet", tab: "Needs attention", row: 2 } as const;
    const everyLine = (...entries: LogEntry[]) => {
      const groups = logOf(...entries);
      return undoReads(changes(groups, `${RUN}-1`), groups).everyLine;
    };
    const closed = entry({ ...item, column: "Key", oldExact: EMPTY, newExact: text("1/demo") });
    expect(everyLine(...uploaded(), ...cells)).toBe(true);
    expect(everyLine(...uploaded(), ...cells, closed)).toBe(false);
    expect(everyLine(...uploaded(false), ...cells)).toBe(false);
  });

  it("takes back what did land: the note, and the @ of a chip that Sheets dropped", () => {
    const dropped = cellEntry("Receipt", { kind: "chip", fileId: "form-1" }, text("@"), { why: LANDED_DIFFERENTLY });
    const link = cellEntry("Receipt", text("@"), { kind: "link", url: CHIP("form-1"), label: FORM });
    const { steps } = planned([...uploaded(), ...cells, dropped, link], {
      det: cell("Snacks; Missing Receipt Form"),
      rec: cell("@"),
    });
    expect(steps.slice(2)).toEqual([
      expect.objectContaining({ kind: "cell", column: "Receipt", value: { kind: "clear" } }),
      expect.objectContaining({ kind: "cell", column: "Details", value: { kind: "text", text: "Snacks" } }),
    ]);
  });

  // The item is closed once the line has the form, so then somebody took the chip away, and may have put it elsewhere.
  it("stays once its line had it and shows something else by now, and so does any other upload whose chip is gone", () => {
    const item = {
      kind: "row added",
      where: "Tool spreadsheet",
      tab: "Needs attention",
      row: 2,
      column: "Key",
    } as const;
    const KEPT = { steps: [], kept: [[`${RUN}-1`, "changed by hand"]] };
    const filed = [...uploaded(), ...cells, entry({ ...item, oldExact: EMPTY, newExact: text("1/demo") })];
    expect(planned(filed, { det: cell("Snacks; Missing Receipt Form") })).toMatchObject(KEPT);
    expect(planned([...uploaded(false), ...cells], { det: cell("Snacks") }, false)).toMatchObject(KEPT);
  });

  it("stays when another line of the tab shows it, whatever the log has", () => {
    const groups = logOf(...uploaded(), ...cells);
    const now = nowOf({
      tabs: tab(
        october(
          line("01.10.2026", "Example Shop", "€12.50", { det: cell("Snacks") }),
          line("02.10.2026", "Example Market", "€12.50", { rec: chipCell("form-1", FORM) }),
        ),
      ),
      files: { "form-1": { folder: MONTH.id, name: FORM, properties: {} } },
    });
    expect(only(planUndo(changes(groups, `${RUN}-1`), groups, now))).toMatchObject({ steps: [], undone: [] });
  });
});

describe("labels", () => {
  const labelled = () =>
    logOf(
      entry({ kind: "label", where: "Gmail", to: "Receipts/Filed", why: LABEL_MADE_WHY }),
      entry({
        kind: "label",
        where: "Gmail",
        what: { id: "msg-1" },
        from: "INBOX, Receipts/New",
        to: "Receipts/Filed",
        why: "Every document filed",
      }),
    );
  const labelIds = { "Receipts/Filed": "label-filed", "Receipts/New": "label-new" };

  it("puts an email's labels back and leaves the label it made", () => {
    const groups = labelled();
    const now = nowOf({ messages: { "msg-1": ["label-filed"] }, labelIds });

    const plan = planUndo(changes(groups, `${RUN}-1`), groups, now);

    expect(only(plan).steps).toEqual([
      { kind: "labels", messageId: "msg-1", add: ["INBOX", "label-new"], remove: ["label-filed"] },
    ]);
  });

  it("keeps a change when a later one added the same label again, and not when it added another", () => {
    const label = (n: number, from: string, to: string) =>
      entry({ kind: "label", where: "Gmail", what: { id: "msg-1" }, from, to, change: `${RUN}-${n}` });
    const now = nowOf({
      messages: { "msg-1": ["label-filed", "label-other"] },
      labelIds: { ...labelIds, Other: "label-other" },
    });
    const undone = (later: string) => {
      const groups = logOf(label(1, "INBOX", "Receipts/Filed"), label(2, "", later));
      return planUndo(changes(groups, `${RUN}-1`), groups, now);
    };
    expect(undone("Receipts/Filed").kept.map((k) => k.reason.kind)).toEqual(["changed by a later change"]);
    expect(only(undone("Other")).steps).toMatchObject([{ add: ["INBOX"], remove: ["label-filed"] }]);
  });

  it("keeps label changes on the test copy: Gmail has no test copy", () => {
    const groups = labelled();
    const now = nowOf({ messages: { "msg-1": ["label-filed"] }, labelIds, testCopy: true });

    expect(planUndo(changes(groups, `${RUN}-1`), groups, now).kept[0]!.reason).toEqual({
      kind: "labels on the test copy",
    });
  });

  it("keeps a change whose labels changed since, or whose label it can't find", () => {
    const groups = labelled();
    const moved = nowOf({ messages: { "msg-1": ["INBOX", "label-filed"] }, labelIds });
    const unknown = nowOf({ messages: { "msg-1": ["label-filed"] }, labelIds: { "Receipts/Filed": "label-filed" } });

    expect(planUndo(changes(groups, `${RUN}-1`), groups, moved).kept[0]!.reason).toEqual({
      kind: "changed by hand",
      target: "message",
    });
    expect(planUndo(changes(groups, `${RUN}-1`), groups, unknown).kept[0]!.reason).toEqual({
      kind: "label unknown",
      name: "Receipts/New",
    });
  });
});

describe("changes undo keeps whole", () => {
  it("keeps a tab and its header (Q17 a), and imported rows (Q3)", () => {
    const groups = logOf(
      entry({ where: "Tool spreadsheet", kind: "tab added", tab: "Settings", why: "Set up the tool spreadsheet" }),
      entry({
        where: "Tool spreadsheet",
        tab: "Settings",
        row: 1,
        column: "A",
        oldExact: EMPTY,
        newExact: text("Setting"),
      }),
      entry({ change: `${RUN}-2`, kind: "row added", tab: OCT, row: 2, column: "Date", newExact: text("01.10.2026") }),
    );

    const plan = planUndo(changes(groups, `${RUN}-1`, `${RUN}-2`), groups, nowOf({}));

    expect(only(plan).kept).toEqual([
      [`${RUN}-2`, "imported rows"],
      [`${RUN}-1`, "tab made"],
    ]);
  });

  it("keeps a kind it has no handler for", () => {
    const groups = groupLog([{ ...logOf(cellEntry("Receipt", EMPTY, text("N/A"))).rows[1]!, kind: "file copied" }]);

    expect(planUndo(changes(groups, `${RUN}-1`), groups, nowOf({})).kept[0]!.reason).toEqual({
      kind: "no handler",
      rowKind: "file copied",
    });
  });

  it("keeps a change whose one target two handlers would take: an upload then a move of one file", () => {
    const groups = logOf(
      cellEntry("Receipt", EMPTY, { kind: "chip", fileId: "up-1" }),
      entry({ kind: "file uploaded", where: "Drive", what: { name: "Example Shop.pdf", id: "up-1" }, to: INBOX }),
      moveEntry("up-1", "Example Shop.pdf"),
    );

    expect(planUndo(changes(groups, `${RUN}-1`), groups, nowOf({})).kept[0]!.reason).toEqual({
      kind: "no handler",
      rowKind: "file uploaded, file moved",
    });
  });

  it("keeps a change already undone, and an undo's own change (Q2)", () => {
    const undo = entry({
      run: ADMIN,
      change: `${ADMIN}-1`,
      via: "app",
      undoes: `${RUN}-1`,
      ...{ tab: OCT, row: 2, column: "Receipt", rowIs: SHOP, oldExact: text("N/A"), newExact: EMPTY },
    });
    const allBack = undoRow(`${RUN}-1`);
    const groups = logOf(cellEntry("Receipt", EMPTY, text("N/A")), undo, allBack);

    const plan = planUndo(changes(groups, `${RUN}-1`, `${ADMIN}-1`), groups, nowOf({}));

    expect(only(plan).kept).toEqual([
      [`${ADMIN}-1`, "an undo"],
      [`${RUN}-1`, "already undone"],
    ]);
  });
});

/** The row that says all of a change is back. */
const undoRow = (undoes: string): LogEntry =>
  entry({
    ...{ run: ADMIN, change: `${ADMIN}-1`, via: "app", undoes },
    ...{ kind: "undo", where: "Tool spreadsheet", why: UNDONE_WHOLE },
  });

describe("an undo that broke off, for each kind of thing it puts back", () => {
  /** The rows an undo logs before it writes, with no row that says all is back. */
  const tried = (over: Partial<LogEntry>): LogEntry =>
    entry({ run: ADMIN, change: `${ADMIN}-1`, via: "app", undoes: `${RUN}-1`, ...over });
  const DUPLICATES = { path: "2026 Demo Finances / Duplicates", id: "folder-dup" };
  const cat = cellEntry("Category", EMPTY, text("Groceries"));
  const triedCat = tried({ tab: OCT, row: 2, column: "Category", rowIs: SHOP, oldExact: text("Groceries") });
  const here = (category: string) =>
    tab(october(line("01.10.2026", "Example Shop", "€12.50", { cat: cell(category) })));
  const file = (folder: string, properties: Record<string, string> = {}): DriveNow => ({
    folder,
    name: "Example Shop.pdf",
    properties,
  });
  const label = entry({ kind: "label", where: "Gmail", what: { id: "mail-1" }, from: "INBOX", to: "Filed" });
  const details = entry({
    kind: "file properties",
    where: "Drive",
    what: { name: "Example Shop.pdf", id: "scan-1" },
    column: "scan.vendor",
    oldExact: EMPTY,
    newExact: text("Shop"),
  });
  const upload = entry({
    kind: "file uploaded",
    where: "Drive",
    what: { name: "Example Shop.pdf", id: "scan-1" },
    to: MONTH,
  });
  const toDuplicates = tried({
    kind: "file moved",
    where: "Drive",
    what: { name: "Example Shop.pdf", id: "scan-1" },
    from: MONTH,
    to: DUPLICATES,
  });
  const month = { [MONTH.id]: { folder: YEAR, name: "October", properties: {} } };
  const mail = (...on: string[]) => ({ messages: { "mail-1": on }, labelIds: { Filed: "L-filed" } });

  it.each<[string, LogEntry[], (back: boolean) => Parameters<typeof nowOf>[0]]>([
    [
      "a file moved",
      [moveEntry("scan-1", "Example Shop.pdf")],
      (b) => ({ files: { "scan-1": file(b ? INBOX.id : "elsewhere") } }),
    ],
    [
      "an upload",
      [upload, toDuplicates],
      (b) => ({ files: { ...month, "scan-1": file(b ? DUPLICATES.id : "elsewhere") } }),
    ],
    ["an email's labels", [label], (b) => mail(...(b ? ["INBOX"] : ["INBOX", "L-filed"]))],
    [
      "a file's details",
      [details],
      (b) => ({ files: { "scan-1": file(INBOX.id, { "scan.vendor": b ? "none" : "Mine" }) } }),
    ],
  ])("goes on with a cell when %s is back, and keeps the rest when it is neither", (_what, rows, now) => {
    const groups = logOf(cat, ...rows, triedCat);
    const planned = (back: boolean) =>
      only(planUndo(changes(groups, `${RUN}-1`), groups, nowOf({ tabs: here("Groceries"), ...now(back) })));

    expect(planned(true)).toMatchObject({ undone: [`${RUN}-1`], kept: [] });
    expect(planned(true).steps.map((s) => s.kind)).toEqual(["cell"]);
    expect(planned(false)).toMatchObject({ undone: [], kept: [[`${RUN}-1`, expect.stringMatching(/^changed/)]] });
  });

  it("is told as undone when all is back and only the row that says so is missing", () => {
    const groups = logOf(cat, triedCat);
    const plan = planUndo(changes(groups, `${RUN}-1`), groups, nowOf({ tabs: here("") }));
    expect(only(plan)).toMatchObject({ steps: [], undone: [], kept: [[`${RUN}-1`, "already undone"]] });
  });

  it("keeps what a later change wrote, found by the line's words once a line was added above", () => {
    // The later run gave the line the same Category again, when it was one row further down.
    const later = cellEntry("Category", EMPTY, text("Groceries"), { run: LATER, change: `${LATER}-1`, row: 3 });
    const above = line("01.10.2026", "Another Shop", "€1.00");
    const now = nowOf({ tabs: tab(october(above, line("01.10.2026", "Example Shop", "€12.50"))) });
    const plan = (...rows: LogEntry[]) => {
      const groups = logOf(cat, triedCat, ...rows);
      return only(planUndo(changes(groups, `${RUN}-1`), groups, now));
    };

    expect(plan().undone).toEqual([`${RUN}-1`]);
    expect(plan(later)).toMatchObject({ undone: [], kept: [[`${RUN}-1`, "changed by a later change"]] });
    // Another line at the logged number is no reason to keep this one.
    const other = cellEntry("Category", EMPTY, text("Office"), {
      ...{ run: LATER, change: `${LATER}-1`, rowIs: "01.10.2026 · Another Shop · €1.00" },
    });
    expect(plan(other).undone).toEqual([`${RUN}-1`]);
    // Nor is a later change of this one that was itself taken back, once all of it is back.
    const undo = { run: "20261117-090000-d4e5f6", change: "20261117-090000-d4e5f6-1", undoes: `${LATER}-1` };
    const laterBack = cellEntry("Category", text("Groceries"), EMPTY, { ...undo, row: 3 });
    const said = entry({ ...undo, kind: "undo", where: "Tool spreadsheet", why: UNDONE_WHOLE });
    expect(plan(later, laterBack)).toMatchObject({ undone: [], kept: [[`${RUN}-1`, "changed by a later change"]] });
    expect(plan(later, laterBack, said).undone).toEqual([`${RUN}-1`]);
  });

  it("goes on when another change wrote the same thing before the undo began, as the first undo did", () => {
    // Another run gave the email a label of its own.
    const other = entry({ ...label, run: LATER, change: `${LATER}-1`, from: "", to: "Mine" });
    const triedLabel = tried({ ...label, from: "Filed", to: "INBOX", undoes: `${RUN}-1`, change: `${ADMIN}-1` });
    const now = nowOf({
      messages: { "mail-1": ["L-filed", "L-mine"] },
      labelIds: { Filed: "L-filed", Mine: "L-mine" },
    });
    const plan = (...rows: LogEntry[]) => {
      const groups = logOf(label, ...rows);
      return only(planUndo(changes(groups, `${RUN}-1`), groups, now));
    };
    expect(plan(other).undone).toEqual([`${RUN}-1`]);
    expect(plan(other, { ...triedLabel, run: ADMIN }).undone).toEqual([`${RUN}-1`]);
  });
});

describe("the digest", () => {
  const groups = logOf(cellEntry("Category", EMPTY, text("Groceries")));
  const grid = (category: string, details = "") =>
    tab(october(line("01.10.2026", "Example Shop", "€12.50", { cat: cell(category), det: cell(details) })));

  it("is the same for the same inputs, and changes when any input the plan read changes", () => {
    const digest = (now: UndoNow, g = groups) => planUndo(changes(g, `${RUN}-1`), g, now).digest;
    const undone = groupLog([
      ...groups.rows,
      ...parseLog([buildLogRow(entry({ run: ADMIN, change: `${ADMIN}-1`, undoes: `${RUN}-1`, via: "app" }))], 2026).map(
        (r) => ({ ...r, place: { year: 2026, index: 99 } }),
      ),
    ]);

    expect(digest(nowOf({ tabs: grid("Groceries") }))).toBe(digest(nowOf({ tabs: grid("Groceries") })));
    expect(digest(nowOf({ tabs: grid("Groceries") }))).toMatch(/^[0-9a-f]{64}$/);
    expect(digest(nowOf({ tabs: grid("Office") }))).not.toBe(digest(nowOf({ tabs: grid("Groceries") })));
    expect(digest(nowOf({ tabs: grid("Groceries"), inboxes: [] }))).not.toBe(
      digest(nowOf({ tabs: grid("Groceries") })),
    );
    expect(digest(nowOf({ tabs: grid("Groceries") }), undone)).not.toBe(digest(nowOf({ tabs: grid("Groceries") })));
  });

  it("doesn't go by the order Drive gives a file's properties in, but by each of them", () => {
    const what = { name: "Example Shop.pdf", id: "scan-1" };
    const row = { kind: "file properties", where: "Drive", what, column: "scan.target" } as const;
    const g = logOf(entry({ ...row, oldExact: EMPTY, newExact: text("test") }));
    const digest = (properties: Record<string, string>) => {
      const now = nowOf({ files: { "scan-1": { folder: MONTH.id, name: "Example Shop.pdf", properties } } });
      const plan = planUndo(changes(g, `${RUN}-1`), g, now);
      expect(plan.undo).toHaveLength(1);
      return plan.digest;
    };
    const one = digest({ "scan.v": "1", "scan.target": "test", "scan.is": "scan" });
    expect(digest({ "scan.is": "scan", "scan.target": "test", "scan.v": "1" })).toBe(one);
    expect(digest({ "scan.is": "batch", "scan.target": "test", "scan.v": "1" })).not.toBe(one);
  });

  it("doesn't go by the order Gmail gives an email's labels in, but by each of them", () => {
    const g = logOf(entry({ kind: "label", where: "Gmail", what: { id: "msg-1" }, from: "", to: "Filed" }));
    const digest = (...on: string[]) => {
      const plan = planUndo(
        changes(g, `${RUN}-1`),
        g,
        nowOf({ messages: { "msg-1": on }, labelIds: { Filed: "l-1" } }),
      );
      expect(plan.undo).toHaveLength(1);
      return plan.digest;
    };
    expect(digest("UNREAD", "l-1", "l-2")).toBe(digest("l-1", "l-2", "UNREAD"));
    expect(digest("l-1", "l-2")).not.toBe(digest("l-1", "l-2", "UNREAD"));
  });
});

describe("the registry (§5.4)", () => {
  it("gives every Kind one handler, and a row no handler matches the fallback", () => {
    const row = logOf(cellEntry("Receipt", EMPTY, text("N/A"))).rows[1]!;
    for (const kind of LOG_KINDS) expect(() => handlerFor({ ...row, kind })).not.toThrow();
    expect(handlerFor({ ...row, kind: "file copied" }).name).toBe("no handler");
  });

  it("fails when two handlers match one row", () => {
    const row = logOf(cellEntry("Receipt", EMPTY, text("N/A"))).rows[1]!;
    const twin: UndoHandler = { ...HANDLERS.find((h) => h.matches(row))!, name: "twin" };

    expect(() => handlerFor(row, [...HANDLERS, twin])).toThrow(/Two undo handlers match a cell row: cell, twin/);
  });
});

describe("what to read", () => {
  it("lists each tab, file, folder, message and label name the plan reads, once each", () => {
    const groups = logOf(
      cellEntry("Receipt", EMPTY, { kind: "chip", fileId: "combined-1" }),
      cellEntry("Details", EMPTY, text("x")),
      entry({ kind: "file uploaded", where: "Drive", what: { name: "Example Shop.pdf", id: "combined-1" }, to: MONTH }),
      moveEntry("scan-1", "Example Shop.pdf"),
      entry({ kind: "label", where: "Gmail", what: { id: "msg-1" }, from: "INBOX", to: "Receipts/Filed" }),
      cellEntry(
        "Receipt",
        EMPTY,
        { kind: "chip", fileId: "combined-1" },
        { change: `${RUN}-2`, tab: "(09) September 2026", row: 3 },
      ),
    );

    const reads: UndoReads = undoReads(changes(groups, `${RUN}-1`), groups);

    expect(reads).toEqual({
      tabs: [
        { where: "Finance sheet", tab: OCT },
        { where: "Finance sheet", tab: "(09) September 2026" },
      ],
      everyLine: false,
      files: ["combined-1", MONTH.id, "scan-1"],
      folders: [INBOX.id],
      uploadsIn: [MONTH.id],
      messages: ["msg-1"],
      labelNames: ["INBOX", "Receipts/Filed"],
    });
  });
});

/** A filing through the real write path on the fakes: the chip, then the move with a public property. */
async function filedThroughTheWritePath() {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
  const { tool } = await toolSpreadsheetIn(fakes);
  const finance: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
  const inbox = fakes.drive.addPath(["2026 Demo Finances", "Demo scans"]);
  const month = fakes.drive.addPath(["2026 Demo Finances", "(10) October 2026 Receipts"]);
  const sheet = await fakes.sheet(finance.id).addMonth(OCT, [line("01.10.2026", "Example Shop", "€12.50").slice(0, 6)]);
  fakes.drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");

  const logged = withLog(fakes, demoContext(tool, { run: RUN }));
  await logged.start();
  logged.assign("scan-1", "Filed: exact amount, one open row", { cells: [{ tab: OCT, row: 1 }], files: ["scan-1"] });
  await (
    await logged.openSheets(finance)
  ).writeCells(sheet.sheetId, [{ row: 1, col: 5, value: { kind: "fileChip", uri: CHIP("scan-1") } }]);
  await (
    await logged.openDrive()
  ).moveFile("scan-1", {
    from: inbox,
    to: month,
    name: "Example Shop.pdf",
    properties: { "scan.target": "test" },
  });
  await logged.finish("Filed 1");

  return { fakes, groups: await groupsIn(fakes, tool.id), finance: finance.id, tool: tool.id };
}

/** This year's log in the tool folder, read and grouped. */
async function groupsIn(fakes: FakePorts, toolId: string): Promise<LogGroups> {
  const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, toolId);
  return groupLog(parseLog(await (await store.find(2026))!.read(), 2026));
}

/** What the reads name, read from the fakes, as 55a's run will read it. */
async function readNow(fakes: FakePorts, reads: UndoReads, ids: Record<string, string>): Promise<UndoNow> {
  const tabs: Record<string, CellInfo[][]> = {};
  for (const { where, tab: t } of reads.tabs) tabs[`${where}/${t}`] = await fakes.sheet(ids[where]!).readCells(t);
  const files: Record<string, DriveNow> = {};
  for (const id of reads.files) {
    const file = await fakes.drive.getFile(id);
    files[id] = { folder: await fakes.drive.parentOf(id), name: file.name, properties: file.properties ?? {} };
  }
  return nowOf({ tabs, files });
}
