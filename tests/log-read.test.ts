// The log reader (#55 §5.2, 55r): the rows of the yearly logs read back into runs, single actions and Changes, for
// undo (#55), the changed-since check (#58), the stopped import (#54) and the problem report (#77). Rows are built
// with `buildLogRow`, or written through `withLog` over the fakes and read back through `LogStore`. Synthetic data.

import { describe, expect, it } from "vitest";
import type { SpreadsheetTarget } from "../src/shared/config";
import { buildLogRow, LOG_COLUMNS, type LogEntry } from "../src/shared/log/format";
import {
  changesSince,
  folderId,
  groupLog,
  itemId,
  lastRun,
  parseLog,
  type LogRow,
  type LogRun,
  undoneFilings,
} from "../src/shared/log/read";
import { LogStore } from "../src/shared/log/store";
import type { CellWrite } from "../src/shared/sheet-cells";
import { LABEL_MADE_WHY } from "../src/shared/write-path/gmail";
import { LANDED_DIFFERENTLY, withLog, type LogRunContext } from "../src/shared/write-path/run";
import { cell } from "../src/sandbox/fakes/sheets";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./helpers/log-rows";

const RUN = "20261114-152005-a1b2c3";
const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
const OCTOBER = "(10) October 2026";
const CHIP = (id: string) => `https://drive.google.com/file/d/${id}/view`;

/** A month row: date, vendor, amount, Category, Details, Receipt. */
const line = (date: string, vendor: string, amount: string) => [
  cell(date),
  cell(vendor),
  cell(amount),
  cell("Groceries"),
  cell(""),
  cell(""),
];
const chip = (row: number, id: string): CellWrite => ({ row, col: 5, value: { kind: "fileChip", uri: CHIP(id) } });

/** The fakes with a tool spreadsheet, an inbox, a month folder and an October tab of three open rows. */
async function setUp(now = "2026-11-14T14:20:05.000Z") {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date(now), person: DEMO_PERSON });
  const { tool } = await toolSpreadsheetIn(fakes);
  const inbox = fakes.drive.addPath(["2026 Demo Finances", "Demo scans"]);
  const month = fakes.drive.addPath(["2026 Demo Finances", "(10) October 2026 Receipts"]);
  const october = await fakes
    .sheet(FINANCE.id)
    .addMonth(OCTOBER, [
      line("01.10.2026", "Example Shop", "€12.50"),
      line("02.10.2026", "Example Market", "€7.20"),
      line("03.10.2026", "Example Cafe", "€4.10"),
    ]);
  for (const n of [1, 2, 3]) fakes.drive.addScan(inbox, `scan-${n}`, `Scan 000${n}.pdf`, `m${n}`);
  /** A run (or, with `holdsLock: false`, a single action) on the logged ports. */
  const run = (over: Partial<LogRunContext> = {}) => withLog(fakes, demoContext(tool, over));
  return { fakes, tool, inbox, month, october, run };
}

/** Every row of the given years' logs, read back as the reader's callers read them. */
async function readBack(fakes: FakePorts, tool: SpreadsheetTarget, years = [2026]): Promise<LogRow[]> {
  const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, tool.id);
  const rows: LogRow[] = [];
  for (const year of years) {
    const log = await store.find(year);
    if (log !== null) rows.push(...parseLog(await log.read(), year));
  }
  return rows;
}

/** A log entry with every column a run fills, at 14.11.2026 15:20:05 CET; `over` changes any of it. */
function entry(over: Partial<LogEntry> = {}): LogEntry {
  return {
    time: new Date("2026-11-14T14:20:05.000Z"),
    offsetMinutes: 60,
    run: RUN,
    person: "The admin (admin@example.org)",
    why: "Filed: exact amount, one open row",
    change: `${RUN}-1`,
    kind: "cell",
    where: "Finance sheet",
    via: "CLI receipts-inbox file",
    version: "0.1.0",
    ...over,
  };
}

describe("parseLog", () => {
  it("reads each row by column position, with its place in the year's log", () => {
    const row = buildLogRow(
      entry({
        tab: "(10) October 2026",
        row: 4,
        column: "Receipt",
        oldValue: "",
        newValue: "Example Shop.pdf",
        rowIs: "03.10.2026 · Example Shop · €12.50",
        oldExact: { kind: "empty" },
        newExact: { kind: "chip", fileId: "scan-1" },
      }),
    );

    const [read] = parseLog([row], 2026);

    expect(read).toEqual({
      place: { year: 2026, index: 0 },
      time: "2026-11-14T15:20:05+01:00",
      run: RUN,
      person: "The admin (admin@example.org)",
      why: "Filed: exact amount, one open row",
      tab: "(10) October 2026",
      row: 4,
      column: "Receipt",
      oldValue: "",
      newValue: "Example Shop.pdf",
      what: "",
      from: "",
      to: "",
      change: `${RUN}-1`,
      kind: "cell",
      where: "Finance sheet",
      via: "CLI receipts-inbox file",
      rowIs: "03.10.2026 · Example Shop · €12.50",
      oldExact: "empty",
      newExact: "chip:scan-1",
      masked: false,
      undoes: "",
      version: "0.1.0",
    });
  });

  it("ignores a column added later at the right, and reads a missing one as blank", () => {
    const wide = [...buildLogRow(entry({ undoes: `${RUN}-7` })), "a later column"];
    // Sheets leaves off a row's empty cells at the right: here Undoes and Version.
    const short = buildLogRow(entry({ change: `${RUN}-2` })).slice(0, LOG_COLUMNS.indexOf("Undoes"));

    const [first, second] = parseLog([wide, short], 2026);

    expect(first).toMatchObject({ undoes: `${RUN}-7`, version: "0.1.0" });
    expect(second).toMatchObject({ change: `${RUN}-2`, undoes: "", version: "", place: { year: 2026, index: 1 } });
  });

  it("reads Masked as a flag and a blank Row as none", () => {
    const masked = buildLogRow(
      entry({ kind: "file moved", where: "Drive", what: { name: "DE00123456781234567890.pdf", id: "file-1" } }),
    );

    const [read] = parseLog([masked], 2026);

    expect(read).toMatchObject({ masked: true, row: null });
    expect(read!.what).toMatch(/ \(file-1\)$/);
    expect(read!.what).not.toContain("DE00123456781234567890");
  });

  it("skips a blank row but keeps every other row's place", () => {
    const rows = parseLog([buildLogRow(entry()), [], buildLogRow(entry({ change: `${RUN}-2` }))], 2026);

    expect(rows.map((r) => [r.change, r.place.index])).toEqual([
      [`${RUN}-1`, 0],
      [`${RUN}-2`, 2],
    ]);
  });
});

/** A run's `run started` or `run finished` row: Change blank, Where the tool spreadsheet. */
const runRow = (run: string, kind: "run started" | "run finished", why = "File receipts"): LogEntry =>
  entry({ run, kind, where: "Tool spreadsheet", why, change: "" });
/** One cell written in change `n` of `run`. */
const cellRow = (run: string, n: number, over: Partial<LogEntry> = {}): LogEntry =>
  entry({
    run,
    change: `${run}-${n}`,
    tab: OCTOBER,
    row: n + 1,
    column: "Receipt",
    oldExact: { kind: "empty" },
    newExact: { kind: "text", text: "N/A" },
    ...over,
  });
const rowsOf = (entries: LogEntry[], year = 2026): LogRow[] => parseLog(entries.map(buildLogRow), year);

describe("groupLog: runs and single actions", () => {
  it("tells a run, which has run rows, from a single action, which has none (R1)", () => {
    const single = "20261114-160000-c0ffee";
    const groups = groupLog(
      rowsOf([
        runRow(RUN, "run started"),
        cellRow(RUN, 1),
        runRow(RUN, "run finished", "Marked 1 row"),
        cellRow(single, 1, { via: "app" }),
      ]),
    );

    expect(groups.runs.map((r) => [r.id, r.kind, r.stopped, r.changes.map((c) => c.id)])).toEqual([
      [RUN, "run", false, [`${RUN}-1`]],
      [single, "single action", false, [`${single}-1`]],
    ]);
    expect(groups.runs[0]!.finished?.why).toBe("Marked 1 row");
  });

  it("calls a run with no run finished row stopped", () => {
    const groups = groupLog(rowsOf([runRow(RUN, "run started"), cellRow(RUN, 1)]));

    expect(groups.runs[0]).toMatchObject({ kind: "run", stopped: true, finished: null });
  });

  describe("a run whose start is in a year's log that wasn't read", () => {
    const crossed = "20251231-235900-aaaaaa";

    it("is a run by its finishing row", () => {
      const groups = groupLog(rowsOf([cellRow(crossed, 2), runRow(crossed, "run finished", "Marked 2 rows")]));

      expect(groups.runs[0]).toMatchObject({ kind: "run", stopped: false, started: null });
      expect(lastRun(groups)?.id).toBe(crossed);
    });

    it("is a stopped run when it never finished, by a Run ID from a year before its first row's", () => {
      const groups = groupLog(rowsOf([cellRow(crossed, 2)]));

      expect(groups.runs[0]).toMatchObject({ kind: "run", stopped: true, started: null, finished: null });
      expect(changesSince(groups, null)).toEqual([]);
    });

    it("isn't a single action over the New Year, once the earlier year's log is read and holds no start for it", () => {
      const other = "20251230-100000-bbbbbb";
      const groups = groupLog([
        ...rowsOf([runRow(other, "run started"), runRow(other, "run finished")], 2025),
        ...rowsOf([cellRow(crossed, 1, { via: "app" })]),
      ]);

      expect(groups.runs.map((r) => [r.id, r.kind])).toEqual([
        [other, "run"],
        [crossed, "single action"],
      ]);
    });
  });

  it("orders runs by their first row's place: two runs in one second, and a Run ID that sorts the other way", () => {
    // Two runs in one second: the second's random part sorts first.
    const sameSecondA = "20261025-020000-ffffff";
    const sameSecondB = "20261025-020000-000001";
    // The autumn clock change: 02:59 summer time, then 02:10 winter time, an hour later.
    const beforeTurn = "20261025-025930-aaaaaa";
    const afterTurn = "20261025-021000-bbbbbb";
    const groups = groupLog(
      rowsOf([
        runRow(sameSecondA, "run started"),
        cellRow(sameSecondA, 1),
        runRow(sameSecondA, "run finished"),
        runRow(sameSecondB, "run started"),
        cellRow(sameSecondB, 1),
        runRow(sameSecondB, "run finished"),
        runRow(beforeTurn, "run started"),
        runRow(beforeTurn, "run finished"),
        runRow(afterTurn, "run started"),
        runRow(afterTurn, "run finished"),
      ]),
    );

    expect(groups.runs.map((r) => [r.id, r.first])).toEqual([
      [sameSecondA, { year: 2026, index: 0 }],
      [sameSecondB, { year: 2026, index: 3 }],
      [beforeTurn, { year: 2026, index: 6 }],
      [afterTurn, { year: 2026, index: 8 }],
    ]);
  });

  it("finds a Change's rows over the whole log: a filing apart in the log, another filing's chip between (R3, R6)", async () => {
    const { fakes, tool, inbox, month, october, run } = await setUp();
    const logged = run();
    await logged.start();
    logged.assign("scan-1", "Filed: exact amount, one open row", {
      cells: [{ tab: OCTOBER, row: 1 }],
      files: ["scan-1"],
    });
    logged.assign("scan-2", "Filed: exact amount and date", { cells: [{ tab: OCTOBER, row: 2 }], files: ["scan-2"] });
    const sheet = await logged.openSheets(FINANCE);
    const drive = await logged.openDrive();

    await sheet.writeCells(october.sheetId, [chip(1, "scan-1"), chip(2, "scan-2")]);
    await drive.moveFile("scan-1", { from: inbox, to: month, name: "Example Shop.pdf" });
    await drive.moveFile("scan-2", { from: inbox, to: month, name: "Example Market.pdf" });
    await logged.finish("Filed 2");

    const groups = groupLog(await readBack(fakes, tool));
    const [filing] = groups.runs;
    expect(filing!.changes.map((c) => [c.id, c.why, c.rows.map((r) => [r.kind, r.place.index])])).toEqual([
      [
        `${RUN}-1`,
        "Filed: exact amount, one open row",
        [
          ["cell", 2],
          ["file moved", 4],
        ],
      ],
      [
        `${RUN}-2`,
        "Filed: exact amount and date",
        [
          ["cell", 3],
          ["file moved", 5],
        ],
      ],
    ]);
    expect(groups.changes.get(`${RUN}-1`)?.first).toEqual({ year: 2026, index: 2 });
  });

  it("orders a run's Changes by their number, whatever order their rows came in", () => {
    const groups = groupLog(
      rowsOf([
        runRow(RUN, "run started"),
        cellRow(RUN, 2),
        cellRow(RUN, 10),
        cellRow(RUN, 1),
        runRow(RUN, "run finished"),
      ]),
    );

    expect(groups.runs[0]!.changes.map((c) => c.n)).toEqual([1, 2, 10]);
  });
});

describe("groupLog: a Change's Why", () => {
  it("skips a label made, which is its Change's first row (R5)", async () => {
    const { fakes, tool, run } = await setUp();
    fakes.gmail.inbox.add("message-1");
    const logged = run({ via: "CLI receipts-inbox label-email" });
    const gmail = await logged.openGmail();

    await logged.change("Labelled: its receipt is filed", async () => {
      const label = await gmail.ensureLabel("Receipts/Filed");
      await gmail.modifyLabels("message-1", { add: [label], remove: ["INBOX"] });
    });

    const change = groupLog(await readBack(fakes, tool)).changes.get(`${RUN}-1`)!;
    expect(change.rows.map((r) => r.why)).toEqual([LABEL_MADE_WHY, "Labelled: its receipt is filed"]);
    expect(change.why).toBe("Labelled: its receipt is filed");
  });

  it("skips a follow-up row, and falls back to the first row's when every row is one of the two", () => {
    const groups = groupLog(
      rowsOf([
        cellRow(RUN, 1, { why: LANDED_DIFFERENTLY }),
        cellRow(RUN, 1, { why: "Marked: the Category needs no receipt" }),
        cellRow(RUN, 2, { kind: "label", where: "Gmail", why: LABEL_MADE_WHY, to: "Receipts/Filed" }),
      ]),
    );

    expect(groups.changes.get(`${RUN}-1`)!.why).toBe("Marked: the Category needs no receipt");
    expect(groups.changes.get(`${RUN}-2`)!.why).toBe(LABEL_MADE_WHY);
  });
});

describe("groupLog: a Change's targets", () => {
  it("gives each target's first row, what to put back, and its newest, what the Change left: a follow-up row", async () => {
    const { fakes, tool, october, run } = await setUp();
    fakes.sheet(FINANCE.id).onRead = (title, count, grid) => {
      // The re-read after the write: Sheets shows a link where the chip was asked for.
      if (title === OCTOBER && count === 2) grid[1]![5] = { ...cell("Receipt"), links: ["https://example.org/r/1"] };
    };
    const sheet = await run().openSheets(FINANCE);

    await sheet.writeCells(october.sheetId, [chip(1, "scan-1")]);

    const [change] = groupLog(await readBack(fakes, tool)).changes.values();
    expect(change!.targets).toHaveLength(1);
    const [receipt] = change!.targets;
    expect(receipt).toMatchObject({ kind: "cell", where: "Finance sheet", tab: OCTOBER, row: 2, column: "Receipt" });
    expect([receipt!.first.oldExact, receipt!.first.newExact]).toEqual(["empty", "chip:scan-1"]);
    expect([receipt!.newest.why, receipt!.newest.newExact]).toEqual([
      LANDED_DIFFERENTLY,
      "link:https://example.org/r/1 Receipt",
    ]);
  });

  it("a filing's chip written twice (Q-A) and its move: the cell's first row is the empty one, the file is by its ID", async () => {
    const { fakes, tool, inbox, month, october, run } = await setUp();
    const logged = run();
    logged.assign("scan-1", "Filed: exact amount, one open row", {
      cells: [{ tab: OCTOBER, row: 1 }],
      files: ["scan-1"],
    });
    const sheet = await logged.openSheets(FINANCE);

    await sheet.writeCells(october.sheetId, [chip(1, "scan-1")]);
    // The name holds " (2)": the ID is the last bracket's.
    await (await logged.openDrive()).moveFile("scan-1", { from: inbox, to: month, name: "Example Shop (2).pdf" });
    await sheet.writeCells(october.sheetId, [chip(1, "scan-1")]);

    const [change] = groupLog(await readBack(fakes, tool)).changes.values();
    expect(change!.targets.map((t) => [t.kind, t.key, t.first.place.index, t.newest.place.index])).toEqual([
      ["cell", `Finance sheet\u0000${OCTOBER}\u00002\u0000Receipt`, 1, 3],
      ["file", "scan-1", 2, 2],
    ]);
    expect(change!.targets[0]!.first.oldExact).toBe("empty");
    expect(change!.targets[0]!.newest.oldExact).toBe("chip:scan-1");
  });

  it("names a label row's target by its message, and gives a label made none", () => {
    const groups = groupLog(
      rowsOf([
        cellRow(RUN, 1, { kind: "label", where: "Gmail", why: LABEL_MADE_WHY, to: "Receipts/Filed" }),
        cellRow(RUN, 1, { kind: "label", where: "Gmail", what: "message-1", from: "INBOX", to: "Receipts/Filed" }),
        cellRow(RUN, 1, { kind: "tab added", tab: "Reimbursements", row: undefined, column: undefined }),
      ]),
    );

    expect(groups.changes.get(`${RUN}-1`)!.targets.map((t) => [t.kind, t.key])).toEqual([["message", "message-1"]]);
  });
});

describe("itemId and folderId", () => {
  it("reads Google's ID from the last bracket, whatever the name holds", () => {
    expect(itemId("Example Shop (2).pdf (file-9)")).toBe("file-9");
    expect(itemId("message-1")).toBe("message-1");
    expect(itemId("")).toBeNull();
    expect(folderId("2026 Demo Finances / (10) October 2026 Receipts [folder-3]")).toBe("folder-3");
    expect(folderId("Receipts/Filed")).toBeNull();
  });
});

// Runs for the undo cases, in log order. Run IDs are made up to sort against log order.
const MARK = "20261114-090000-aaaaaa";
const MARK_AGAIN = "20261114-100000-bbbbbb";
const EMPTY = "20261114-110000-cccccc";
const UNDO = "20261114-120000-dddddd";
const UNDO_IMPORT = "20261114-130000-eeeeee";

/** A run that holds the lock: its run rows around `rows`, or no run finished when it stopped. */
const lockedRun = (run: string, rows: LogEntry[], opts: { via?: string; why?: string; stopped?: boolean } = {}) => [
  { ...runRow(run, "run started", opts.why), via: opts.via ?? "CLI receipts-inbox mark-no-receipt" },
  ...rows.map((r) => ({ ...r, via: opts.via ?? "CLI receipts-inbox mark-no-receipt" })),
  ...(opts.stopped
    ? []
    : [{ ...runRow(run, "run finished", "Marked rows"), via: opts.via ?? "CLI receipts-inbox mark-no-receipt" }]),
];

describe("groupLog: undone and kept", () => {
  it("a kept undo row doesn't make its Change undone; a cell row with Undoes does", () => {
    const groups = groupLog(
      rowsOf([
        ...lockedRun(MARK, [cellRow(MARK, 1), cellRow(MARK, 2)]),
        ...lockedRun(UNDO, [
          cellRow(UNDO, 1, { row: 2, undoes: `${MARK}-1`, oldExact: { kind: "text", text: "N/A" } }),
          entry({
            run: UNDO,
            change: `${UNDO}-2`,
            kind: "undo",
            where: "Tool spreadsheet",
            why: "Changed by hand in the sheet since the run",
            undoes: `${MARK}-2`,
          }),
        ]),
      ]),
    );

    const undone = groups.changes.get(`${MARK}-1`)!;
    const kept = groups.changes.get(`${MARK}-2`)!;
    expect([undone.undoneBy.map((r) => r.change), undone.keptBy]).toEqual([[`${UNDO}-1`], []]);
    expect([kept.undoneBy, kept.keptBy.map((r) => r.change)]).toEqual([[], [`${UNDO}-2`]]);
    expect(groups.runs.map((r) => [r.id, r.isUndo])).toEqual([
      [MARK, false],
      [UNDO, true],
    ]);
  });

  it("a run with one change row that undoes nothing isn't an undo run (Q2)", () => {
    const groups = groupLog(
      rowsOf(lockedRun(UNDO, [cellRow(UNDO, 1, { undoes: `${MARK}-1` }), cellRow(UNDO, 2, { row: 9 })])),
    );

    expect(groups.runs[0]!.isUndo).toBe(false);
  });
});

describe("lastRun", () => {
  /** A mark run, a second by the app, an empty run, an undo of the second, and an undo of an import. */
  const busyDay = () =>
    rowsOf([
      ...lockedRun(MARK, [cellRow(MARK, 1)]),
      ...lockedRun(MARK_AGAIN, [cellRow(MARK_AGAIN, 1)], { via: "app" }),
      ...lockedRun(EMPTY, []),
      ...lockedRun(UNDO, [cellRow(UNDO, 1, { undoes: `${MARK_AGAIN}-1` })]),
      ...lockedRun(UNDO_IMPORT, [cellRow(UNDO_IMPORT, 1, { kind: "row added" })], {
        why: "Undo the import of the October export",
      }),
      cellRow("20261114-140000-ffffff", 1, { via: "app" }),
    ]);
  const isUndoImport = (run: LogRun) => run.started?.why.startsWith("Undo the import") ?? false;

  it("is the newest run that changed something: empty runs, undo runs and single actions are passed over (Q1)", () => {
    expect(lastRun(groupLog(busyDay()), { skip: isUndoImport })?.id).toBe(MARK_AGAIN);
  });

  it("passes over an undo-import run only as #56's check says", () => {
    expect(lastRun(groupLog(busyDay()))?.id).toBe(UNDO_IMPORT);
  });

  it("counts a CLI run, and a stopped one", () => {
    const groups = groupLog(
      rowsOf([
        ...lockedRun(MARK, [cellRow(MARK, 1)], { via: "app" }),
        ...lockedRun(MARK_AGAIN, [cellRow(MARK_AGAIN, 1)], { stopped: true }),
      ]),
    );

    expect(lastRun(groups)).toMatchObject({ id: MARK_AGAIN, stopped: true, finished: null });
    expect(lastRun(groups)!.started!.via).toBe("CLI receipts-inbox mark-no-receipt");
  });

  it("is null when no run changed anything", () => {
    expect(lastRun(groupLog(rowsOf([...lockedRun(EMPTY, []), cellRow("20261114-140000-ffffff", 1)])))).toBeNull();
  });
});

describe("changesSince", () => {
  const ONE = "20261114-080000-111111";
  const TWO = "20261114-150000-222222";
  const THREE = "20261114-160000-333333";
  const groups = () =>
    groupLog(
      rowsOf([
        cellRow(ONE, 1, { via: "app" }),
        ...lockedRun(MARK, [cellRow(MARK, 1)]),
        cellRow(TWO, 1, { via: "app" }),
        cellRow(THREE, 1, { via: "app" }),
        // A run after the last run: its changes aren't single actions.
        ...lockedRun(EMPTY, [cellRow(EMPTY, 1, { undoes: `${MARK}-1` })]),
        cellRow(THREE, 2, { via: "app" }),
      ]),
    );

  it("gives the single actions' Changes after the run, newest first", () => {
    expect(changesSince(groups(), MARK).map((c) => c.id)).toEqual([`${THREE}-2`, `${THREE}-1`, `${TWO}-1`]);
  });

  it("gives every single action's Changes when there's no last run", () => {
    expect(changesSince(groups(), null).map((c) => c.id)).toEqual([`${THREE}-2`, `${THREE}-1`, `${TWO}-1`, `${ONE}-1`]);
  });

  it("refuses a run the log doesn't hold", () => {
    expect(() => changesSince(groups(), "20261114-235959-000000")).toThrow("20261114-235959-000000");
  });
});

describe("undoneFilings", () => {
  const UNDO_ONE = "20261114-170000-444444";
  const PUT_BACK = "20261114-180000-555555";

  /**
   * A run files scan-1 on row 2 and a group (scan-2 and scan-3) on row 3, through the write path. The log then goes on
   * with `after(ids)`, rows built by hand, since the write path can't carry Undoes until 55a.
   */
  async function filed(after: (ids: { inbox: string; month: string }) => LogEntry[]) {
    const { fakes, tool, inbox, month, october, run } = await setUp();
    const logged = run();
    await logged.start();
    logged.assign("scan-1", "Filed: exact amount, one open row", {
      cells: [{ tab: OCTOBER, row: 1 }],
      files: ["scan-1"],
    });
    logged.assign("scan-2", "Filed: two scans of one receipt", {
      cells: [{ tab: OCTOBER, row: 2 }],
      files: ["scan-2", "scan-3"],
    });
    const sheet = await logged.openSheets(FINANCE);
    const drive = await logged.openDrive();
    await sheet.writeCells(october.sheetId, [chip(1, "scan-1"), chip(2, "scan-2")]);
    await drive.moveFile("scan-1", { from: inbox, to: month, name: "Example Shop.pdf" });
    await drive.moveFile("scan-2", { from: inbox, to: month, name: "Example Market (part 1).pdf" });
    await drive.moveFile("scan-3", { from: inbox, to: month, name: "Example Market (part 2).pdf" });
    await logged.finish("Filed 2");

    const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, tool.id);
    const written = await (await store.find(2026))!.read();
    return groupLog(parseLog([...written, ...after({ inbox, month }).map(buildLogRow)], 2026));
  }

  /** The undo of one filing, as 55a will log it: the chip cleared, each scan moved back, every row naming it. */
  const undoOf = (
    change: string,
    row: number,
    scans: string[],
    ids: { inbox: string; month: string },
    undo = UNDO_ONE,
  ) => [
    cellRow(undo, 1, {
      via: "app",
      row,
      undoes: change,
      oldExact: { kind: "chip", fileId: scans[0]! },
      newExact: { kind: "empty" },
    }),
    ...scans.map((scan) =>
      cellRow(undo, 1, {
        via: "app",
        kind: "file moved",
        where: "Drive",
        tab: undefined,
        row: undefined,
        column: undefined,
        what: { name: `${scan}.pdf`, id: scan },
        from: { path: "2026 Demo Finances / (10) October 2026 Receipts", id: ids.month },
        to: { path: "2026 Demo Finances / Demo scans", id: ids.inbox },
        undoes: change,
      }),
    ),
  ];

  it("lists each scan of an undone filing, with the row it was taken off", async () => {
    const groups = await filed((ids) => undoOf(`${RUN}-2`, 3, ["scan-2", "scan-3"], ids));

    expect(undoneFilings(groups)).toEqual([
      {
        fileId: "scan-2",
        change: `${RUN}-2`,
        undoneBy: `${UNDO_ONE}-1`,
        tab: OCTOBER,
        row: 3,
        rowIs: "02.10.2026 · Example Market · €7.20",
      },
      {
        fileId: "scan-3",
        change: `${RUN}-2`,
        undoneBy: `${UNDO_ONE}-1`,
        tab: OCTOBER,
        row: 3,
        rowIs: "02.10.2026 · Example Market · €7.20",
      },
    ]);
  });

  it("lists nothing for a filing that stands, or one an undo kept", async () => {
    const groups = await filed(() => [
      entry({
        run: UNDO_ONE,
        change: `${UNDO_ONE}-1`,
        kind: "undo",
        where: "Tool spreadsheet",
        why: "Changed by hand in the sheet since the run",
        undoes: `${RUN}-1`,
      }),
    ]);

    expect(undoneFilings(groups)).toEqual([]);
  });

  it("drops a scan once Put It Back moves it to the filing's folder again (Q6)", async () => {
    const groups = await filed((ids) => [
      ...undoOf(`${RUN}-1`, 2, ["scan-1"], ids),
      ...undoOf(`${RUN}-2`, 3, ["scan-2", "scan-3"], ids, "20261114-170500-666666"),
      cellRow(PUT_BACK, 1, {
        via: "app",
        why: "The admin put the receipt back on its row",
        kind: "file moved",
        where: "Drive",
        tab: undefined,
        row: undefined,
        column: undefined,
        what: { name: "Example Shop.pdf", id: "scan-1" },
        from: { path: "2026 Demo Finances / Demo scans", id: ids.inbox },
        to: { path: "2026 Demo Finances / (10) October 2026 Receipts", id: ids.month },
      }),
    ]);

    expect(undoneFilings(groups).map((f) => f.fileId)).toEqual(["scan-2", "scan-3"]);
    // Seen off every row now, so it was taken off again outside the log: another row's receipts go to that folder too.
    expect(undoneFilings(groups, new Set(["scan-1"])).map((f) => f.fileId)).toEqual(["scan-1", "scan-2", "scan-3"]);
  });

  it("isn't a filing without a cell: an undone move to Duplicates isn't listed", () => {
    const groups = groupLog(
      rowsOf([
        cellRow(RUN, 1, {
          kind: "file moved",
          where: "Drive",
          tab: undefined,
          row: undefined,
          column: undefined,
          what: { name: "Scan 0001.pdf", id: "scan-1" },
          from: { path: "Demo scans", id: "folder-inbox" },
          to: { path: "Duplicates", id: "folder-duplicates" },
        }),
        cellRow(UNDO_ONE, 1, {
          kind: "file moved",
          where: "Drive",
          tab: undefined,
          row: undefined,
          column: undefined,
          what: { name: "Scan 0001.pdf", id: "scan-1" },
          from: { path: "Duplicates", id: "folder-duplicates" },
          to: { path: "Demo scans", id: "folder-inbox" },
          undoes: `${RUN}-1`,
        }),
      ]),
    );

    expect(undoneFilings(groups)).toEqual([]);
  });
});

describe("a year's log made row, built from the year's first entry", () => {
  const JANUARY = "20270102-100000-777777";
  const DECEMBER = "(12) December 2026";

  /** A single action on 02.01.2027 by the admin in the app: no run rows, so it's the first thing logged in 2027. */
  const inJanuary = (over: Partial<LogEntry>): LogEntry =>
    cellRow(JANUARY, 1, {
      time: new Date("2027-01-02T09:00:00.000Z"),
      via: "app",
      why: "Undone by the admin",
      ...over,
    });

  /** A `log made` row that kept its first entry's Undoes. The write path resets it; the reader still ignores one. */
  const logMadeFrom = (first: LogEntry): LogEntry => ({
    ...first,
    kind: "log made",
    where: "Drive",
    why: "The first change of 2027 starts its log",
    what: { name: "Log 2027", id: "log-2027" },
    change: "",
    tab: undefined,
    row: undefined,
    column: undefined,
    oldValue: undefined,
    newValue: undefined,
    rowIs: undefined,
    oldExact: undefined,
    newExact: undefined,
  });

  it("on the write path, keeps the columns logFor doesn't reset: a move's From and To", async () => {
    const { fakes, tool, inbox, month, run } = await setUp();
    const single = run({ holdsLock: false, via: "app" });

    await (await single.openDrive()).moveFile("scan-1", { from: inbox, to: month, name: "Example Shop.pdf" });

    const [made, move] = await readBack(fakes, tool);
    expect([made!.kind, made!.change, move!.kind]).toEqual(["log made", "", "file moved"]);
    expect(made!.from).not.toBe("");
    expect([made!.from, made!.to]).toEqual([move!.from, move!.to]);
  });

  it("doesn't make a kept Change undone when the year's first change is the undo that kept it", () => {
    const kept = inJanuary({
      kind: "undo",
      where: "Tool spreadsheet",
      why: "Changed by hand in the sheet since the run",
      tab: undefined,
      row: undefined,
      column: undefined,
      oldExact: undefined,
      newExact: undefined,
      undoes: `${MARK}-2`,
    });

    const groups = groupLog([
      ...rowsOf(lockedRun(MARK, [cellRow(MARK, 1, { tab: DECEMBER }), cellRow(MARK, 2, { tab: DECEMBER })])),
      ...rowsOf([logMadeFrom(kept), kept], 2027),
    ]);

    const change = groups.changes.get(`${MARK}-2`)!;
    expect(change.keptBy.map((r) => r.kind)).toEqual(["undo"]);
    expect(change.undoneBy).toEqual([]);
  });

  it("names the Change that undid a filing when the year's first change is that undo", () => {
    const FILE = "20261230-100000-888888";
    const filing = (over: Partial<LogEntry>) =>
      cellRow(FILE, 1, { via: "CLI receipts-inbox file", why: "Filed: exact amount, one open row", ...over });
    const moved = {
      kind: "file moved",
      where: "Drive",
      tab: undefined,
      row: undefined,
      column: undefined,
      oldExact: undefined,
      newExact: undefined,
    } as const;
    const december = lockedRun(FILE, [
      filing({
        tab: DECEMBER,
        newValue: "Example Shop.pdf",
        rowIs: "28.12.2026 · Example Shop · €12.50",
        newExact: { kind: "chip", fileId: "scan-1" },
      }),
      filing({
        ...moved,
        what: { name: "Example Shop.pdf", id: "scan-1" },
        from: { path: "2026 Demo Finances / Demo scans", id: "folder-inbox" },
        to: { path: "2026 Demo Finances / (12) December 2026 Receipts", id: "folder-december" },
      }),
    ]);
    const cleared = inJanuary({
      tab: DECEMBER,
      oldValue: "Example Shop.pdf",
      newValue: "",
      oldExact: { kind: "chip", fileId: "scan-1" },
      newExact: { kind: "empty" },
      undoes: `${FILE}-1`,
    });
    const movedBack = inJanuary({
      ...moved,
      what: { name: "Scan 0001.pdf", id: "scan-1" },
      from: { path: "2026 Demo Finances / (12) December 2026 Receipts", id: "folder-december" },
      to: { path: "2026 Demo Finances / Demo scans", id: "folder-inbox" },
      undoes: `${FILE}-1`,
    });

    const groups = groupLog([...rowsOf(december), ...rowsOf([logMadeFrom(cleared), cleared, movedBack], 2027)]);

    expect(undoneFilings(groups)).toEqual([
      {
        fileId: "scan-1",
        change: `${FILE}-1`,
        undoneBy: `${JANUARY}-1`,
        tab: DECEMBER,
        row: 2,
        rowIs: "28.12.2026 · Example Shop · €12.50",
      },
    ]);
  });
});

describe("last year's log", () => {
  it("joins a run that started on 31.12 to its rows in the new year's log, and orders it first", async () => {
    // 31.12.2025 23:59:59 in Central European winter time.
    const { fakes, tool, october, run } = await setUp("2025-12-31T22:59:59.000Z");
    const logged = run({ run: "20251231-235959-0a0a0a" });
    await logged.start();
    await fakes.clock.advance(2000);
    const sheet = await logged.openSheets(FINANCE);
    await sheet.writeCells(october.sheetId, [chip(1, "scan-1")]);
    await logged.finish("Filed 1");
    const later = run({ run: "20260101-000500-0b0b0b" });
    await later.start();
    await later.finish("Filed 0");

    // This year's log read first, as a caller may: the reader puts the rows in log order.
    const groups = groupLog(await readBack(fakes, tool, [2026, 2025]));

    expect(groups.runs.map((r) => [r.id, r.first, r.stopped])).toEqual([
      ["20251231-235959-0a0a0a", { year: 2025, index: 0 }, false],
      ["20260101-000500-0b0b0b", { year: 2026, index: 3 }, false],
    ]);
    expect(groups.runs[0]!.changes.map((c) => [c.id, c.first])).toEqual([
      ["20251231-235959-0a0a0a-1", { year: 2026, index: 1 }],
    ]);
    expect(lastRun(groups)?.id).toBe("20251231-235959-0a0a0a");
  });
});
