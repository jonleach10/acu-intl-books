// A month tab whose log is built row by row, with corrections of a line's vendor and receipts filed from the inbox, and
// such months drawn at random. Unlike month-log.ts it goes round the write path, so it is quick, and a line keeps being the
// same line wherever it goes. Synthetic data only.

import { cell, headerRow } from "../../src/sandbox/fakes/sheets";
import { buildLogRow, type Exact, type LogEntry } from "../../src/shared/log/format";
import { groupLog, type LogGroups, parseLog } from "../../src/shared/log/read";
import { type CellInfo, EMPTY_CELL } from "../../src/shared/sheet-cells";
import { type DriveNow, planUndo, type UndoNow } from "../../src/shared/undo/plan";
import { UNDONE_WHOLE } from "../../src/shared/write-path/run";
import { DEMO_PERSON } from "./log-rows";
import type { Gen } from "./property";

const TAB = "(10) October 2026";
const TOOL = "Tool spreadsheet";
const INBOX = { path: "2026 Demo Finances / Receipts inbox", id: "folder-inbox" };
const MONTH = { path: "2026 Demo Finances / (10) October 2026 Receipts", id: "folder-month" };
const COLUMNS = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"] as const;
/** Few, so that two lines often show the same one. */
const SCANS = ["scan-1", "scan-2"] as const;

export type Line = CellInfo[];
type Column = (typeof COLUMNS)[number];
/** What a change writes in a cell: a text, or a scan's chip, which files the scan when it is in the inbox. */
interface Write {
  line: Line;
  column: Column;
  to: string;
}

const chipTo = (id: string): CellInfo => ({
  ...EMPTY_CELL,
  text: "Scan.pdf",
  chipUris: [`https://drive.google.com/file/d/${id}/view`],
});
const cellOf = (to: string): CellInfo => (SCANS.some((id) => id === to) ? chipTo(to) : cell(to));
const scanIn = (c: CellInfo | undefined): string | undefined => c?.chipUris[0]?.split("/")[5];
const exactIn = (c: CellInfo | undefined): Exact => {
  const fileId = scanIn(c);
  if (fileId !== undefined) return { kind: "chip", fileId };
  return c === undefined || c.text === "" ? { kind: "empty" } : { kind: "text", text: c.text };
};

export const lineOf = (date: string, vendor: string, amount: string, receipt = ""): Line => [
  ...[date, vendor, amount, "", ""].map((t) => cell(t)),
  cellOf(receipt),
];

export class LoggedMonth {
  readonly grid: Line[];
  private readonly files: Record<string, DriveNow>;
  private readonly rows: LogEntry[] = [];
  private count = 0;

  constructor(...lines: Line[]) {
    this.grid = [headerRow(), ...lines];
    this.files = Object.fromEntries(SCANS.map((id) => [id, { folder: INBOX.id, name: "Scan.pdf", properties: {} }]));
  }

  /** One run that makes these changes. Gives their IDs. */
  run(...changes: Write[][]): string[] {
    const run = this.newRun();
    this.rows.push(entry(run, "", { kind: "run started", where: TOOL }));
    return changes.map((writes, i) => {
      const id = `${run}-${i + 1}`;
      for (const { line, column, to } of writes) {
        this.write(run, id, line, COLUMNS.indexOf(column), cellOf(to));
        const scan = scanIn(cellOf(to));
        if (scan !== undefined && this.files[scan]!.folder === INBOX.id) this.move(run, id, scan, INBOX, MONTH);
      }
      return id;
    });
  }

  /** A person's own change, which no log has. */
  byHand(line: Line, column: Column, to: string): void {
    line[COLUMNS.indexOf(column)] = cellOf(to);
  }

  /** What the planner undoes of these changes, put back and logged as whole. */
  undo(ids: readonly string[]): void {
    const groups = this.log();
    const changes = ids.map((id) => groups.changes.get(id)!);
    const plan = planUndo(changes, groups, this.now());
    const run = this.newRun();
    for (const [i, change] of plan.undo.entries()) {
      const id = `${run}-${i + 1}`;
      const undoes = { undoes: change.id };
      for (const s of plan.steps.filter((step) => step.change === change.id)) {
        if (s.kind === "move file") this.move(run, id, s.fileId, MONTH, INBOX, undoes);
        if (s.kind !== "cell") continue;
        const { value } = s;
        const to =
          value.kind === "fileChip" ? chipTo(value.uri.split("/")[5]!) : cell(value.kind === "text" ? value.text : "");
        this.write(run, id, this.grid[s.row]!, s.col, to, undoes);
      }
      this.rows.push(entry(run, id, { kind: "undo", where: TOOL, why: UNDONE_WHOLE, ...undoes }));
    }
  }

  log(): LogGroups {
    return groupLog(parseLog(this.rows.map(buildLogRow), 2026));
  }

  now(): UndoNow {
    return {
      cells: (where, tab) => (where === "Finance sheet" && tab === TAB ? this.grid : null),
      file: (id) => this.files[id] ?? null,
      labels: () => null,
      labelId: () => null,
      testCopy: true,
      inboxes: [INBOX.id],
      folderGone: () => false,
      duplicatesTwice: () => false,
      monthFolder: () => true,
    };
  }

  private newRun(): string {
    return `20261114-${100000 + ++this.count}-a1b2c3`;
  }

  private write(run: string, change: string, line: Line, col: number, to: CellInfo, over: Partial<LogEntry> = {}) {
    const was = line[col];
    this.rows.push(
      entry(run, change, {
        ...{ tab: TAB, row: this.grid.indexOf(line) + 1, column: COLUMNS[col]! },
        rowIs: [0, 1, 2].map((c) => line[c]!.text).join(" · "),
        ...{ oldExact: exactIn(was), newExact: exactIn(to), oldValue: was?.text ?? "", newValue: to.text },
        ...over,
      }),
    );
    line[col] = to;
  }

  private move(
    run: string,
    change: string,
    id: string,
    from: typeof INBOX,
    to: typeof INBOX,
    over: Partial<LogEntry> = {},
  ) {
    const what = { what: { name: "Scan.pdf", id }, oldValue: "Scan.pdf", newValue: "Scan.pdf" };
    this.rows.push(entry(run, change, { kind: "file moved", where: "Drive", ...what, from, to, ...over }));
    this.files[id] = { ...this.files[id]!, folder: to.id };
  }
}

function entry(run: string, change: string, over: Partial<LogEntry>): LogEntry {
  return {
    ...{ time: new Date("2026-11-14T14:20:05.000Z"), offsetMinutes: 60 },
    ...{ run, change, person: DEMO_PERSON, why: "A write", kind: "cell", where: "Finance sheet" },
    ...{ via: "CLI tool", version: "0.1.0" },
    ...over,
  };
}

/** A month with a few equal coffees and what happened to it since, and the changes of each of its runs. */
export function drawMonth(g: Gen): { month: LoggedMonth; runs: string[][] } {
  const vendor = () => g.pick(["Demo Cafe", "Demo Cafe", "Demo Bakery"]);
  const coffee = () => lineOf("05.10.2026", vendor(), "€3.50", g.pick(["", "", "N/A"]));
  let added = 0;
  const other = () => lineOf("20.10.2026", `Demo Shop ${++added}`, "€9.00");
  const month = new LoggedMonth(...g.array(2, 3, coffee), ...g.array(1, 2, other));
  const { grid } = month;
  const runs: string[][] = [];
  const some = (): Line => g.pick(grid.slice(1));
  /** What this month is mostly about: its receipts, or its vendors. */
  const [about, scan] = [g.pick(["Receipt", "Vendor"]), g.pick(SCANS)];

  const change = (): Write[] => {
    const line = some();
    const isCoffee = line[2]!.text === "€3.50";
    const to = line[1]!.text === "Demo Cafe" ? "Demo Bakery" : "Demo Cafe";
    if (about === "Receipt" && g.bool(0.7)) return [{ line, column: "Receipt", to: scan }];
    return g.pick<Write[]>([
      [{ line, column: "Receipt", to: "N/A" }],
      [{ line, column: "Receipt", to: g.pick(SCANS) }],
      isCoffee ? [{ line, column: "Vendor", to }] : [{ line, column: "Category", to: "Food" }],
    ]);
  };
  const hand = () => {
    const line = some();
    const at = g.int(1, grid.length - 1);
    if (about === "Receipt" && g.bool()) return month.byHand(line, "Receipt", scan);
    g.pick([
      () => void grid.splice(at, 0, other()),
      () => void (grid.length > 3 && grid.splice(at, 1)),
      () => month.byHand(line, "Receipt", g.pick(["", "N/A", ...SCANS])),
      () => line[2]!.text === "€3.50" && month.byHand(line, "Vendor", vendor()),
    ])();
  };
  runs.push(month.run(...g.array(1, 3, change)));
  for (let i = g.int(1, 6); i > 0; i--) {
    g.pick([() => void runs.push(month.run(...g.array(1, 3, change))), hand, hand, () => month.undo(g.pick(runs))])();
  }
  return { month, runs };
}
