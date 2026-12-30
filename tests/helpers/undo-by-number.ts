// A FROZEN COPY of src/shared/undo/plan.ts as it was before undo asked whether two bank lines are equal, for
// two tests alone. tests/undo-never-more.test.ts: undo may keep more than this did, and never write more. And
// tests/property-undo-later-move.test.ts: with no two equal lines, undo differs only where a filing's move failed, which no
// month of the first test draws. Never follow the planner's changes here, but for the type of a new step or reason. When
// undo is meant to write anything else it didn't, delete this file and the comparisons.
//
// Planning an undo. Pure: it takes the Changes to undo, as the log reader grouped them, and what is
// there now, which the caller read first (`undoReads` says what), and writes nothing. A run carries out the plan
// through the one write path, whose two calls for undo mark each change taken back, and log a kept row for each kept
// change; this module knows nothing of either.
//
// - Whole or kept whole: if any part of a change changed since, the whole change is kept, with one reason.
//   A row undo leaves as it is (a folder made, a label made, an item line added) doesn't keep its change.
// - A single action's changes are undone together. While its first change stands and is kept, so are the rest. When only
//   a later one is kept, the others are undone. The first is undone last, so an undo that stops can be done again.
// - A change that is undone already is kept, but for one whose undo broke off: the log has a row for each change that is
//   back whole, and this one has none. What it still has to put back is planned, as long as every part of it is as the
//   change left it or back already. If not, the rest is kept, with the reason.
// - A cell's row is found by its words (its Row is), and in the tool spreadsheet, whose tabs have none, by its name
//   (row-names.ts), never by its number. When it can't be told for sure, the change is kept, and so is one that wrote two
//   rows which are found as one now. A Cash line with no Row is can't be told either. Only another row of the finance
//   sheet with no Row is goes by its number still. Whether a later change wrote the same cell is asked the same three
//   ways (`laterOf`).
// - Several changes, one target (Undo Last Run): changes are undone newest first, and a target an earlier step of
//   this undo wrote is checked against what that step leaves, not against what was read. A cell step's `seen` then
//   names that step, and the run reads the cell back after it, as the write path's `wrote` map does. A row's words
//   (its Row is) are checked the same way, so an older change finds a row a newer one re-dated.
// - The digest is a hash of every input the plan read, in the order it read them, and of the changes' log rows. It
//   goes to the preview and comes back with the confirm; a confirm with another digest writes nothing.

import { createHash } from "node:crypto";
import { scrubBankIds } from "../../src/shared/bank-ids";
import { hasCashLayout } from "../../src/shared/cash-book/layout";
import { exactOf, formatExact } from "../../src/shared/log/format";
import {
  isBefore,
  type LogChange,
  type LogGroups,
  type LogRow,
  type LogTarget,
  targetOf,
} from "../../src/shared/log/read";
import { type CellInfo, type CellValue, EMPTY_CELL, findHeader } from "../../src/shared/sheet-cells";
import { columnsMoved, findColumn } from "../../src/shared/write-path/columns";
import {
  cashWordsAt,
  findCashRow,
  ROW_WORDS,
  splitRowIs,
  WORD_SEPARATOR,
  type WordNow,
} from "../../src/shared/write-path/row-words";
import { LANDED_DIFFERENTLY } from "../../src/shared/write-path/run";
import {
  didSomethingTo,
  handlerFor,
  isItemCell,
  isItemLineAdded,
  ITEM_LINE,
  leftTheSame,
  type UndoUnit,
} from "../../src/shared/undo/handlers";
import { laterOfNamed, namedRow } from "../../src/shared/undo/row-names";

/** A Drive file or folder as it is now. */
export interface DriveNow {
  /** The folder it's in (`parentOf`). */
  folder: string;
  name: string;
  /** Its public properties: a key it doesn't hold is missing. */
  properties: Readonly<Record<string, string>>;
}

/** What is there now, as the caller read it for `undoReads`. Null: not there, or not read. */
export interface UndoNow {
  /** A tab's cells, header and all, by Where (`Finance sheet` or `Tool spreadsheet`) and the tab's name. */
  cells(where: string, tab: string): readonly (readonly CellInfo[])[] | null;
  file(id: string): DriveNow | null;
  /** A message's label IDs. */
  labels(messageId: string): readonly string[] | null;
  /** A label's ID by its name; INBOX and UNREAD are their own. */
  labelId(name: string): string | null;
  /** The run is on the test copy, where Gmail's labels are kept: Gmail has no test copy. */
  testCopy: boolean;
  /**
   * The receipts inbox's folder IDs, each year's the changes may name: an upload outside a filing's change into one
   * is the inbox's, and kept. The caller finds them as the tools do (`receiptsInboxPath`).
   */
  inboxes: readonly string[];
  /** Whether a folder, by its ID, is gone or in the trash: nothing can be moved back into it. */
  folderGone(id: string): boolean;
  /** Whether a year's folder holds two folders with the Duplicates name, so neither can be taken. */
  duplicatesTwice(yearFolder: string): boolean;
  /** Whether a To's folder, `<path> [<id>]`, is a month's receipts folder, by its name. */
  monthFolder(to: string): boolean;
}

/** What a plan reads, so the caller reads it first. Each once, in first-needed order. */
export interface UndoReads {
  tabs: { where: string; tab: string }[];
  /** Files, and the folders an upload went into (their folder is the year folder). */
  files: string[];
  /** The folders files are moved back to. */
  folders: string[];
  /** The folders uploads went into: the year's Duplicates folder is looked for beside each. */
  uploadsIn: string[];
  messages: string[];
  labelNames: string[];
}

/** What a cell step expects to find: the text and the exact form that were read, or what an earlier step leaves there. */
export type Seen = { text: string; exact: string } | { leftBy: number };

/** One write the undo makes. `change` is the Change it takes back. */
export type UndoStep =
  | {
      kind: "cell";
      change: string;
      where: "Finance sheet" | "Tool spreadsheet";
      tab: string;
      /** 0-based, as `writeCells` takes them: where the row is now. */
      row: number;
      col: number;
      column: string;
      value: CellValue;
      /** What the cell showed before the change, as the log has it: what it shows again once undone. */
      showed: string;
      /** The overwrite's `seen`: the cell is filled with what the change left there. */
      seen: Seen;
      /** On a Cash tab, what the line's date, vendor and amount show: `row` is the line's only while its row shows them. */
      lineShows?: readonly Seen[];
      rowIs?: string;
    }
  /** Back to the folder the change took it from, under the name it has now. */
  | { kind: "move file"; change: string; fileId: string; from: string; to: string; name: string }
  | { kind: "file stays"; change: string; fileId: string; folder: string; name: string }
  | {
      kind: "item stays open";
      change: string;
      where: "Tool spreadsheet";
      tab: string;
      row: number;
      cells: { col: number; seen: Seen }[];
    }
  /** An upload into the program's Duplicates folder in `yearFolder`, made when missing, keeping its name. */
  | { kind: "file to duplicates"; change: string; fileId: string; from: string; yearFolder: string; name: string }
  /** Label IDs. */
  | { kind: "labels"; change: string; messageId: string; add: string[]; remove: string[] }
  /** One public property's old value back: `none` for a key the file didn't hold; no key is removed. `was` is it now. */
  | { kind: "file properties"; change: string; fileId: string; key: string; value: string; was: string };

/** Why a change is kept. `words.ts` gives each its words. */
export type KeptReason =
  | { kind: "already undone"; by: LogRow }
  | { kind: "an undo" }
  | { kind: "changed by a later change"; row: LogRow; by: "run" | "single action" }
  | { kind: "changed by hand"; target: "cell" | "file" | "message" | "property" }
  /** The cell has the change's chip, and shows other words than any name the file is known to have had. */
  | { kind: "words by the chip"; column: string }
  | { kind: "masked" }
  | { kind: "not recorded" }
  | { kind: "label unknown"; name: string }
  | { kind: "row not found" }
  | { kind: "year finished"; year: number; month: string | null }
  | { kind: "month opened" }
  /** A line whose words don't name one: other lines share them, or the log has none for a Cash line. */
  | { kind: "row not certain" }
  /** Two rows show what the log kept, and differ in what it left out. */
  | { kind: "row unclear" }
  | { kind: "rows alike" }
  /** On a tab whose rows the log has no words for: its name isn't all in the log, or not one row shows it now. */
  | { kind: "row not named"; tab: string; why: "not in the log" | "gone" | "more than one" | "name moved" }
  /** Two rows the change wrote are found as one row now, so undo can't tell whose value is whose. */
  | { kind: "same row twice"; where: CellNow["where"]; tab: string }
  /** Never given here. The type alone: today's handlers, which this copy asks, may name it. */
  | { kind: "lines below"; tab: string; last: string }
  | { kind: "line unsure"; tab: string; since: "added" | "undone" }
  /** A cell of the tool spreadsheet differs, and a later change to its column may have been to this row or to another. */
  | { kind: "changed since" }
  /** `moved`, on a Cash tab: the cell that shows its columns moved, in words. */
  | { kind: "column not found"; column: string; moved?: string }
  | { kind: "labels on the test copy" }
  | { kind: "tab made" }
  | { kind: "imported rows" }
  | { kind: "inbox upload" }
  /** An upload outside a filing, into a folder that is neither a month's nor an inbox known now, as after a rename. */
  | { kind: "upload elsewhere" }
  | { kind: "folder gone" }
  | { kind: "two Duplicates folders" }
  | { kind: "file in use"; line: Pick<LogRow, "rowIs" | "tab"> }
  /** The log gave another row a chip or a hyperlink to the file, and that row can't be found now to check it no longer does. */
  | { kind: "file maybe in use" }
  | { kind: "move of a filing"; filing: LogChange }
  | { kind: "unreadable" }
  /** A later change of a single action whose first change stands and is kept. */
  | { kind: "part of a kept change"; first: LogChange }
  | { kind: "no handler"; rowKind: string };

export interface UndoPlan {
  /** Every step, newest change first. A `leftBy` names an index here. */
  steps: UndoStep[];
  /** The changes it undoes, in the order it undoes them. */
  undo: LogChange[];
  kept: { change: LogChange; reason: KeptReason }[];
  /** Changes with nothing to undo: only rows undo leaves as they are, or cells left as they were found. */
  untouched: LogChange[];
  digest: string;
}

/** A step as a handler plans it: the planner adds the Change it takes back. Each kind of step keeps its own fields. */
export type PlannedStep = UndoStep extends infer S ? (S extends UndoStep ? Omit<S, "change"> : never) : never;

/** What a handler gives for one unit. */
export type UnitOutcome = { kind: "steps"; steps: PlannedStep[] } | { kind: "kept"; reason: KeptReason };

/** A cell located now: where it is, and what it holds (as an earlier step of this undo leaves it, if one did). */
export interface CellNow {
  where: "Finance sheet" | "Tool spreadsheet";
  tab: string;
  row: number;
  col: number;
  /** Its exact form now, formatted; "" when the form can't hold it: a chip that isn't a Drive file, or two chips or links. */
  exact: string;
  /** What it shows; null when an earlier step of this undo leaves something whose text can't be known. */
  text: string | null;
  seen: Seen;
  /** On a Cash tab, what the line's date, vendor and amount show. */
  lineShows?: readonly Seen[];
  /**
   * The Cash line shows the words it had before the change, not those the change gave it: an undo put them back. A tab's
   * cells go back all or none, so any cell of it that still shows what the change left there is a person's, or another
   * line's.
   */
  putBack?: true;
}

/** What handlers plan with: the log, what is there now through this undo's own earlier steps, and the digest's inputs. */
export interface PlanContext {
  groups: LogGroups;
  testCopy: boolean;
  inboxes: ReadonlySet<string>;
  folderGone(id: string): boolean;
  duplicatesTwice(yearFolder: string): boolean;
  monthFolder(to: string): boolean;
  /**
   * A cell target found now, by its row and then by its Row is, or why it can't be. `by` is
   * the Change that logged the Row is: a word of the row it wrote itself isn't compared. A Cash line is found by its
   * Row is alone, and a word the change wrote must still be there, or the one from before it once an undo began to take
   * the change back (row-words.ts). In the tool spreadsheet the row is found by the name `by` logged for it
   * (row-names.ts).
   */
  cell(
    target: { where: string; tab: string; row: number; column: string; rowIs: string },
    by: LogChange,
  ): CellNow | KeptReason;
  file(id: string): DriveNow | null;
  labels(messageId: string): readonly string[] | null;
  labelId(name: string): string | null;
  /** Why a target that differs from what the change left is kept: a later change, a hand edit, or either. */
  changed(change: LogChange, target: LogTarget): KeptReason;
  /** The later change that stands and wrote the target since this one did, or may have; null when there is none. */
  takenSince(change: LogChange, target: LogTarget): KeptReason | null;
  /** Whether an undo that broke off had cleared the Cash line a change made. A blank line can't be found: the log says it. */
  lineCleared(change: LogChange, target: LogTarget): boolean;
  /** Whether a change is back whole, by the log or by this undo's own earlier steps. */
  isTakenBack(change: LogChange): boolean;
}

/** The changes, with every other change of each single action they are part of. */
function wholeActions(changes: readonly LogChange[], groups: LogGroups): LogChange[] {
  const whole = new Map(changes.map((c) => [c.id, c]));
  for (const run of groups.runs) {
    if (run.kind !== "single action" || !run.changes.some((c) => whole.has(c.id))) continue;
    for (const change of run.changes) whole.set(change.id, change);
  }
  return [...whole.values()];
}

/** What a plan of these changes reads. */
export function undoReads(changes: readonly LogChange[], groups: LogGroups): UndoReads {
  const reads: UndoReads = { tabs: [], files: [], folders: [], uploadsIn: [], messages: [], labelNames: [] };
  const add = <K extends keyof UndoReads>(key: K, item: UndoReads[K][number], id: string): void => {
    const list = reads[key] as UndoReads[K][number][];
    if (!seen.has(`${key}\u0000${id}`)) {
      seen.add(`${key}\u0000${id}`);
      list.push(item);
    }
  };
  const seen = new Set<string>();
  for (const change of wholeActions(changes, groups)) {
    for (const unit of unitsOf(change)) {
      const more = unit.handler.reads?.(unit, groups);
      for (const t of more?.tabs ?? []) add("tabs", t, `${t.where}\u0000${t.tab}`);
      for (const f of more?.files ?? []) add("files", f, f);
      for (const f of more?.folders ?? []) add("folders", f, f);
      for (const f of more?.uploadsIn ?? []) add("uploadsIn", f, f);
      for (const m of more?.messages ?? []) add("messages", m, m);
      for (const n of more?.labelNames ?? []) add("labelNames", n, n);
    }
  }
  return reads;
}

/** A single action kept because its first change is: that change, and why. */
interface HeldAction {
  first: LogChange;
  reason: KeptReason;
}

/**
 * The plan for undoing `changes`: newest first (by number within a run, else by first row), each undone whole or
 * kept whole. One change of a single action brings in the rest of it.
 */
export function planUndo(changes: readonly LogChange[], groups: LogGroups, now: UndoNow): UndoPlan {
  const inputs: unknown[] = [];
  const saw = <T>(what: string, value: T): T => {
    inputs.push([what, value]);
    return value;
  };
  const whole = wholeActions(changes, groups).sort(newestFirst);
  for (const change of whole) {
    const { undoneWhole } = change;
    saw("change", {
      id: change.id,
      rows: change.rows.map(rowDigest),
      undoneBy: change.undoneBy.map(rowDigest),
      undoneWhole,
    });
  }
  saw("test copy", now.testCopy);
  saw("inboxes", [...new Set(now.inboxes)]);

  // An action's first change comes last, so whether it is kept is known only once the rest is planned. When it is, the
  // plan is made again without that action, since the older changes then find what it left. Each time holds one more
  // action at least, so it ends.
  const firsts = new Set(
    groups.runs.flatMap((r) => (r.kind === "single action" && r.changes.length > 1 ? [r.changes[0]!.id] : [])),
  );
  const held = new Map<string, HeldAction>();
  for (;;) {
    const plan = planOnce(whole, groups, now, held, saw);
    const more = plan.kept.filter(
      ({ change, reason }) => firsts.has(change.id) && !held.has(change.run) && !isBackOrUndo(reason),
    );
    if (more.length === 0) {
      return { ...plan, digest: createHash("sha256").update(JSON.stringify(inputs)).digest("hex") };
    }
    for (const { change, reason } of more) held.set(change.run, { first: change, reason });
  }
}

/** A change that no longer stands, or that is an undo's own: it says so for itself, whatever its action does. */
function isBackOrUndo(reason: KeptReason): boolean {
  return reason.kind === "already undone" || reason.kind === "an undo";
}

function planOnce(
  changes: readonly LogChange[],
  groups: LogGroups,
  now: UndoNow,
  held: ReadonlyMap<string, HeldAction>,
  saw: <T>(what: string, value: T) => T,
): Omit<UndoPlan, "digest"> {
  const overlay = new Overlay();
  const ctx = context(groups, now, overlay, saw);
  const plan: Omit<UndoPlan, "digest"> = { steps: [], undo: [], kept: [], untouched: [] };
  for (const change of changes) {
    const outcome = planChange(change, ctx, held.get(change.run));
    if (outcome.kind === "kept") {
      plan.kept.push({ change, reason: outcome.reason });
      continue;
    }
    if (outcome.steps.length === 0) {
      plan.untouched.push(change);
      continue;
    }
    plan.undo.push(change);
    for (const step of outcome.steps) {
      const full = { ...step, change: change.id } as UndoStep;
      overlay.apply(full, plan.steps.length);
      plan.steps.push(full);
    }
  }
  return plan;
}

/**
 * A change's outcome: kept with the first reason, or all its units' steps. `held` when its action is kept.
 *
 * A target that shows what the change left there may be a later change's all the same: a person cleared the cell, and a
 * later run set it again. Undo takes back what this change did, so then it is kept (`takenSince`).
 *
 * An undo that broke off is finished by the same rule, whole or kept whole. An undo's rows are logged before each write,
 * so they say what it tried; only its last row says that all of it is back (`undoneWhole`). Until then each target must
 * be back already, or show what the change left there, and then no person may have put it there since that undo.
 */
function planChange(change: LogChange, ctx: PlanContext, held: HeldAction | undefined): UnitOutcome {
  const undoneBy = change.undoneBy[0];
  const already = (by: LogRow): UnitOutcome => ({ kind: "kept", reason: { kind: "already undone", by } });
  if (undoneBy !== undefined && change.undoneWhole) return already(undoneBy);
  if (change.rows.every((r) => r.undoes !== "") || change.rows.some((r) => r.kind === "undo")) {
    return { kind: "kept", reason: { kind: "an undo" } };
  }
  if (held !== undefined) {
    const { first, reason } = held;
    return { kind: "kept", reason: change.id === first.id ? reason : { kind: "part of a kept change", first } };
  }
  const units = unitsOf(change);
  // What no state now can change goes first, so a change is kept for what it is before what moved since.
  for (const unit of units) {
    if (unit.mixed)
      return { kind: "kept", reason: { kind: "no handler", rowKind: unit.rows.map((r) => r.kind).join(", ") } };
    const reason = unit.handler.keep?.(unit, ctx);
    if (reason) return { kind: "kept", reason };
  }
  const steps: PlannedStep[] = [];
  const apart = rowsApart(change, ctx);
  for (const unit of units) {
    const outcome = unit.handler.plan(unit, apart);
    if (outcome.kind === "kept") {
      if (undoneBy === undefined || !unit.handler.isBack?.(unit, apart)) return outcome;
      continue;
    }
    if (unit.target !== null && outcome.steps.length > 0) {
      const taken = ctx.takenSince(change, unit.target);
      if (taken !== null) return { kind: "kept", reason: taken };
      if (wasPutBack(change, unit.target)) {
        return { kind: "kept", reason: { kind: "changed by hand", target: unit.target.kind } };
      }
    }
    steps.push(...outcome.steps);
  }
  return undoneBy !== undefined && steps.length === 0 ? already(undoneBy) : { kind: "steps", steps };
}

/**
 * The context for one change, in which two cells the change logged on different rows are never found as one cell now. The
 * second would write over the first: two lines with the same words, say, of which a person removed one.
 */
function rowsApart(change: LogChange, ctx: PlanContext): PlanContext {
  const loggedRow = new Map<string, number>();
  return {
    ...ctx,
    cell(target, by) {
      const now = ctx.cell(target, by);
      if ("kind" in now || by !== change) return now;
      const key = cellKey(now.where, now.tab, now.row, now.col);
      const row = loggedRow.get(key) ?? target.row;
      loggedRow.set(key, row);
      return row === target.row ? now : { kind: "same row twice", where: now.where, tab: now.tab };
    },
  };
}

/**
 * A change's units: one per target, with the handler of its first row, and one per row with no target (a tab added,
 * a label made). A target whose rows two handlers would take is `mixed`, and its change is kept. A cell the change
 * wrote on an item line it added itself is part of that line.
 */
export function unitsOf(change: LogChange): (UndoUnit & { mixed: boolean })[] {
  const itemLines = new Set(change.rows.flatMap((r) => (isItemLineAdded(r) && r.row !== null ? [r.row] : [])));
  const handlerOf = (row: LogRow) =>
    row.row !== null && itemLines.has(row.row) && isItemCell(row) ? ITEM_LINE : handlerFor(row);
  const units: (UndoUnit & { mixed: boolean })[] = [];
  const byKey = new Map<string, LogRow[]>();
  for (const row of change.rows) {
    const t = targetOf(row);
    if (t === null) {
      units.push({ change, target: null, rows: [row], handler: handlerFor(row), mixed: false });
      continue;
    }
    const key = `${t.kind}\u0000${t.key}`;
    byKey.set(key, [...(byKey.get(key) ?? []), row]);
  }
  for (const target of change.targets) {
    const rows = byKey.get(`${target.kind}\u0000${target.key}`) ?? [target.first];
    const handler = handlerOf(target.first);
    units.push({ change, target, rows, handler, mixed: rows.some((r) => handlerOf(r) !== handler) });
  }
  return units;
}

/**
 * By their first row in the log, newest first. Not by number: a Change whose ID was asked for before it wrote, and that
 * wrote only on a second try, has a lower number than one that wrote in between.
 */
function newestFirst(a: LogChange, b: LogChange): number {
  return isBefore(a.first, b.first) ? 1 : isBefore(b.first, a.first) ? -1 : 0;
}

function rowDigest(row: LogRow): unknown[] {
  return [row.place.year, row.place.index, row.kind, row.change, row.undoes, row.newExact];
}

/** What this undo's earlier steps leave, by target. */
class Overlay {
  /** `text` is what the cell then shows, when that can be known: text or nothing, not a number before its format. */
  readonly cells = new Map<string, { exact: string; text: string | null; showed: string; leftBy: number }>();
  readonly folders = new Map<string, string>();
  readonly labels = new Map<string, string[]>();
  readonly properties = new Map<string, string>();
  /** The Changes these steps take back. */
  readonly changes = new Set<string>();

  apply(step: UndoStep, index: number): void {
    this.changes.add(step.change);
    switch (step.kind) {
      case "cell":
        this.cells.set(cellKey(step.where, step.tab, step.row, step.col), {
          exact: exactOfStep(step.value),
          text: step.value.kind === "clear" ? "" : step.value.kind === "text" ? step.value.text : null,
          showed: step.showed,
          leftBy: index,
        });
        return;
      case "move file":
        this.folders.set(step.fileId, step.to);
        return;
      case "file to duplicates":
        this.folders.set(step.fileId, `duplicates in ${step.yearFolder}`);
        return;
      case "labels": {
        const was = this.labels.get(step.messageId);
        if (was === undefined) return;
        this.labels.set(step.messageId, [...was.filter((id) => !step.remove.includes(id)), ...step.add]);
        return;
      }
      case "file properties":
        this.properties.set(`${step.fileId}\u0000${step.key}`, step.value);
        return;
    }
  }
}

function cellKey(where: string, tab: string, row: number, col: number): string {
  return [where, tab, row, col].join("\u0000");
}

/** A written value's exact form, formatted as the log keeps it. */
function exactOfStep(value: CellValue): string {
  switch (value.kind) {
    case "clear":
      return "empty";
    case "text":
      return formatExact({ kind: "text", text: value.text });
    case "number":
      return formatExact({ kind: "number", value: value.value });
    case "hyperlink":
      return formatExact({ kind: "link", url: value.url, label: value.label });
    case "fileChip": {
      const exact = exactOf({ text: "@", links: [], chipUris: [value.uri], numberValue: null });
      return exact === null ? "" : formatExact(exact);
    }
  }
}

function context(
  groups: LogGroups,
  now: UndoNow,
  overlay: Overlay,
  saw: <T>(what: string, value: T) => T,
): PlanContext {
  const runKind = new Map(groups.runs.map((r) => [r.id, r.kind]));
  const laterChange = (row: LogRow): KeptReason => ({
    kind: "changed by a later change",
    row,
    by: runKind.get(row.run) === "run" ? "run" : "single action",
  });

  /** An undo of the change is in the log, whole or broken off, or is an earlier step of this one. */
  const undoBegan = (change: LogChange): boolean => change.undoneBy.length > 0 || overlay.changes.has(change.id);

  /** The Cash lines that show the words, with those `written` as their exact forms (row-words.ts). */
  const cashLines = (grid: Grid, target: LoggedRow, written: ReadonlyMap<string, string | null>) =>
    findCashRow(grid.length, target.rowIs, written, (row, col) => wordAt(grid, target, row, col));

  /** What a cell of a Cash tab shows, as this undo's earlier steps leave it. */
  const wordAt = (grid: Grid, { where, tab }: { where: string; tab: string }, row: number, col: number): WordNow => {
    const left = overlay.cells.get(cellKey(where, tab, row, col));
    if (left !== undefined) return { text: left.showed, exact: left.exact };
    const info = grid[row]?.[col];
    return { text: info?.text ?? "", exact: exactNow(info) };
  };

  /** The changes that wrote a Cash tab, in log order, and the rows of theirs that gave a line a date, vendor or amount. */
  const cashChanges = once(() =>
    [...groups.changes.values()].filter((c) => c.targets.some((t) => t.kind === "cell" && hasCashLayout(t.tab))),
  );
  const cashRewordings = once(() =>
    groups.rows.filter((r) => r.kind === "cell" && hasCashLayout(r.tab) && isRowWord(r.column)),
  );

  /**
   * The one Cash line a change wrote, wherever it is now, or why none can be told. A later change that stands may have
   * given another line these words, while a person removed or reworded this one: then the line that shows them may be
   * that one.
   */
  const cashLine = (grid: Grid, target: LoggedCell, by: LogChange): CashLineFound => {
    const found = lineByWords(grid, target, by);
    if (typeof found !== "object" || "reworded" in found) return found;
    for (const later of cashChanges()) {
      if (later.id === by.id || !stillStands(later, by)) continue;
      for (const t of later.targets) {
        if (t.kind !== "cell" || t.where !== target.where || t.tab !== target.tab || !isRowWord(t.column)) continue;
        if (!isBefore(by.first, t.newest.place) || !didSomethingTo(t, later, t, later)) continue;
        if (isOnLine(grid, t, later, found.row) !== "no") return { reworded: t.newest };
      }
    }
    return found;
  };

  /**
   * Whether a change's cell is on this Cash line, by where its own line is now. Maybe, when that can't be told and all the
   * log has of its line's words is as this line shows them.
   */
  const isOnLine = (
    grid: Grid,
    t: LogTarget & { kind: "cell" },
    by: LogChange,
    row: number,
  ): "yes" | "no" | "maybe" => {
    const shown = cashWordsAt((col) => wordAt(grid, t, row, col));
    const shows = (rowIs: string): boolean => {
      const words = splitRowIs(rowIs);
      return ROW_WORDS.every((name, i) => {
        const left = by.rows.filter((r) => isRowOf(r, { ...t, column: name })).map((r) => r.newExact);
        if (left.length > 0) return left.includes(shown[i]!.exact);
        return words === null || words[i] === scrubBankIds(shown[i]!.text);
      });
    };
    // Asked first, since it rules out nearly every change, and looking for a line reads the whole tab.
    const rowIs = wordsByNow(t).find(shows);
    if (rowIs === undefined) return "no";
    const line = lineByWords(grid, { ...t, rowIs }, by);
    if (typeof line !== "object" || "reworded" in line) return "maybe";
    return line.row === row && !line.putBack ? "yes" : "no";
  };

  /** The changes that gave a line another date, vendor or amount. */
  const corrections = once(() =>
    [...groups.changes.values()].filter((c) =>
      c.targets.some((t) => t.first.kind === "cell" && isRowWord(t.first.column)),
    ),
  );

  /**
   * The words the log has for a change's line, and those the line shows by now when they came from a correction that was
   * undone after the change: then the words the correction replaced are the line's again.
   */
  const wordsByNow = (t: LogTarget & { kind: "cell" }): string[] => {
    const all = [t.first.rowIs];
    // A line can have been corrected more than once: each correction undone gives words to look for the next one by.
    for (const rowIs of all) {
      const words = splitRowIs(rowIs);
      if (words === null) continue;
      for (const c of corrections()) {
        // One undone before the change had left no words of its own for the log to have.
        const undoneAt = c.undoneBy[0]?.place;
        if (!ctx.isTakenBack(c) || (undoneAt && isBefore(undoneAt, t.newest.place))) continue;
        if (!isBefore(c.first, t.newest.place)) continue;
        const before = wordsReplaced(c, t, words);
        if (before !== null && !all.includes(before)) all.push(before);
      }
    }
    return all;
  };

  /**
   * The one Cash line that shows a change's words. Once an undo of the change began, the line shows the words the change
   * gave it or those from before: which one isn't known from the log, since an undo's rows come before its write. So both
   * are looked for, and only one line may show either.
   */
  const lineByWords = (grid: Grid, target: LoggedCell, by: LogChange): CashLineFound => {
    if (isMislogged(by, target)) return "not one";
    const wrote = wordsWritten(by, target.where, target.tab, target.row);
    // Before looking: a line that shows the words now may be another one, which took them since.
    const reworded = rewordedLater(target, wrote, by);
    if (reworded !== null) return { reworded };
    const left = cashLines(grid, target, new Map(wrote.map((t) => [t.column, t.newest.newExact])));
    const before = undoBegan(by) ? wordsBefore(target.rowIs, wrote) : null;
    if (before === null || left === "not one") return left;
    const back = cashLines(grid, target, before);
    if (back === "none" || back === "not one") return back === "none" ? left : back;
    if (left === "none") return { row: back.row, putBack: true };
    // The change left its words as they were.
    return left.row === back.row ? left : "not one";
  };

  /** Why a Cash line can't be told. */
  const cashReason = (
    grid: Grid,
    target: LoggedRow,
    by: LogChange,
    found: Exclude<CashLineFound, { row: number }>,
  ): KeptReason => {
    if (typeof found === "object") return laterChange(found.reworded);
    const wrote = wordsWritten(by, target.where, target.tab, target.row);
    if (found === "not one" || (undoBegan(by) && wordsBefore(target.rowIs, wrote) === null)) {
      return { kind: "row not certain" };
    }
    // A word the change wrote that somebody corrected says more than a row that is gone.
    const written = new Map<string, string | null>(wrote.map((t) => [t.column, t.newest.newExact]));
    const corrected = wrote.some(
      (t) => typeof cashLines(grid, target, new Map(written).set(t.column, null)) === "object",
    );
    return corrected ? { kind: "changed by hand", target: "cell" } : { kind: "row not found" };
  };

  /**
   * `laterRow` for a cell of a Cash line, where a row number says nothing: each later change's line is looked for by its
   * own words, and is this one when both are the same line now. "unsure" when such a change's line can't be told.
   */
  const laterOnLine = (
    change: LogChange,
    target: LogTarget & { kind: "cell" },
    counts: Counts,
  ): LogRow | "unsure" | null => {
    const grid = now.cells(target.where, target.tab);
    const line = grid === null ? "none" : cashLine(grid, { ...target, rowIs: target.first.rowIs }, change);
    if (grid === null || typeof line !== "object" || "reworded" in line) return "unsure";
    let latest: LogRow | null = null;
    let unsure = false;
    for (const by of cashChanges()) {
      if (by.id === change.id) continue;
      for (const t of by.targets) {
        if (t.kind !== "cell" || t.where !== target.where || t.tab !== target.tab || t.column !== target.column)
          continue;
        if (!isBefore(target.newest.place, t.newest.place)) continue;
        const on = isOnLine(grid, t, by, line.row);
        if (on === "no" || !counts(by, t, on === "yes")) continue;
        if (on === "maybe") unsure = true;
        else if (latest === null || isBefore(latest.place, t.newest.place)) latest = t.newest;
      }
    }
    return latest ?? (unsure ? "unsure" : null);
  };

  /** The newest row of a later change `counts` takes that wrote the target: each kind of row found its own way. */
  const laterOf = (change: LogChange, target: LogTarget, counts: Counts): LogRow | "unsure" | null => {
    if (target.kind === "cell" && hasCashLayout(target.tab)) return laterOnLine(change, target, counts);
    if (target.kind === "cell" && goesByName(target.where, target.first.rowIs)) {
      // An undo of this change that broke off isn't one that moved the row's name.
      const others = new Map([...groups.changes].filter(([, c]) => !undoOf(c, change)));
      return laterOfNamed(target, change, others, counts);
    }
    return laterRow(change, target, groups, counts, wordsByNow);
  };

  /**
   * On a tab with a header row, whether a later change's cell is on another row than the target, though the log has the
   * same words for both: two bank lines can be equal. "unsure" when its row can't be told.
   */
  const rowApart = (change: LogChange, target: LogTarget, by: LogChange, theirs: LogTarget): boolean | "unsure" => {
    if (target.kind !== "cell" || theirs.kind !== "cell" || hasCashLayout(target.tab)) return false;
    if (target.first.rowIs === "" || theirs.first.rowIs === "") return false;
    const rowOf = (t: LogTarget & { kind: "cell" }, rowIs: string, own: ReadonlySet<string>) => {
      const grid = now.cells(t.where, t.tab);
      if (grid === null) return null;
      const row = findRow(grid, t.row - 1, rowIs, {
        own,
        left: (r, col) => overlay.cells.get(cellKey(t.where, t.tab, r, col))?.text,
      });
      return typeof row === "number" ? row : null;
    };
    const mine = rowOf(target, target.first.rowIs, ownWords(change, target.where, target.tab, target.row));
    const wrote = ownWords(by, theirs.where, theirs.tab, theirs.row);
    const its = wordsByNow(theirs).map((rowIs) => rowOf(theirs, rowIs, wrote));
    if (mine === null) return "unsure";
    if (its.includes(mine)) {
      // A row that was added has only words the change wrote, so any line at its number would do: this one must show them.
      return theirs.first.kind === "row added" && rowOf(theirs, theirs.first.rowIs, new Set()) !== mine;
    }
    return its.every((row) => row === null) ? "unsure" : true;
  };

  /**
   * Whether a change made after `by` counts as one that stands. Only whole does an undo take it away: one that broke off
   * may have left its values there. The undo of a change older than `by` changed what `by` left; one of a later change, or
   * of `by` itself, only put that back.
   */
  const stillStands = (change: LogChange, by: LogChange): boolean => {
    const undoes = change.rows[0]?.undoes ?? "";
    if (undoes === by.id || ctx.isTakenBack(change)) return false;
    const takenBack = groups.changes.get(undoes);
    return takenBack === undefined || !isBefore(by.first, takenBack.first);
  };

  /**
   * The row of a later change that stands and gave the line `target` names another date, vendor or amount; null when
   * none did. Found by the words it replaced, not by the row number. A later change with no `Row is` counts by the one
   * word it replaced. One made and taken back whole since changes nothing, and neither does the undo that took it back,
   * nor an undo of this change that broke off: `cashLine` looks for the words that one put back.
   */
  const rewordedLater = (
    target: { where: string; tab: string; rowIs: string },
    wrote: readonly (LogTarget & { kind: "cell" })[],
    by: LogChange,
  ): LogRow | null => {
    const words = splitRowIs(target.rowIs);
    if (words === null) return null;
    const own = new Map(wrote.map((t) => [t.column, t.newest.newExact]));
    const before = undoBegan(by) ? wordsBefore(target.rowIs, wrote) : null;
    const replaced = (row: LogRow): boolean => {
      // Left as it was. A masked row has no exact forms to compare.
      if (!row.masked && row.oldExact === row.newExact) return false;
      const exact = own.get(row.column);
      if (exact !== undefined) return row.oldExact === exact || row.oldExact === before?.get(row.column);
      return row.oldValue === words[ROW_WORDS.findIndex((name) => name === row.column)];
    };
    const sameLine = (row: LogRow): boolean => {
      const its = splitRowIs(row.rowIs);
      return its === null || ROW_WORDS.every((name, i) => name === row.column || own.has(name) || its[i] === words[i]);
    };
    const stands = (row: LogRow): boolean => {
      const change = groups.changes.get(row.change);
      return change === undefined || stillStands(change, by);
    };
    return (
      cashRewordings().find(
        (row) =>
          row.where === target.where &&
          row.tab === target.tab &&
          row.change !== by.id &&
          isBefore(by.first, row.place) &&
          replaced(row) &&
          sameLine(row) &&
          stands(row),
      ) ?? null
    );
  };

  const ctx: PlanContext = {
    groups,
    testCopy: now.testCopy,
    inboxes: new Set(now.inboxes),
    folderGone: (id) => saw(`folder ${id} gone`, now.folderGone(id)),
    duplicatesTwice: (yearFolder) => saw(`Duplicates twice in ${yearFolder}`, now.duplicatesTwice(yearFolder)),
    monthFolder: (to) => saw(`month folder ${to}`, now.monthFolder(to)),

    cell(target, by) {
      if (target.where !== "Finance sheet" && target.where !== "Tool spreadsheet") return { kind: "unreadable" };
      const where = target.where;
      const grid = now.cells(where, target.tab);
      const label = `cell ${where} ${target.tab} ${target.row} ${target.column} ${target.rowIs}`;
      if (grid === null) return saw(label, NOT_FOUND);
      // Before the row: columns that moved take the row's words with them.
      const moved = columnsMoved(target.tab, grid);
      if (moved !== null) return saw(label, { kind: "column not found", column: target.column, moved } as const);
      const leftAt = (row: number, col: number) => overlay.cells.get(cellKey(where, target.tab, row, col));
      const seenAt = (row: number, col: number): Seen => {
        const left = leftAt(row, col);
        const info = grid[row]?.[col];
        return left === undefined ? { text: info?.text ?? "", exact: exactNow(info) } : { leftBy: left.leftBy };
      };
      // One way for each kind of row: a Cash line by its words, a row of the tool spreadsheet by its name, and any other
      // by its number and its words.
      const rowNow = (): number | { row: number; putBack?: true } | KeptReason => {
        if (hasCashLayout(target.tab)) {
          const line = cashLine(grid, target, by);
          return typeof line === "object" && "row" in line ? line : cashReason(grid, target, by, line);
        }
        if (goesByName(where, target.rowIs)) {
          return namedRow(grid, target, by, (row, col) => leftAt(row, col)?.exact ?? exactNow(grid[row]?.[col]), {
            changes: groups.changes,
            undone: overlay.changes,
            reason: laterChange,
          });
        }
        return findRow(grid, target.row - 1, target.rowIs, {
          own: ownWords(by, where, target.tab, target.row),
          left: (row, col) => leftAt(row, col)?.text,
        });
      };
      const found = rowNow();
      if (typeof found === "object" && "kind" in found) return saw(label, found);
      const row = typeof found === "number" ? found : found.row;
      const cash =
        typeof found === "number"
          ? {}
          : { lineShows: cashWordsAt((c) => seenAt(row, c)), ...(found.putBack && { putBack: found.putBack }) };
      const col = findColumn(target.tab, grid, row, target.column);
      if (col === null) return saw(label, { kind: "column not found", column: target.column } as const);
      const left = leftAt(row, col);
      if (left !== undefined) {
        const { exact, text, leftBy } = left;
        return { where, tab: target.tab, row, col, exact, text, seen: { leftBy }, ...cash };
      }
      const info = grid[row]?.[col];
      const exact = exactNow(info);
      const text = info?.text ?? "";
      return saw(label, { where, tab: target.tab, row, col, exact, text, seen: { text, exact }, ...cash });
    },

    file(id) {
      const read = now.file(id);
      const moved = overlay.folders.get(id);
      const props = [...overlay.properties].filter(([k]) => k.startsWith(`${id}\u0000`));
      saw(`file ${id}`, read);
      if (read === null || (moved === undefined && props.length === 0)) return read;
      const properties = { ...read.properties };
      for (const [k, v] of props) properties[k.slice(id.length + 1)] = v;
      return { ...read, folder: moved ?? read.folder, properties };
    },

    labels(messageId) {
      const left = overlay.labels.get(messageId);
      if (left !== undefined) return left;
      const read = saw(`labels ${messageId}`, now.labels(messageId));
      if (read !== null) overlay.labels.set(messageId, [...read]);
      return read;
    },

    labelId(name) {
      return saw(`label ${name}`, now.labelId(name));
    },

    changed(change, target) {
      // An undo of this change that broke off isn't why: what it put back would show the old value.
      const row = laterOf(change, target, (c) => !undoOf(c, change));
      if (row === "unsure") return { kind: "changed since" };
      if (row !== null) return laterChange(row);
      const kind = target.kind === "cell" ? "cell" : target.kind;
      return { kind: "changed by hand", target: kind };
    },

    takenSince(change, target) {
      const doubtful = new Set<LogRow>();
      const took: Counts = (by, theirs, sure) => {
        if (!stillStands(by, change) || !didSomethingTo(target, change, theirs, by)) return false;
        const apart = sure ? rowApart(change, target, by, theirs) : false;
        if (apart === true) return false;
        if (apart === "unsure") doubtful.add(theirs.newest);
        // With another value there now, what the later change did is gone, or never landed: a write is logged before it is
        // made.
        return leftTheSame(target, theirs);
      };
      const row = laterOf(change, target, took);
      const why = (): KeptReason => {
        if (row === null || row === "unsure") return { kind: "changed since" };
        // Equal bank lines, one of which it was.
        return doubtful.has(row) ? { kind: "row not certain" } : laterChange(row);
      };
      const reason = row === null ? null : why();
      return saw(`taken ${change.id} ${target.kind} ${target.key}`, reason);
    },

    lineCleared(change, target) {
      if (target.kind !== "cell" || !hasCashLayout(target.tab) || change.undoneBy.length === 0) return false;
      const { where, tab, first, newest } = target;
      const grid = now.cells(where, tab);
      if (grid === null || columnsMoved(tab, grid) !== null) return false;
      const at = { ...target, rowIs: first.rowIs };
      const blank = wordsBefore(first.rowIs, wordsWritten(change, where, tab, target.row)) === null;
      const cleared = blank && cashLine(grid, at, change) === "none" && wasPutBack(change, target);
      // Somebody typed the line again, in other words, and gave it the same receipt.
      const shows = (cells: readonly CellInfo[]) => cells.some((c) => exactNow(c) === newest.newExact);
      const again = /^(chip|link):/.test(newest.newExact) && grid.some(shows);
      return saw(`cleared ${change.id} ${target.key}`, cleared && !again);
    },

    isTakenBack: (change) => change.undoneWhole || overlay.changes.has(change.id),
  };
  return ctx;
}

type Grid = readonly (readonly CellInfo[])[];

/** A row as the log has it: its tab, its number then, and its words. */
type LoggedRow = { where: string; tab: string; row: number; rowIs: string };
/** One of its cells. */
type LoggedCell = LoggedRow & { column: string };

const isRowWord = (column: string): boolean => (ROW_WORDS as readonly string[]).includes(column);

/** Whether a row of the log is about this cell, by its number then. Only within one change. */
function isRowOf(row: LogRow, cell: { where: string; tab: string; row: number; column: string }): boolean {
  return row.row === cell.row && row.column === cell.column && row.tab === cell.tab && row.where === cell.where;
}

/**
 * Whether a change's rows for a Cash cell don't say which line it wrote, since a person added or removed a line above
 * while it did. Between two of its writes, two lines had one number: its rows under that number have two `Row is`, and
 * the change's own writes don't account for it. Between a write and its read-back, a neighbour's date, vendor or amount
 * was logged as what landed.
 */
function isMislogged(change: LogChange, line: LoggedRow): boolean {
  const rows = change.rows.filter((r) => isRowOf(r, { ...line, column: r.column }));
  if (rows.some((r) => r.why === LANDED_DIFFERENTLY && isRowWord(r.column))) return true;
  let named = rows[0]?.rowIs ?? "";
  // What the line shows after each write: null for a number, which shows in the sheet's own format.
  let words: (string | null)[] = splitRowIs(named) ?? [];
  for (const r of rows) {
    if (r.rowIs !== named) {
      const its = splitRowIs(r.rowIs);
      if (its === null || !its.every((word, i) => words[i] === null || words[i] === word)) return true;
      [named, words] = [r.rowIs, its];
    }
    const i = ROW_WORDS.findIndex((name) => name === r.column);
    if (i >= 0) words[i] = r.newExact.startsWith("number:") ? null : r.newValue;
  }
  return false;
}

/**
 * A line's words before a correction, when the correction gave it the ones it has: null when it was to another line. Its
 * undo logged them as they showed, where the correction itself logged a number as it was sent.
 */
function wordsReplaced(
  by: LogChange,
  { where, tab }: { where: string; tab: string },
  words: readonly string[],
): string | null {
  const cells = by.targets.flatMap((t) => (t.kind === "cell" && t.where === where && t.tab === tab ? [t] : []));
  for (const row of new Set(cells.map((t) => t.row))) {
    const wrote = cells.filter((t) => t.row === row);
    const its = splitRowIs(wrote[0]!.first.rowIs);
    const before = ROW_WORDS.map((name, i) => {
      const own = wrote.find((t) => t.column === name);
      if (own === undefined) return its === null || its[i] === words[i] ? words[i]! : null;
      const shown = by.undoneBy.filter((r) => r.kind === "cell" && r.tab === tab && r.column === name);
      const gave = [own.newest.newValue, ...shown.map((r) => r.oldValue)];
      return gave.includes(words[i]!) ? own.first.oldValue : null;
    });
    if (before.every((word) => word !== null)) return before.join(WORD_SEPARATOR);
  }
  return null;
}

/** Works a value out on first use, and keeps it. */
function once<T>(make: () => T): () => T {
  let made: { value: T } | null = null;
  return () => (made ??= { value: make() }).value;
}

/** The one line a change wrote, or none, or more than one that could be it, or the later change that reworded it. */
type CashLineFound = { row: number; putBack?: true } | { reworded: LogRow } | "none" | "not one";

/**
 * The exact forms the words a change wrote on its Cash line had before it, by column. Null when the line then had no
 * date, vendor or amount, as a line the change made: nothing tells one blank line from another.
 */
function wordsBefore(
  rowIs: string,
  wrote: readonly (LogTarget & { kind: "cell" })[],
): ReadonlyMap<string, string> | null {
  const before = new Map(wrote.map((t) => [t.column, t.first.oldExact]));
  const words = splitRowIs(rowIs) ?? [];
  const isBlank = ROW_WORDS.every((name, i) => (before.has(name) ? before.get(name) === "empty" : !words[i]));
  return isBlank ? null : before;
}

/**
 * Whether an undo that broke off had put this target back: it logs each write just before it makes it, and stops at the
 * first that fails, so a row of a later write says that this one was made. If the target shows what the change left there
 * all the same, a person put it there again. One tab's cells are one write. A Cash line may have had other words and
 * another number when the undo logged it, so there the tab and the column say enough: its cells went back all or none.
 */
function wasPutBack(change: LogChange, target: LogTarget): boolean {
  const write = (row: LogRow): string =>
    row.kind === "cell" ? ["cell", row.where, row.tab].join("\u0000") : [row.kind, targetOf(row)?.key].join("\u0000");
  const isIt = (row: LogRow): boolean =>
    target.kind === "cell" && hasCashLayout(target.tab)
      ? row.kind === "cell" && row.where === target.where && row.tab === target.tab && row.column === target.column
      : isSameTarget(change, target, undefined, row);
  return change.undoneBy.some(
    (row, i) =>
      isIt(row) &&
      change.undoneBy.slice(i + 1).some((later) => later.change === row.change && write(later) !== write(row)),
  );
}

/** Whether a change is an undo of `of`: every row an undo logs names the change it takes back. */
function undoOf(change: LogChange, of: LogChange): boolean {
  return change.rows.some((r) => r.undoes === of.id);
}

/** The tool spreadsheet's tabs have no words for a row (`Row is`), so there it goes by its name (row-names.ts). */
function goesByName(where: string, rowIs: string): boolean {
  return where === "Tool spreadsheet" && rowIs === "";
}

/** Which later writes to a target count: `sure` when the cell is known to be this one, and not only able to be. */
type Counts = (by: LogChange, theirs: LogTarget, sure: boolean) => boolean;

/**
 * The newest row of another Change, after the target's own, that wrote the same target and that `counts` takes.
 * `wordsByNow` gives the words its line may show by now.
 */
function laterRow(
  change: LogChange,
  target: LogTarget,
  groups: LogGroups,
  counts: Counts,
  wordsByNow: (t: LogTarget & { kind: "cell" }) => string[],
): LogRow | null {
  let latest: LogRow | null = null;
  for (const by of groups.changes.values()) {
    if (by.id === change.id) continue;
    for (const t of by.targets) {
      if (t.kind !== target.kind || !isBefore(latest?.place ?? target.newest.place, t.newest.place)) continue;
      if (t.kind === "cell" && target.kind === "cell" && (t.column !== target.column || t.tab !== target.tab)) continue;
      const { rowIs } = target.first;
      const same =
        isSameTarget(change, target, by, t.first) ||
        isSameTarget(change, target, by, t.newest) ||
        (t.kind === "cell" && rowIs !== "" && wordsByNow(t).includes(rowIs));
      if (same && counts(by, t, true)) latest = t.newest;
    }
  }
  return latest;
}

/**
 * Whether a later row is about the target. A cell goes by its row's words when both rows have them, since a line moves
 * when rows are added above it and another then has its number. By the number too where either change wrote one of those
 * words itself: the words then differ for one line.
 */
function isSameTarget(change: LogChange, target: LogTarget, by: LogChange | undefined, row: LogRow): boolean {
  const t = targetOf(row);
  if (t === null || t.kind !== target.kind) return false;
  if (t.kind !== "cell" || target.kind !== "cell") return t.key === target.key;
  if (t.where !== target.where || t.tab !== target.tab || t.column !== target.column) return false;
  if (row.rowIs !== "" && row.rowIs === target.first.rowIs) return true;
  const wroteWords = (c: LogChange | undefined, at: number): boolean =>
    c !== undefined && ownWords(c, target.where, target.tab, at).size > 0;
  const byNumber =
    row.rowIs === "" || target.first.rowIs === "" || wroteWords(change, target.row) || wroteWords(by, t.row);
  return byNumber && t.row === target.row;
}

/** A cell's exact form as the log keeps it; "" when the form can't hold it. */
export function exactNow(info: CellInfo | undefined): string {
  const { chipUris, links } = info ?? EMPTY_CELL;
  // The form names one: a second chip, or a second link, is something a person put there.
  if (chipUris.length > 1 || (chipUris.length === 0 && links.length > 1)) return "";
  const exact = exactOf(info ?? EMPTY_CELL);
  return exact === null ? "" : formatExact(exact);
}

/** How a row's words are compared: words the change wrote itself, and what this undo's earlier steps leave. */
interface RowWordsNow {
  /** The row's words the change wrote on that row itself. */
  own: ReadonlySet<string>;
  /** The text an earlier step of this undo leaves in a cell: undefined if none wrote it, null if it can't be known. */
  left(row: number, col: number): string | null | undefined;
}

/** The cells of the row's words the change wrote itself on its logged row. */
function wordsWritten(change: LogChange, where: string, tab: string, row: number): (LogTarget & { kind: "cell" })[] {
  const words = new Set<string>(ROW_WORDS);
  return change.targets.flatMap((t) =>
    t.kind === "cell" && t.where === where && t.tab === tab && t.row === row && words.has(t.column) ? [t] : [],
  );
}

/** The columns of the row's words the change wrote itself on its logged row. */
function ownWords(change: LogChange, where: string, tab: string, row: number): Set<string> {
  return new Set(wordsWritten(change, where, tab, row).map((t) => t.column));
}

const NOT_FOUND = { kind: "row not found" } as const;

/**
 * The row's index now, on a tab with a header row: at its logged place if its Row is still matches there, else the one
 * row that matches. A Cash line is found by `findCashRow`. Where the log left a number out, two rows that differ in it
 * can both match, and either may stand at the logged place after a sort: then nothing says which one was logged, so
 * neither is picked.
 */
function findRow(
  grid: readonly (readonly CellInfo[])[],
  logged: number,
  rowIs: string,
  now: RowWordsNow,
): number | Extract<KeptReason, { kind: "row not found" | "row unclear" }> {
  if (rowIs === "") return logged >= 0 ? logged : NOT_FOUND;
  const matched = matchedWords(grid, rowIs, now);
  if (matched === null) return NOT_FOUND;
  const here = matched(logged);
  // With nothing left out, every row that matches shows the same words.
  if (here !== null && !rowIs.includes(LEFT_OUT)) return logged;
  const matches = grid.flatMap((_, row) => {
    const words = matched(row);
    return words === null ? [] : [{ row, words }];
  });
  const first = here ?? matches[0]?.words;
  if (first === undefined) return NOT_FOUND;
  if (matches.some(({ words }) => differ(words, first))) return { kind: "row unclear" };
  if (here !== null) return logged;
  return matches.length === 1 ? matches[0]!.row : NOT_FOUND;
}

/** A row's words as they were compared with the log's: null for one that wasn't. */
type ComparedWords = readonly (string | null)[];

/** Whether two rows differ in a word that was compared on both. */
function differ(a: ComparedWords, b: ComparedWords): boolean {
  return a.some((word, i) => word !== null && b[i] !== null && word !== b[i]);
}

/**
 * A row's words when it shows those `rowIs` logged (`<Date> · <Vendor> · <Amount>`, as the write path logs them), else
 * null; null in place of the check without those headers. Each word is compared as the log keeps it, scrubbed of bank
 * identifiers, and as this undo's earlier steps leave it (Undo Last Run). Two words aren't compared:
 * - one the change wrote itself, since the write path logs `Row is` before one write (`writeCells`) and after another
 *   (`batchUpdate`); the change's own cell check covers its value;
 * - one an earlier step leaves in a form whose text can't be known, such as a number before the sheet formats it.
 */
function matchedWords(
  grid: readonly (readonly CellInfo[])[],
  rowIs: string,
  now: RowWordsNow,
): ((row: number) => ComparedWords | null) | null {
  let header;
  try {
    header = findHeader(
      grid.map((r) => r.map((c) => c.text)),
      [...ROW_WORDS],
    );
  } catch {
    return null;
  }
  const logged = splitRowIs(rowIs);
  return (row) => {
    if (row <= header.rowIndex || row >= grid.length) return null;
    const shown = ROW_WORDS.map((name) => {
      const col = header.columns[name]!;
      const left = now.left(row, col);
      return { name, word: left === undefined ? (grid[row]?.[col]?.text ?? "") : left };
    });
    if (logged === null) {
      const whole = shown.map((s) => s.word ?? "").join(WORD_SEPARATOR);
      return loggedAs(whole, rowIs) ? [whole] : null;
    }
    const words = shown.map(({ name, word }) => (now.own.has(name) ? null : word));
    return words.every((word, i) => word === null || loggedAs(word, logged[i]!)) ? words : null;
  };
}

/** What the scrub puts in the place of what it leaves out. */
const LEFT_OUT = "…";

/**
 * Whether the log keeps the text as `logged`: scrubbed as now, or by an older version, whose scrub may have left in
 * all or part of what this one takes out. What it left in must then be in the text too, or a row that differs in that
 * number would do.
 */
function loggedAs(text: string, logged: string): boolean {
  const clean = scrubBankIds(text);
  return clean === logged || (standsFor(logged, text) && standsFor(clean, logged));
}

/** Whether `logged` is the text with something left out at each "…", and nothing else changed. */
function standsFor(logged: string, text: string): boolean {
  const [start = "", ...parts] = logged.split(LEFT_OUT);
  const end = parts.pop();
  if (end === undefined) return text === logged;
  let at = text.startsWith(start) ? start.length : -1;
  for (const part of parts) {
    if (at < 0) return false;
    const found = text.indexOf(part, at + 1);
    at = found < 0 ? -1 : found + part.length;
  }
  return at >= 0 && text.endsWith(end) && text.length - end.length > at;
}
