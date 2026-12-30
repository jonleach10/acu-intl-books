// Carries out a planned undo, one change at a time, on a run's or a click's own logged ports. Nothing here decides
// anything: the steps are the planner's (plan.ts), and which filled cells may change is the caller's to say.
//
// For each change, in order:
// 1. Every target is looked at once more. If one no longer is as the plan found it, nothing of the change is written, and
//    it is kept as changed since. A change is undone whole or kept whole. On a Cash tab the line and the columns must still
//    be where the plan found them (row-words.ts, columns.ts), and the write path looks at the line's words once more.
// 2. Its steps are written inside `takeBack`, so every row they log names the change they take back: cells first, all of
//    a tab's or none, then files, labels and properties. A cell that changed in the moment since the look keeps the change
//    too, as long as nothing of it was written.
// 3. Every target is read back, and what isn't as it should be is told. It isn't written again.
// 4. When all of it is back, the log says so (`noteBack`). A change without that row is one whose undo broke off, such as
//    when Google stopped answering half-way: the planner then plans what is left of it, so it can be finished.
//
// Neighbouring changes that each write some rows of one tab, such as the bank lines a rule filled, go through these steps
// together (`undoAll`): one look, one write and one look back for all of them, where each by itself takes five of Google's
// 60 reads a minute. Each is still a Change of its own in the log, and kept or undone by itself. When Google breaks off
// in that write, all of them are changes whose undo broke off.
//
// Changes on equal bank lines that only go together (`together` in the plan) are looked at together before the first of
// them is written: when one isn't as planned, all are kept. Only an edit in the moment between that look and the write,
// or Google's no to one of them, can still split them.
//
// Nothing is deleted here and no file is renamed. The one thing made is a year's Duplicates folder, when it is missing.

import { lastFilledRow } from "../cash-book/add-line";
import { CASH_BALANCE, CASH_COLUMNS, hasCashLayout } from "../cash-book/layout";
import { isRateLimited, refusedByGoogle } from "../google-errors";
import { folderId, type LogChange } from "../log/read";
import { exactOf, formatExact } from "../log/format";
import type { DrivePorts, GmailPorts, SheetsPorts } from "../ports";
import { type CellInfo, type CellValue, EMPTY_CELL, findHeader } from "../sheet-cells";
import type { SeenCell } from "../write-path/admin-overwrite";
import { columnsMoved } from "../write-path/columns";
import { exactOfValue, type Overwrite } from "../write-path/plan";
import { cashWordsAt, isCashLineAt, ROW_WORDS, type WordNow } from "../write-path/row-words";
import { type LoggedPorts, WriteRefused } from "../write-path/run";
import { isBalanceAdded } from "./handlers";
import { exactNow, type Seen, type UndoPlan, type UndoStep } from "./plan";

export interface CarryOutPorts {
  ports: Pick<LoggedPorts, "takeBack" | "takeBackEach" | "refused" | "logUndone" | "openDrive" | "openGmail">;
  /** The finance sheets as one, and the tool spreadsheet, opened on the same logged ports. */
  sheets: Record<Where, () => Promise<SheetsPorts>>;
}

export interface CarryOutOptions {
  /** The program's name for the Duplicates folder in a year's folder. */
  duplicatesFolder: string;
  /** The label names the plan read, so the log can name the labels put back. */
  labelNames: readonly string[];
  /** The caller's leave to change these filled cells while each still shows this. */
  overwrite: (cells: readonly SeenCell[]) => Overwrite;
}

/** What didn't land, by what it is: words are the caller's (`missedWords`). */
export type Missed =
  { kind: "cell"; tab: string; column: string } | { kind: "file"; name: string } | { kind: "labels" | "details" };

/** `kept`: a target wasn't as planned any more, so nothing of the change was written. */
export type CarriedOut = { kind: "undone"; missed: Missed[] } | { kind: "kept" };

type Where = "Finance sheet" | "Tool spreadsheet";
type CellStep = Extract<UndoStep, { kind: "cell" }>;
type Grid = readonly (readonly CellInfo[])[];

/** A change of the plan to undo, and the log's Why for it. */
export interface ToUndo {
  change: LogChange;
  why: string;
}

export class UndoWriter {
  /** The plan's steps by the change they take back, each with its index in the plan. */
  private readonly steps: ReadonlyMap<string, { step: UndoStep; index: number }[]>;
  /** What each cell step left, by its index in the plan: what a later step of this undo expects there. */
  private readonly left = new Map<number, { text: string; exact: string }>();
  /** The changes that only go together, by each one's ID, and whether all of a group were as planned at its first look. */
  private readonly groups: ReadonlyMap<string, readonly string[]>;
  private readonly groupsAsPlanned = new Map<readonly string[], boolean>();
  /** Changes that are back whole, and not in the log as such yet. */
  private back: string[] = [];
  private readonly opened = new Map<Where, Promise<SheetsPorts>>();
  private drive: Promise<DrivePorts> | null = null;
  private gmail: Promise<GmailPorts> | null = null;

  constructor(
    private readonly on: CarryOutPorts,
    plan: Pick<UndoPlan, "steps" | "together">,
    private readonly opts: CarryOutOptions,
  ) {
    this.groups = new Map(plan.together.flatMap((ids) => ids.map((id) => [id, ids] as const)));
    this.steps = Map.groupBy(
      plan.steps.map((step, index) => ({ step, index })),
      (p) => p.step.change,
    );
  }

  /**
   * Undoes these changes of the plan, in its order, and tells what became of each as soon as it is known. The outcome is
   * what `undo` gives one after the other. Throws as `undo` does, with the changes before it told.
   */
  async undoAll(changes: readonly ToUndo[], told: (one: ToUndo, result: CarriedOut) => void): Promise<void> {
    for (const block of this.blocks(changes)) {
      if (block.length > 1 && (await this.undoBlock(block, told))) continue;
      for (const one of block) told(one, await this.undo(one.change, one.why));
    }
  }

  /** Neighbours that may go in one write: they only write cells of one tab, and no two write one row. */
  private blocks(changes: readonly ToUndo[]): ToUndo[][] {
    const blocks: ToUndo[][] = [];
    let tab: string | null = null;
    let rows = new Set<number>();
    for (const one of changes) {
      const at = this.linesOf(one.change);
      if (at !== null && at.tab === tab && !at.rows.some((row) => rows.has(row))) blocks.at(-1)!.push(one);
      else {
        blocks.push([one]);
        tab = at?.tab ?? null;
        rows = new Set();
      }
      for (const row of at?.rows ?? []) rows.add(row);
    }
    return blocks;
  }

  /**
   * The tab and the rows a change writes, or null when it has to go by itself: it writes more than one tab's cells, or a
   * chip, which may need a link in a second write, or a Cash line, which is looked for by its words around each write.
   */
  private linesOf(change: LogChange): { tab: string; rows: number[] } | null {
    const steps = this.stepsOf(change).map((p) => p.step);
    const [first] = steps;
    if (first?.kind !== "cell" || hasCashLayout(first.tab)) return null;
    const isPlain = (s: UndoStep): s is CellStep =>
      s.kind === "cell" && s.where === first.where && s.tab === first.tab && s.value.kind !== "fileChip";
    if (!steps.every(isPlain)) return null;
    return { tab: `${first.where}\u0000${first.tab}`, rows: [...new Set(steps.map((s) => s.row))] };
  }

  /**
   * One look at the tab, one write and one look back, for all of a block. Each change is judged by itself, as in `undo`:
   * one whose cells aren't as planned is kept whole, before the write or by the write path. False, with nothing done, when
   * a change writes a header: the log names the others' columns and lines by it.
   */
  private async undoBlock(block: readonly ToUndo[], told: (one: ToUndo, result: CarriedOut) => void): Promise<boolean> {
    const look = this.reader();
    const planned = block.map((one) => ({ one, cells: this.stepsOf(one.change).filter(isCell) }));
    const steps = planned.flatMap((p) => p.cells.map((c) => c.step));
    const headers = lastHeaderRow(await look(steps[0]!));
    if (steps.some((s) => s.row <= headers)) return false;

    const seen = new Map<ToUndo, SeenCell[]>();
    for (const { one, cells } of planned) {
      const now = (await this.isGroupAsPlanned(one.change, look)) ? await this.seenNow(cells, look) : null;
      if (now !== null) seen.set(one, now);
    }
    const going = planned.filter((p) => seen.has(p.one));
    const refusedBefore = this.on.ports.refused().length;
    /** The changes to keep: not as planned at the look, or refused by the write path, also when its write then failed. */
    const keptNow = (): ReadonlySet<ToUndo> => {
      const refused = this.on.ports.refused().slice(refusedBefore);
      const rows = new Set(refused.map((r) => r.row - 1));
      const kept = planned.filter((p) => !seen.has(p.one) || p.cells.some((c) => rows.has(c.step.row)));
      return new Set(kept.map((p) => p.one));
    };
    let isRefusedWhole = false;
    if (going.length > 0) {
      try {
        await this.on.ports.takeBackEach(
          going.map(({ one, cells }) => ({ undoes: one.change.id, why: one.why, cells: cells.map((c) => c.step) })),
          async () => void (await this.writeTab(going.flatMap((p) => p.cells.map((c) => c.step)))),
          this.opts.overwrite([...seen.values()].flat()),
        );
      } catch (err) {
        if (isRateLimited(err) || !refusedByGoogle(err)) {
          const kept = keptNow();
          for (const one of kept) told(one, { kind: "kept" });
          // Only the answer may be lost. What is back is said to be, or all of them would read as broken off for good.
          await this.tellBack(
            planned.filter((p) => !kept.has(p.one)),
            told,
          ).catch(() => {});
          throw err;
        }
        // Google takes a write whole or not at all, and one protected cell is enough for no.
        isRefusedWhole = true;
      }
    }

    const back = this.reader();
    const kept = keptNow();
    for (const { one, cells } of planned) {
      if (kept.has(one)) {
        told(one, { kind: "kept" });
        continue;
      }
      const missed = await this.missedCells(cells, back);
      if (missed.length > 0 && isRefusedWhole) {
        // The refused write logged its rows first. So a change kept here, since somebody edited it in the moment since,
        // has rows in the log that undo it, though none of it was written. It has no row that says it is back whole.
        told(one, await this.undo(one.change, one.why));
        continue;
      }
      if (missed.length === 0) this.back.push(one.change.id);
      told(one, { kind: "undone", missed });
    }
    return true;
  }

  /** Tells those of a block that are back whole, though Google never said that it wrote them. */
  private async tellBack(
    block: readonly { one: ToUndo; cells: { step: CellStep; index: number }[] }[],
    told: (one: ToUndo, result: CarriedOut) => void,
  ): Promise<void> {
    const read = this.reader();
    for (const { one, cells } of block) {
      if ((await this.missedCells(cells, read)).length > 0) continue;
      this.back.push(one.change.id);
      told(one, { kind: "undone", missed: [] });
    }
  }

  private stepsOf(change: LogChange): { step: UndoStep; index: number }[] {
    return this.steps.get(change.id) ?? [];
  }

  /** Undoes one of the plan's changes. Throws when Google can't be reached; what is logged by then is in the log. */
  async undo(change: LogChange, why: string): Promise<CarriedOut> {
    const planned = this.stepsOf(change);
    const cells = planned.filter(isCell);
    const others = planned.filter((p) => p.step.kind !== "cell");

    const look = this.reader();
    if (!(await this.isGroupAsPlanned(change, look))) return { kind: "kept" };
    const seen = await this.seenNow(cells, look);
    const below = await this.emptyBelow(change, cells, look);
    if (seen === null || below === null) return { kind: "kept" };
    for (const { step } of others) if (!(await this.asPlanned(step))) return { kind: "kept" };

    let wrote = false;
    try {
      await this.on.ports.takeBack(
        change.id,
        why,
        async () => {
          for (const steps of byTab(cells.map((c) => c.step))) {
            const { sheets, sheetId } = await this.writeTab(steps);
            // Before the links: a cell refused there comes after the tab's own cells were written.
            wrote = true;
            await this.linkInstead(sheets, sheetId, steps);
          }
          for (const { step } of others) {
            await this.write(step);
            wrote = true;
          }
        },
        this.opts.overwrite([...seen, ...below]),
      );
    } catch (err) {
      // Stop on a rate limit: every later change would meet it too.
      if (err instanceof WriteRefused) {
        if (!wrote) return { kind: "kept" };
      } else if (isRateLimited(err) || !refusedByGoogle(err)) {
        throw err;
      }
      // Google said no to one write, or a cell changed after another tab was written. What is back and what isn't is
      // read below, and told: the next change may go well, and this one can be finished later.
    }

    const missed = await this.missedCells(cells);
    for (const { step } of others) if (!(await this.landed(step))) missed.push(missedOf(step));
    if (missed.length === 0) this.back.push(change.id);
    return { kind: "undone", missed };
  }

  /** Logs which changes are back whole since the last call. Without it, a change counts as one whose undo broke off. */
  async noteBack(): Promise<void> {
    if (this.back.length > 0) await this.on.ports.logUndone(this.back);
    this.back = [];
  }

  /**
   * Whether every change that only goes together with this one is as planned. Asked once, before the first of them is
   * written. What an earlier step of this undo has yet to leave isn't there to look at.
   */
  private async isGroupAsPlanned(change: LogChange, look: (step: CellStep) => Promise<Grid>): Promise<boolean> {
    const ids = this.groups.get(change.id);
    if (ids === undefined) return true;
    const known = this.groupsAsPlanned.get(ids);
    if (known !== undefined) return known;
    const steps = ids.flatMap((id) => this.steps.get(id) ?? []);
    const cells = steps.filter(isCell).filter(({ step }) => "exact" in step.seen);
    let still = (await this.seenNow(cells, look)) !== null;
    for (const { step } of steps) still &&= await this.asPlanned(step);
    this.groupsAsPlanned.set(ids, still);
    return still;
  }

  /** The cells as they show now, for the overwrite; null when one no longer shows what the plan found there. */
  private async seenNow(cells: readonly { step: CellStep }[], read = this.reader()): Promise<SeenCell[] | null> {
    const seen: SeenCell[] = [];
    for (const { step } of cells) {
      const grid = await read(step);
      const now = cellAt(grid, step);
      const was = this.expected(step.seen);
      // The text alone doesn't tell a chip from another file's with the same name.
      if (was === null || now.text !== was.text || exactNow(now) !== was.exact) return null;
      const cell = { tab: step.tab, row: step.row, col: step.col, seen: now.text };
      if (step.lineShows === undefined) {
        seen.push(cell);
        continue;
      }
      const line = this.lineStill(grid, step, step.lineShows);
      if (line === null) return null;
      seen.push({ ...cell, line });
    }
    return seen;
  }

  /**
   * The empty cells below each Cash line the change added, for the write path to compare: the balances below a line count
   * from it. Null when something stands there by now, or on the line itself beside what goes.
   */
  private async emptyBelow(
    change: LogChange,
    cells: readonly { step: CellStep }[],
    read: (step: CellStep) => Promise<Grid>,
  ): Promise<SeenCell[] | null> {
    if (!change.targets.some(isBalanceAdded)) return [];
    const empty: SeenCell[] = [];
    for (const { step } of cells.filter((c) => c.step.column === CASH_BALANCE)) {
      const own = cells.map((c) => c.step).filter((s) => s.tab === step.tab);
      if (lastFilledRow(await read(step), (r, c) => own.some((s) => s.row === r && s.col === c)) >= step.row)
        return null;
      const row = step.row + 1;
      if (own.some((s) => s.row === row)) continue;
      for (const col of Object.values(CASH_COLUMNS))
        empty.push({ tab: step.tab, row, col, seen: "", holdsNothing: true, stays: "compared" });
    }
    return empty;
  }

  /** What a cell should show now: as the plan read it, or as an earlier step left it. Null when that step didn't land. */
  private expected(seen: Seen): WordNow | null {
    return "exact" in seen ? seen : (this.left.get(seen.leftBy) ?? null);
  }

  /**
   * What a Cash line shows as its date, vendor and amount, while it is where the plan found it; else null. A person can
   * add a line above, or a column, while the undo goes. The step's row or column is then another's, and that cell may
   * well show the same.
   */
  private lineStill(grid: Grid, step: CellStep, line: readonly Seen[]): CellInfo[] | null {
    if (columnsMoved(step.tab, grid) !== null) return null;
    const words = line.flatMap((word) => this.expected(word) ?? []);
    const now = (row: number, col: number): WordNow => {
      const cell = grid[row]?.[col] ?? EMPTY_CELL;
      return { text: cell.text, exact: exactNow(cell) };
    };
    const still = words.length === line.length && isCashLineAt(grid.length, step.row, words, now);
    return still ? cashWordsAt((col) => grid[step.row]?.[col] ?? EMPTY_CELL) : null;
  }

  /** A change's cells on one tab, in one call, which the write path takes whole or refuses whole (`takeBack`). */
  private async writeTab(steps: readonly CellStep[]): Promise<{ sheets: SheetsPorts; sheetId: number }> {
    const { where, tab } = steps[0]!;
    const sheets = await this.sheets(where);
    const found = (await sheets.listTabs()).find((t) => t.title === tab);
    if (found === undefined) throw new Error("A tab the undo was writing to is gone");
    await sheets.writeCells(
      found.sheetId,
      steps.map(({ row, col, value }) => ({ row, col, value })),
    );
    return { sheets, sheetId: found.sheetId };
  }

  /** Sheets can drop a chip it was sent, leaving "@". The same file as a link then, as the tools write it. */
  private async linkInstead(sheets: SheetsPorts, sheetId: number, steps: readonly CellStep[]): Promise<void> {
    const chips = steps.filter((s) => s.value.kind === "fileChip");
    if (chips.length === 0) return;
    const grid = await sheets.readCells(chips[0]!.tab);
    for (const step of chips) {
      const { value, row, col } = step;
      const now = cellAt(grid, step);
      if (value.kind !== "fileChip" || now.chipUris.length > 0 || now.text.trim() !== "@") continue;
      const id = /\/d\/([^/]+)/.exec(value.uri)?.[1];
      if (id === undefined) continue;
      const { name } = await (await this.openDrive()).getFile(id);
      await sheets.writeCells(sheetId, [{ row, col, value: { kind: "hyperlink", url: value.uri, label: name } }]);
    }
  }

  private async missedCells(
    cells: readonly { step: CellStep; index: number }[],
    read = this.reader(),
  ): Promise<Missed[]> {
    const missed: Missed[] = [];
    for (const { step, index } of cells) {
      const grid = await read(step);
      const row = step.lineShows === undefined ? step.row : this.lineAfter(grid, step, step.lineShows, cells);
      if (row === "cleared") continue;
      const now = row === null ? null : cellAt(grid, { row, col: step.col });
      // What somebody typed in the moment since is theirs, so a later step never takes it for this one's.
      if (now !== null && holds(now, step.value)) this.left.set(index, { text: now.text, exact: exactNow(now) });
      else missed.push(missedOf(step));
    }
    return missed;
  }

  /**
   * The row of a Cash line once its cells were written, by the words it should show by now; null when it isn't back. A
   * line added above just before the write takes the write in its place, and one added just after it takes the row number.
   * "cleared" for a line the change made that isn't at its row any more: it is blank, so nothing names it, but no line has
   * its words.
   */
  private lineAfter(
    grid: Grid,
    step: CellStep,
    line: readonly Seen[],
    cells: readonly { step: CellStep }[],
  ): number | "cleared" | null {
    if (columnsMoved(step.tab, grid) !== null) return null;
    const cols = cashWordsAt((col) => col);
    const same = (a: readonly string[], b: readonly string[]): boolean => a.every((word, i) => word === b[i]);
    const wordsOf = (shows: readonly Seen[]) => shows.map((word) => this.expected(word)?.exact ?? "");
    const wordsAfter = ({ tab, row }: CellStep, shows: readonly Seen[]) =>
      wordsOf(shows).map((was, i) => {
        const own = cells.find((c) => c.step.tab === tab && c.step.row === row && c.step.col === cols[i]);
        const value = own === undefined ? null : exactOfValue(own.step.value);
        return value === null ? was : formatExact(value);
      });
    const showing = (words: readonly string[]): number[] =>
      grid.flatMap((_, row) =>
        same(
          cols.map((col) => exactNow(cellAt(grid, { row, col }))),
          words,
        )
          ? [row]
          : [],
      );

    const [was, words] = [wordsOf(line), wordsAfter(step, line)];
    // A line that still has the words the undo was to replace is this one, and the write went into another. But the same
    // undo may give those words to another line of the change.
    const given = new Set(
      cells.flatMap(({ step: s }) =>
        s.tab === step.tab && s.lineShows !== undefined && same(wordsAfter(s, s.lineShows), was) ? [s.row] : [],
      ),
    );
    if (!same(was, words) && showing(was).length > given.size) return null;
    const rows = showing(words);
    if (rows.includes(step.row)) return step.row;
    if (words.every((word) => word === "empty")) return "cleared";
    return rows.length === 1 ? rows[0]! : null;
  }

  /** Whether a file, an email or a property is still as the plan found it. */
  private async asPlanned(step: UndoStep): Promise<boolean> {
    switch (step.kind) {
      case "cell":
        return true;
      case "move file":
      case "file to duplicates": {
        const drive = await this.openDrive();
        const { name, trashed } = await drive.getFile(step.fileId);
        return !trashed && name === step.name && (await drive.parentOf(step.fileId)) === step.from;
      }
      case "file stays": {
        const { name, trashed } = await (await this.openDrive()).getFile(step.fileId);
        return !trashed && name === step.name && (await this.landed(step));
      }
      case "item stays open": {
        // As the cells of a step are looked at (`seenNow`), the ones that name the line too: the tab can be sorted.
        const grid = await (await this.sheets(step.where)).readCells(step.tab);
        return step.cells.every(({ col, seen }) => {
          const now = cellAt(grid, { row: step.row, col });
          const was = this.expected(seen);
          return was !== null && now.text === was.text && exactNow(now) === was.exact;
        });
      }
      case "labels": {
        const on = await (await this.openGmail()).getLabelIds(step.messageId);
        return step.remove.every((id) => on.includes(id)) && !step.add.some((id) => on.includes(id));
      }
      case "file properties":
        return ((await (await this.openDrive()).getFile(step.fileId)).properties?.[step.key] ?? "") === step.was;
    }
  }

  private async write(step: UndoStep): Promise<void> {
    switch (step.kind) {
      case "cell":
      case "file stays":
      case "item stays open":
        return;
      case "move file":
        await (await this.openDrive()).moveFile(step.fileId, { from: step.from, to: step.to, name: step.name });
        return;
      case "file to duplicates": {
        const drive = await this.openDrive();
        const to =
          (await drive.findFolder(step.yearFolder, this.opts.duplicatesFolder)) ??
          (await drive.createFolder(step.yearFolder, this.opts.duplicatesFolder));
        await drive.moveFile(step.fileId, { from: step.from, to, name: step.name });
        return;
      }
      case "labels":
        await (await this.openGmail()).modifyLabels(step.messageId, { add: step.add, remove: step.remove });
        return;
      case "file properties":
        await (await this.openDrive()).setProperties(step.fileId, { [step.key]: step.value });
        return;
    }
  }

  private async landed(step: UndoStep): Promise<boolean> {
    switch (step.kind) {
      case "cell":
        return true;
      case "move file":
        return (await (await this.openDrive()).parentOf(step.fileId)) === step.to;
      case "file stays":
        return (await (await this.openDrive()).parentOf(step.fileId)) === folderId(step.folder);
      case "item stays open":
        return this.asPlanned(step);
      case "file to duplicates": {
        const drive = await this.openDrive();
        const to = await drive.findFolder(step.yearFolder, this.opts.duplicatesFolder);
        return to !== null && (await drive.parentOf(step.fileId)) === to;
      }
      case "labels": {
        const on = await (await this.openGmail()).getLabelIds(step.messageId);
        return step.add.every((id) => on.includes(id)) && !step.remove.some((id) => on.includes(id));
      }
      case "file properties":
        return (await (await this.openDrive()).getFile(step.fileId)).properties?.[step.key] === step.value;
    }
  }

  /** Reads each tab once per look. */
  private reader(): (step: CellStep) => Promise<Grid> {
    const grids = new Map<string, Promise<Grid>>();
    return ({ where, tab }) => {
      const key = `${where}\u0000${tab}`;
      if (!grids.has(key))
        grids.set(
          key,
          this.sheets(where).then((s) => s.readCells(tab)),
        );
      return grids.get(key)!;
    };
  }

  private sheets(where: Where): Promise<SheetsPorts> {
    if (!this.opened.has(where)) this.opened.set(where, this.on.sheets[where]());
    return this.opened.get(where)!;
  }

  private openDrive(): Promise<DrivePorts> {
    return (this.drive ??= this.on.ports.openDrive());
  }

  /** The logged Gmail names a label by what the run asked for, so every name the plan read is asked for first. */
  private openGmail(): Promise<GmailPorts> {
    return (this.gmail ??= (async () => {
      const gmail = await this.on.ports.openGmail();
      for (const name of this.opts.labelNames) await gmail.labelId(name);
      return gmail;
    })());
  }
}

function isCell(p: { step: UndoStep; index: number }): p is { step: CellStep; index: number } {
  return p.step.kind === "cell";
}

/**
 * The last row (0-based) the log may take a name from: a column's, or the columns' of a line's words. Without a row that
 * names columns, any of the first ten could become one.
 */
function lastHeaderRow(grid: Grid): number {
  const names = grid.slice(0, 10).findIndex((r) => r.filter((c) => c.text.trim() !== "").length >= 2);
  if (names < 0) return 9;
  const texts = grid.map((r) => r.map((c) => c.text));
  try {
    return Math.max(names, findHeader(texts, ROW_WORDS).rowIndex);
  } catch {
    return names;
  }
}

function missedOf(step: UndoStep): Missed {
  switch (step.kind) {
    case "cell":
      return { kind: "cell", tab: step.tab, column: step.column };
    case "item stays open":
      return { kind: "cell", tab: step.tab, column: "Resolved" };
    case "move file":
    case "file stays":
    case "file to duplicates":
      return { kind: "file", name: step.name };
    case "labels":
      return { kind: "labels" };
    case "file properties":
      return { kind: "details" };
  }
}

function byTab(steps: readonly CellStep[]): CellStep[][] {
  const tabs = new Map<string, CellStep[]>();
  for (const step of steps) {
    const key = `${step.where}\u0000${step.tab}`;
    tabs.set(key, [...(tabs.get(key) ?? []), step]);
  }
  return [...tabs.values()];
}

function cellAt(grid: Grid, { row, col }: { row: number; col: number }): CellInfo {
  return grid[row]?.[col] ?? EMPTY_CELL;
}

/** Whether a cell holds what was written: for a chip, the same file by a chip or by a link. */
function holds(now: CellInfo, value: CellValue): boolean {
  const [is, should] = [exactOf(now), exactOfValue(value)];
  if (is === null || should === null) return false;
  if (should.kind === "chip" && is.kind === "link") return is.url.includes(`/d/${should.fileId}/`);
  return formatExact(is) === formatExact(should);
}
