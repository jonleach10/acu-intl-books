// A logged run on a 2027 finance sheet's Cash tab, and its undo planned and carried out, for the tests of how the log
// names that tab's columns. On the fakes. Synthetic data only.

import { fakePorts } from "../../src/sandbox/fakes/ports";
import { FakeSheets } from "../../src/sandbox/fakes/sheets";
import type { SpreadsheetTarget } from "../../src/shared/config";
import { joinSheets } from "../../src/shared/finance-sheets/join";
import { groupLog, type LogChange, type LogGroups, type LogRow, parseLog } from "../../src/shared/log/read";
import { LogStore } from "../../src/shared/log/store";
import type { SheetsPorts } from "../../src/shared/ports";
import { type CellInfo, type CellValue, isCellEmpty } from "../../src/shared/sheet-cells";
import { UndoWriter } from "../../src/shared/undo/carry-out";
import { planUndo, type UndoPlan } from "../../src/shared/undo/plan";
import { adminOverwrite } from "../../src/shared/write-path/admin-overwrite";
import { type LoggedPorts, withLog } from "../../src/shared/write-path/run";
import { fillYear } from "./finance-sheets";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./log-rows";

const FINANCE: SpreadsheetTarget = { id: "finance", isProduction: false, label: "finance" };

/** Over the view the tab is `Cash 2027`; on the sheet alone it is `Cash`. */
export type Over = "the view" | "the sheet alone";

export interface CashRun {
  /** The Cash tab's name, as the log has it. */
  name: string;
  finance: FakeSheets;
  /** The Cash tab's live grid, for a person's own changes. */
  grid: CellInfo[][];
  ports: LoggedPorts;
  sheets: SheetsPorts;
  sheetId: number;
  /** Writes one cell as a change of its own, over whatever it shows. */
  write(row: number, col: number, value: CellValue): Promise<void>;
  /** Writes cells of one row as one change of a run of its own, or of the admin's own click. Gives the change's ID. */
  writeAs(who: "run" | "click", row: number, cells: readonly { col: number; value: CellValue }[]): Promise<string>;
  /** The log's rows and changes. The run's start is one of them. */
  log(): Promise<LogGroups>;
  /** The rows of its changes: none when nothing it tried was logged. */
  changeRows(): Promise<LogRow[]>;
  /** The log's cell rows. */
  cellRows(): Promise<LogRow[]>;
  /** The change it logged last. */
  last(): Promise<LogChange>;
  plan(changes?: readonly LogChange[]): Promise<UndoPlan>;
  /** Carries a plan out as the app does, as an undo of its own that marks each change it takes back. */
  undo(plan: UndoPlan): Promise<void>;
  /**
   * An undo that breaks off in its first change, as when Google stops answering: its rows are in the log, and its cells
   * are written or not, but the log never says that the change is back.
   */
  breakOff(plan: UndoPlan, stops: "before its write" | "after its write"): Promise<void>;
}

export async function cashRun(cash: CellInfo[][], over: Over = "the sheet alone"): Promise<CashRun> {
  const finance = await fillYear(new FakeSheets(), 2027, { month: 1, cash });
  const inner = over === "the view" ? joinSheets([{ year: 2027, sheets: finance }]) : finance;
  const name = over === "the view" ? "Cash 2027" : "Cash";
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2027-01-10T09:00:00Z"), person: DEMO_PERSON });
  const { tool } = await toolSpreadsheetIn(fakes);
  const both = {
    ...fakes,
    openSheets: async (t: SpreadsheetTarget) => (t.id === FINANCE.id ? inner : fakes.openSheets(t)),
  };
  const ports = withLog(both, demoContext(tool));
  // Without its start, the log would read as one single action, whose changes are undone together.
  await ports.start();
  const sheets = await ports.openSheets(FINANCE);
  const sheetId = (await sheets.listTabs()).find((t) => t.title === name)!.sheetId;
  let keys = 0;
  let undos = 0;
  let others = 0;
  const seenAt = async (row: number, col: number) =>
    adminOverwrite([{ tab: name, row, col, seen: (await sheets.readCells(name))[row]?.[col]?.text ?? "" }]);

  /** An undo of its own, on ports of its own, as each of the admin's clicks is. */
  const writerOf = (plan: UndoPlan): UndoWriter => {
    const undo = withLog(
      both,
      demoContext(tool, { run: `20270110-10000${undos++}-c3d4e5`, holdsLock: false, via: "app" }),
    );
    const open = {
      "Finance sheet": () => undo.openSheets(FINANCE),
      "Tool spreadsheet": () => undo.openSheets(tool),
    };
    const { duplicatesFolder } = DEMO_PROGRAM;
    return new UndoWriter({ ports: undo, sheets: open }, plan, {
      duplicatesFolder,
      labelNames: [],
      overwrite: adminOverwrite,
    });
  };

  const run: CashRun = {
    name,
    finance,
    grid: finance.tab("Cash").grid,
    ports,
    sheets,
    sheetId,
    async write(row, col, value) {
      await ports.under(
        `write ${keys++}`,
        "A cash write",
        () => sheets.writeCells(sheetId, [{ row, col, value }]),
        await seenAt(row, col),
      );
    },
    async writeAs(who, row, cells) {
      const id = `20270110-0900${String(others++).padStart(2, "0")}-b2c3d4`;
      const via = who === "click" ? "app" : "CLI receipts-inbox file";
      const own = withLog(both, demoContext(tool, { run: id, holdsLock: who === "run", via }));
      await own.start();
      const now = await sheets.readCells(name);
      await own.under(
        "write",
        "A cash write",
        async () =>
          (await own.openSheets(FINANCE)).writeCells(
            sheetId,
            cells.map((c) => ({ row, ...c })),
          ),
        adminOverwrite(cells.map(({ col }) => ({ tab: name, row, col, seen: now[row]?.[col]?.text ?? "" }))),
      );
      await own.finish("Done");
      return `${id}-1`;
    },
    async log() {
      const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, tool.id);
      const log = await store.find(2027);
      return groupLog(log === null ? [] : parseLog(await log.read(), 2027));
    },
    changeRows: async () => (await run.log()).rows.filter((r) => r.change !== ""),
    cellRows: async () => (await run.log()).rows.filter((r) => r.kind === "cell"),
    last: async () => [...(await run.log()).changes.values()].at(-1)!,
    async plan(changes) {
      const groups = await run.log();
      const cells = await sheets.readCells(name);
      return planUndo(changes ?? [...groups.changes.values()], groups, {
        cells: (where, tab) => (where === "Finance sheet" && tab === name ? cells : null),
        file: () => null,
        labels: () => null,
        labelId: () => null,
        testCopy: true,
        inboxes: [],
        folderGone: () => false,
        duplicatesTwice: () => false,
        monthFolder: () => true,
      });
    },
    async breakOff(plan, stops) {
      const [first] = plan.undo;
      if (first === undefined) throw new Error("There is nothing to undo");
      if (stops === "before its write") finance.throwOnTab = "Cash";
      const stopped = await writerOf(plan)
        .undo(first, "The admin undid a change")
        .then(
          () => false,
          () => true,
        );
      finance.throwOnTab = null;
      if (stopped !== (stops === "before its write")) throw new Error(`The undo didn't stop ${stops}`);
    },
    async undo(plan) {
      const writer = writerOf(plan);
      for (const change of plan.undo) {
        const result = await writer.undo(change, "The admin undid a change");
        if (result.kind === "kept" || result.missed.length > 0)
          throw new Error("A planned change didn't go back whole");
      }
      await writer.noteBack();
    },
  };
  return run;
}

/** Each filled cell, by row and column: what it shows and what it points at. Rows a write made stay, and don't count. */
export function filled(grid: readonly (readonly CellInfo[])[]): Record<string, CellInfo> {
  return Object.fromEntries(
    grid.flatMap((row, r) => row.flatMap((c, i) => (isCellEmpty(c) ? [] : [[`${r},${i}`, structuredClone(c)]]))),
  );
}
