// Logged runs and clicks on one month tab, and their undo planned and carried out, for the tests of how undo tells equal
// bank lines apart. Through the real write path, on the fakes. Synthetic data only.

import { fakePorts } from "../../src/sandbox/fakes/ports";
import type { SpreadsheetTarget } from "../../src/shared/config";
import { groupLog, type LogGroups, parseLog } from "../../src/shared/log/read";
import { LogStore } from "../../src/shared/log/store";
import type { CellInfo, CellValue } from "../../src/shared/sheet-cells";
import { UndoWriter } from "../../src/shared/undo/carry-out";
import { planUndo, type UndoNow, type UndoPlan } from "../../src/shared/undo/plan";
import { adminOverwrite } from "../../src/shared/write-path/admin-overwrite";
import { type LoggedPorts, withLog } from "../../src/shared/write-path/run";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./log-rows";

export const OCTOBER = "(10) October 2026";
const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };

/** Cells of one row, 0-based, as one change writes them. */
export interface RowWrite {
  row: number;
  cells: readonly { col: number; value: CellValue }[];
}

export interface MonthLog {
  /** The tab's live grid, header and all, for a person's own changes. */
  grid: CellInfo[][];
  /** One run, or one click of the admin's, that makes these changes, each of one or more rows. Gives the changes' IDs. */
  writeAs(who: "run" | "click", changes: readonly (readonly RowWrite[])[]): Promise<string[]>;
  log(): Promise<LogGroups>;
  /** `groups`: the log, when it was read already. */
  plan(ids: readonly string[], groups?: LogGroups): Promise<UndoPlan>;
  /** What a plan reads: the tab as it is now. */
  now(): UndoNow;
  /** Carries a plan out as the app does, on ports of its own. */
  undo(plan: UndoPlan): Promise<void>;
  /** An undo that breaks off in its first change: its rows are in the log, its cells are written or not. */
  breakOff(plan: UndoPlan, stops: "before its write" | "after its write"): Promise<void>;
}

export async function monthLog(rows: CellInfo[][]): Promise<MonthLog> {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
  const { tool } = await toolSpreadsheetIn(fakes);
  const finance = fakes.sheet(FINANCE.id);
  const { sheetId } = await finance.addMonth(OCTOBER, rows);
  const { grid } = finance.tab(OCTOBER);
  let runs = 0;
  const portsOf = (who: "run" | "click"): { id: string; ports: LoggedPorts } => {
    const id = `20261114-${String(100000 + runs++)}-a1b2c3`;
    const via = who === "click" ? "app" : "CLI receipts-inbox file";
    return { id, ports: withLog(fakes, demoContext(tool, { run: id, holdsLock: who === "run", via })) };
  };
  const writerOf = (plan: UndoPlan): UndoWriter => {
    const { ports } = portsOf("click");
    const sheets = {
      "Finance sheet": () => ports.openSheets(FINANCE),
      "Tool spreadsheet": () => ports.openSheets(tool),
    };
    const { duplicatesFolder } = DEMO_PROGRAM;
    return new UndoWriter({ ports, sheets }, plan, { duplicatesFolder, labelNames: [], overwrite: adminOverwrite });
  };

  const month: MonthLog = {
    grid,
    async writeAs(who, changes) {
      const { id, ports } = portsOf(who);
      await ports.start();
      const sheets = await ports.openSheets(FINANCE);
      const ids: string[] = [];
      for (const [i, change] of changes.entries()) {
        const writes = change.flatMap(({ row, cells }) => cells.map((c) => ({ row, ...c })));
        const seen = writes.map(({ row, col }) => ({ tab: OCTOBER, row, col, seen: grid[row]?.[col]?.text ?? "" }));
        await ports.under(`write ${i}`, "A write", () => sheets.writeCells(sheetId, writes), adminOverwrite(seen));
        ids.push(`${id}-${i + 1}`);
      }
      await ports.finish("Done");
      return ids;
    },
    async log() {
      const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, tool.id);
      const log = await store.find(2026);
      return groupLog(log === null ? [] : parseLog(await log.read(), 2026));
    },
    async plan(ids, read) {
      const groups = read ?? (await month.log());
      const changes = ids.map((id) => groups.changes.get(id)!);
      return planUndo(changes, groups, month.now());
    },
    now() {
      const cells = structuredClone(grid);
      return {
        cells: (where, tab) => (where === "Finance sheet" && tab === OCTOBER ? cells : null),
        file: () => null,
        labels: () => null,
        labelId: () => null,
        testCopy: true,
        inboxes: [],
        folderGone: () => false,
        duplicatesTwice: () => false,
        monthFolder: () => true,
      };
    },
    async undo(plan) {
      const writer = writerOf(plan);
      let isWhole = true;
      await writer.undoAll(
        plan.undo.map((change) => ({ change, why: "The admin undid a change" })),
        (_, result) => void (isWhole &&= result.kind === "undone" && result.missed.length === 0),
      );
      await writer.noteBack();
      if (!isWhole) throw new Error("A planned change didn't go back whole");
    },
    async breakOff(plan, stops) {
      const [first] = plan.undo;
      if (first === undefined) throw new Error("There is nothing to undo");
      if (stops === "before its write") finance.throwOnTab = OCTOBER;
      const stopped = await writerOf(plan)
        .undo(first, "The admin undid a change")
        .then(
          () => false,
          () => true,
        );
      finance.throwOnTab = null;
      if (stopped !== (stops === "before its write")) throw new Error(`The undo didn't stop ${stops}`);
    },
  };
  return month;
}
