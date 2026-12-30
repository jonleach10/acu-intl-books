// The log reader and `file properties` rows (#59 P0 review, Bugs 1). A filing is a Change with a `file moved` row and a finance-sheet cell
// (`undoneFilings`, src/shared/log/read.ts). Once an undo takes it back, its scan must be listed, so no run files it
// on that row again by itself (#55 Q6). From #59 P0 a move may carry public properties, logged as `file properties`
// rows after the move's own row in the same Change, and `setProperties` joins the file's key's Change.
// The filing goes through the real write path on the fakes; the undo's rows are built by hand with `buildLogRow`,
// as tests/log-read.test.ts does, since the write path can't carry Undoes yet. Synthetic data only.

import { describe, expect, it } from "vitest";
import type { SpreadsheetTarget } from "../src/shared/config";
import { buildLogRow, type LogEntry } from "../src/shared/log/format";
import { groupLog, parseLog, targetOf, undoneFilings } from "../src/shared/log/read";
import { LogStore } from "../src/shared/log/store";
import type { CellWrite } from "../src/shared/sheet-cells";
import { withLog } from "../src/shared/write-path/run";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import { DEMO_PERSON, DEMO_PROGRAM, DEMO_RUN, demoContext, toolSpreadsheetIn } from "./helpers/log-rows";

const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
const OCTOBER = "(10) October 2026";
const UNDO = "20261114-170000-444444";
const WHY = "Filed: exact amount, one open row";

const line = (date: string, vendor: string, amount: string) => [
  cell(date),
  cell(vendor),
  cell(amount),
  cell("Groceries"),
  cell(""),
  cell(""),
];
const chip: CellWrite = {
  row: 1,
  col: 5,
  value: { kind: "fileChip", uri: "https://drive.google.com/file/d/scan-1/view" },
};

/** One undo row of the admin's single action, naming the filing's Change. */
function undoRow(over: Partial<LogEntry>): LogEntry {
  return {
    time: new Date("2026-11-14T16:00:00.000Z"),
    offsetMinutes: 60,
    run: UNDO,
    person: DEMO_PERSON,
    why: "Undone by the admin",
    change: `${UNDO}-1`,
    kind: "cell",
    where: "Finance sheet",
    via: "app",
    version: "0.1.0",
    undoes: `${DEMO_RUN}-1`,
    ...over,
  };
}

/**
 * A run files scan-1 on the Example Shop row: the chip, then the move to the month folder, one Change. `how` says
 * what the filing does with public properties. Then the admin undoes the filing: chip cleared, scan moved back.
 */
async function filedThenUndone(how: "no properties" | "move with properties" | "setProperties after the move") {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
  const { tool } = await toolSpreadsheetIn(fakes);
  const inbox = fakes.drive.addPath(["2026 Demo Finances", "Demo scans"]);
  const month = fakes.drive.addPath(["2026 Demo Finances", "(10) October 2026 Receipts"]);
  const october = await fakes.sheet(FINANCE.id).addMonth(OCTOBER, [line("01.10.2026", "Example Shop", "€12.50")]);
  fakes.drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");

  const logged = withLog(fakes, demoContext(tool));
  await logged.start();
  logged.assign("scan-1", WHY, { cells: [{ tab: OCTOBER, row: 1 }], files: ["scan-1"] });
  const sheet = await logged.openSheets(FINANCE);
  const drive = await logged.openDrive();
  await sheet.writeCells(october.sheetId, [chip]);
  await drive.moveFile("scan-1", {
    from: inbox,
    to: month,
    name: "Example Shop.pdf",
    ...(how === "move with properties" ? { properties: { "scan.target": "test", "scan.v": "1" } } : {}),
  });
  if (how === "setProperties after the move") await drive.setProperties("scan-1", { "scan.v": "1" });
  await logged.finish("Filed 1");

  const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, tool.id);
  const written = await (await store.find(2026))!.read();
  const undo = [
    undoRow({
      tab: OCTOBER,
      row: 2,
      column: "Receipt",
      oldExact: { kind: "chip", fileId: "scan-1" },
      newExact: { kind: "empty" },
    }),
    undoRow({
      kind: "file moved",
      where: "Drive",
      what: { name: "Scan 0001.pdf", id: "scan-1" },
      from: { path: "2026 Demo Finances / (10) October 2026 Receipts", id: month },
      to: { path: "2026 Demo Finances / Demo scans", id: inbox },
    }),
  ];
  const groups = groupLog(parseLog([...written, ...undo.map(buildLogRow)], 2026));
  return { groups, kinds: groups.changes.get(`${DEMO_RUN}-1`)!.rows.map((r) => r.kind) };
}

describe("an undone filing is listed whatever its move did with public properties", () => {
  it("control: a filing whose move carries no properties is listed once undone", async () => {
    const { groups, kinds } = await filedThenUndone("no properties");

    expect(kinds).toEqual(["cell", "file moved"]);
    expect(undoneFilings(groups).map((f) => f.fileId)).toEqual(["scan-1"]);
  });

  it("a filing whose move carries public properties is listed once undone", async () => {
    const { groups, kinds } = await filedThenUndone("move with properties");

    // The filing is one Change: its cell, its move, and the move's property rows.
    expect(kinds).toEqual(["cell", "file moved", "file properties", "file properties"]);
    expect(undoneFilings(groups).map((f) => f.fileId)).toEqual(["scan-1"]);
  });

  it("a filing whose file gets setProperties after its move is listed once undone", async () => {
    const { groups, kinds } = await filedThenUndone("setProperties after the move");

    expect(kinds).toEqual(["cell", "file moved", "file properties"]);
    expect(undoneFilings(groups).map((f) => f.fileId)).toEqual(["scan-1"]);
  });
});

describe("a file properties row is a target of its own: the file and the key", () => {
  it("a move's property rows leave the file's target to the move, and each key keeps its own old value", async () => {
    const { groups } = await filedThenUndone("move with properties");
    const targets = groups.changes.get(`${DEMO_RUN}-1`)!.targets;

    expect(targets.map((t) => [t.kind, t.kind === "property" ? `${t.id} ${t.column}` : t.key])).toEqual([
      ["cell", expect.any(String)],
      ["file", "scan-1"],
      ["property", "scan-1 scan.target"],
      ["property", "scan-1 scan.v"],
    ]);
    expect(targets[1]!.newest.kind).toBe("file moved");
    expect(targets.slice(2).map((t) => [t.first.oldExact, t.newest.newExact])).toEqual([
      ["empty", "text:test"],
      ["empty", "text:1"],
    ]);
  });

  it("targetOf names a property row by its file's ID and its key, and a blank What has no target", () => {
    const row = parseLog(
      [
        buildLogRow({
          time: new Date("2026-11-14T14:20:05.000Z"),
          offsetMinutes: 60,
          run: DEMO_RUN,
          person: DEMO_PERSON,
          why: "Batch split into 2 pages",
          change: `${DEMO_RUN}-1`,
          kind: "file properties",
          where: "Drive",
          via: "app",
          version: "0.1.0",
          what: { name: "Batch (2).pdf", id: "batch-1" },
          column: "scan.splitInto",
          newValue: "2",
          oldExact: { kind: "empty" },
          newExact: { kind: "text", text: "2" },
        }),
      ],
      2026,
    )[0]!;

    expect(targetOf(row)).toEqual({
      kind: "property",
      key: "batch-1\u0000scan.splitInto",
      id: "batch-1",
      column: "scan.splitInto",
    });
    expect(targetOf({ ...row, what: "" })).toBeNull();
  });
});
