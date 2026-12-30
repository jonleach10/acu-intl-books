// Planning an undo. Pure: it takes the Changes to undo, as the log reader grouped them, and what is
// there now, which the caller read first (`undoReads` says what), and writes nothing. A run carries out the plan
// through the one write path, whose two calls for undo mark each change taken back, and log a kept row for each kept
// change; this module knows nothing of either.
//
// - Whole or kept whole: if any part of a change changed since, the whole change is kept, with one reason.
//   A row undo leaves as it is (a folder made, a label made, an item line added) doesn't keep its change.
// - A single action's changes are undone together. While its first change stands and is kept, so are the rest. When only
//   a later one is kept, the others are undone. The first is undone last, so an undo that stops can be done again.
//   An action whose changes don't hang on one another is named by the caller (`oneByOne`): each of its changes is kept or
//   undone for itself.
// - A change that is undone already is kept, but for one whose undo broke off: the log has a row for each change that is
//   back whole, and this one has none. What it still has to put back is planned, as long as every part of it is as the
//   change left it or back already. If not, the rest is kept, with the reason.
// - A filing whose scan Google didn't move is undone by what landed: with the move a later run made in its place, or with
//   none while the scan is in the inbox (later-moves.ts). That move alone is kept while the receipt is on its line.
// - A set-aside whose item Google didn't close is undone by what landed too: with the closing a second click or a run made
//   in its place, or with none while the item is open (later-closings.ts). That closing alone can be undone as any change.
// - A cell's row is found by its words (its Row is), and in the tool spreadsheet, whose tabs have none, by its name
//   (row-names.ts), never by its number. When it can't be told for sure, the change is kept, and so is one that wrote two
//   rows which are found as one now. A Cash line with no Row is can't be told either. Only another row of the finance
//   sheet with no Row is goes by its number still. Whether a later change wrote the same cell is asked the same three
//   ways (`laterOf`). Whether the row may be another bank line's with the same words, equal-lines.ts says.
// - Several changes, one target (Undo Last Run): changes are undone newest first, and a target an earlier step of
//   this undo wrote is checked against what that step leaves, not against what was read. A cell step's `seen` then
//   names that step, and the run reads the cell back after it, as the write path's `wrote` map does. A row's words
//   (its Row is) are checked the same way, so an older change finds a row a newer one re-dated.
// - The digest is a hash of every input the plan read, in the order it read them, and of the changes' log rows. The order
//   Google gives a file's properties or an email's labels in isn't part of it, since that differs from one read to the
//   next. It goes to the preview and comes back with the confirm; a confirm with another digest writes nothing.

import { createHash } from "node:crypto";
import { scrubBankIds } from "../bank-ids";
import { lastFilledRow } from "../cash-book/add-line";
import { CASH_BALANCE, CASH_COLUMN_NAMES, CASH_RECEIPT, hasCashLayout } from "../cash-book/layout";
import { exactOf, formatExact } from "../log/format";
import {
  folderId,
  isBefore,
  itemId,
  type LogChange,
  type LogGroups,
  type LogRow,
  type LogTarget,
  targetOf,
} from "../log/read";
import { type CellInfo, type CellValue, EMPTY_CELL, findHeader, holdsNothing } from "../sheet-cells";
import { columnsMoved, findColumn } from "../write-path/columns";
import { cashWordsAt, findCashRow, ROW_WORDS, splitRowIs, WORD_SEPARATOR, type WordNow } from "../write-path/row-words";
import { LANDED_DIFFERENTLY } from "../write-path/run";
import {
  didSomethingTo,
  handlerFor,
  isBalanceAdded,
  isFiling,
  isItemCell,
  isItemLineAdded,
  isNoteOnMasked,
  ITEM_LINE,
  leftTheSame,
  recordMadeIn,
  pointsAt,
  rowsPointingAt,
  type UndoUnit,
} from "./handlers";
import { becameOf, givesBalance, linesAddedBy, mayBeCleared, withoutNeverIn } from "./cash-lines";
import { EqualLines } from "./equal-lines";
import { closingLanded } from "./later-closings";
import { LaterMoves, pagesMovedLater, unloggedMoves } from "./later-moves";
import { laterOfNamed, namedRow } from "./row-names";

/** A Drive file or folder as it is now. */
export interface DriveNow {
  /** The folder it's in (`parentOf`). */
  folder: string;
  name: string;
  /** Its public properties: a key it doesn't hold is missing. */
  properties: Readonly<Record<string, string>>;
  /** The combined file it is a page of, when a filing's move put it in a month's folder. */
  mergedInto?: string;
}

/** What is there now, as the caller read it for `undoReads`. Null: not there, or not read. */
export interface UndoNow {
  /** A tab's cells, header and all, by Where (`Finance sheet` or `Tool spreadsheet`) and the tab's name. */
  cells(where: string, tab: string): readonly (readonly CellInfo[])[] | null;
  /**
   * The finished year a finance sheet's tab is of, which is why its cells weren't read; null for any other tab. `month`,
   * "March 2025": what to open for changes first, when that can be done.
   */
  finishedYear?(tab: string): { year: number; month: string | null } | null;
  /** The month and Cash tabs of every open finance sheet, all of them read; missing when `everyLine` didn't ask for them. */
  lineTabs?: readonly string[];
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
  /** The month and Cash tabs of every open finance sheet too: a form that stopped at its line may be on any of them now. */
  everyLine: boolean;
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
  /** Nothing to write: the change was to move the file, and it is in the folder it was in, `<path> [<id>]`. It is told. */
  | { kind: "file stays"; change: string; fileId: string; folder: string; name: string }
  /** Nothing to write: the change was to close the item on this line, and it is open. `cells` name the line and close it. */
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
  /** The row is in a finished year's finance sheet, which nothing writes to. */
  | { kind: "year finished"; year: number; month: string | null }
  /** It opened or closed a month of a finished year. */
  | { kind: "month opened" }
  /** A line whose words don't name one: other lines share them, or the log has none for a Cash line. */
  | { kind: "row not certain" }
  /** Two rows show what the log kept, and differ in what it left out. */
  | { kind: "row unclear" }
  /** Two bank lines share all their words, and nothing sure says which of them the change wrote (equal-lines.ts). */
  | { kind: "rows alike" }
  /** On a tab whose rows the log has no words for: its name isn't all in the log, or not one row shows it now. */
  | { kind: "row not named"; tab: string; why: "not in the log" | "gone" | "more than one" | "name moved" }
  /** Two rows the change wrote are found as one row now, so undo can't tell whose value is whose. */
  | { kind: "same row twice"; where: CellNow["where"]; tab: string }
  /** The balances below a Cash line count from it. `last` has the words of the tab's last line, as `Row is` has them. */
  | { kind: "lines below"; tab: string; last: string }
  /** A new Cash line that may be one a person typed: the app stopped once it had logged it, or its clearing. */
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
  /** `line`: the row that has it, as the log says it. */
  | { kind: "file in use"; line: Pick<LogRow, "rowIs" | "tab"> }
  /** The log gave another row a chip or a hyperlink to the file, and that row can't be found now to check it no longer does. */
  | { kind: "file maybe in use" }
  /** It only moved the scan of a receipt that an earlier filing put on its line: undoing that filing takes both back. */
  | { kind: "move of a filing"; filing: LogChange }
  | { kind: "unreadable" }
  /** A later change of a single action whose first change stands and is kept. */
  | { kind: "part of a kept change"; first: LogChange }
  | { kind: "no handler"; rowKind: string };

/**
 * Scans of an undone filing that stay in the month's folder, since a later change of its own put them there and the filing
 * has no row for that. Undo writes nothing for it: it is told, with how to move them back.
 */
export interface LeftInMonth {
  /** The filing's Change. */
  change: string;
  names: string[];
  /** The later change. */
  movedBy: LogChange;
  /** The folder they are in and the one they came from, `<path> [<id>]`. */
  folder: string;
  from: string;
  /** Whether undoing the later change moves them back once the filing is undone, as things stand. */
  canMoveBack: boolean;
}

export interface UndoPlan {
  /** Every step, newest change first. A `leftBy` names an index here. */
  steps: UndoStep[];
  /** The changes it undoes, in the order it undoes them. */
  undo: LogChange[];
  kept: { change: LogChange; reason: KeptReason }[];
  /** Changes with nothing to undo: only rows undo leaves as they are, or cells left as they were found. */
  untouched: LogChange[];
  /** What the undo doesn't move back, and the admin has to know of. */
  leftInMonth: LeftInMonth[];
  /**
   * IDs of undone changes on equal lines that nothing tells apart. It doesn't matter which line is whose only as long as
   * each group is undone whole, so none is split between two steps of a run, or undone in part.
   */
  together: (readonly string[])[];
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
  const whole = wholeActions(changes, groups);
  const everyLine = whole.some((c) => !c.undoneWhole && formStoppedAtLine(c) !== null);
  const reads: UndoReads = { tabs: [], everyLine, files: [], folders: [], uploadsIn: [], messages: [], labelNames: [] };
  const add = <K extends Exclude<keyof UndoReads, "everyLine">>(key: K, item: UndoReads[K][number], id: string) => {
    const list = reads[key] as UndoReads[K][number][];
    if (!seen.has(`${key}\u0000${id}`)) {
      seen.add(`${key}\u0000${id}`);
      list.push(item);
    }
  };
  const seen = new Set<string>();
  const addUnitsOf = (change: LogChange): void => {
    for (const unit of unitsOf(change)) {
      const more = unit.handler.reads?.(unit, groups);
      for (const t of more?.tabs ?? []) add("tabs", t, `${t.where}\u0000${t.tab}`);
      for (const f of more?.files ?? []) add("files", f, f);
      for (const f of more?.folders ?? []) add("folders", f, f);
      for (const f of more?.uploadsIn ?? []) add("uploadsIn", f, f);
      for (const m of more?.messages ?? []) add("messages", m, m);
      for (const n of more?.labelNames ?? []) add("labelNames", n, n);
    }
  };
  for (const change of whole) {
    addUnitsOf(change);
    // Whether the later change could be undone afterwards is asked too.
    for (const by of new Set(unloggedMoves(change, groups).map((m) => m.row.change))) {
      addUnitsOf(groups.changes.get(by)!);
    }
    // They came out of the folder its own scans did, which is read already.
    for (const { row } of pagesMovedLater(change, groups)) {
      const page = itemId(row.what)!;
      add("files", page, page);
      for (const t of rowsPointingAt(change, page, groups)) add("tabs", t, `${t.where}\u0000${t.tab}`);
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
 * kept whole. One change of a single action brings in the rest of it. `oneByOne`: the Run IDs of single actions whose first
 * change isn't what the others rest on, so that one kept change keeps no other.
 */
export function planUndo(
  changes: readonly LogChange[],
  groups: LogGroups,
  now: UndoNow,
  oneByOne: ReadonlySet<string> = new Set(),
): UndoPlan {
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
  // plan is made again without that action, since the older changes then find what it left. The same goes for changes that
  // were given equal lines together, once one of them is kept. Each time holds one more action or change at least, so it
  // ends.
  const firsts = new Set(
    groups.runs.flatMap((r) =>
      r.kind === "single action" && r.changes.length > 1 && !oneByOne.has(r.id) ? [r.changes[0]!.id] : [],
    ),
  );
  const held = new Map<string, HeldAction>();
  const apart = new Set<string>();
  for (;;) {
    const plan = planOnce(whole, groups, now, held, apart, saw);
    const more = plan.kept.filter(
      ({ change, reason }) => firsts.has(change.id) && !held.has(change.run) && !isBackOrUndo(reason),
    );
    const undone = new Set(plan.undo.map((c) => c.id));
    const broken = plan.together.filter((ids) => ids.some((id) => !undone.has(id)));
    if (more.length === 0 && broken.length === 0) {
      return { ...plan, digest: createHash("sha256").update(JSON.stringify(inputs, keysInOrder)).digest("hex") };
    }
    for (const { change, reason } of more) held.set(change.run, { first: change, reason });
    for (const ids of broken) for (const id of ids) apart.add(id);
  }
}

/** For `JSON.stringify`: Drive gives a file's properties in another order at each request, and that is no change. */
function keysInOrder(_: string, value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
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
  apart: ReadonlySet<string>,
  saw: <T>(what: string, value: T) => T,
): Omit<UndoPlan, "digest"> {
  const overlay = new Overlay();
  const mayGoTogether = changes.filter((c) => c.undoneBy.length === 0 && !held.has(c.run) && !apart.has(c.id));
  const equalLines = new EqualLines(
    groups,
    (change) => change.undoneWhole || overlay.changes.has(change.id),
    new Set(mayGoTogether.map((c) => c.id)),
  );
  const ctx = context(groups, now, overlay, saw, equalLines);
  const laterMoves = new LaterMoves(groups, ctx.file, ctx.isTakenBack);
  /** Whether any cell of a finance sheet's tab shows the file, by a link of any form; a tab that wasn't read may. */
  const showsFile = (tab: string, id: string): boolean => {
    const shows = (c: CellInfo): boolean => [...c.chipUris, ...c.links].some((uri) => uri.includes(id));
    return saw(`${id} on ${tab}`, now.cells("Finance sheet", tab)?.some((row) => row.some(shows)) ?? true);
  };
  const plan: ReturnType<typeof planOnce> = {
    ...{ steps: [], undo: [], kept: [], untouched: [] },
    ...{ leftInMonth: [], together: [] },
  };
  for (const change of changes) {
    const planned = planChange(change, ctx, held.get(change.run), {
      laterMoves,
      leftOver: isLeftOver(change, now.lineTabs ?? [], showsFile),
    });
    const addsLine = planned.kind === "steps" && change.targets.some(isBalanceAdded);
    const below = addsLine ? linesBelow(planned.steps, now, overlay, saw) : null;
    const outcome: UnitOutcome = below === null ? planned : { kind: "kept", reason: below };
    if (outcome.kind === "kept") {
      plan.kept.push({ change, reason: outcome.reason });
      if (outcome.reason.kind === "rows alike") overlay.keptAlike.push(change);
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
  // Before what is left is looked for: that plans later changes, which this undo doesn't make.
  const together = joined(equalLines.together);
  return { ...plan, together, leftInMonth: plan.undo.flatMap((c) => leftInMonth(c, ctx, now, laterMoves)) };
}

/**
 * The scans that undoing this filing leaves in the month's folder, by the later change that put them there. Asked once all
 * steps are planned, so that one this undo moves isn't among them, nor one that another line shows by then.
 */
function leftInMonth(filing: LogChange, ctx: PlanContext, now: UndoNow, laterMoves: LaterMoves): LeftInMonth[] {
  const left = new Map<string, LeftInMonth>();
  for (const { row, combined } of unloggedMoves(filing, ctx.groups)) {
    const [fileId, movedBy] = [itemId(row.what)!, ctx.groups.changes.get(row.change)!];
    // Most files a run moved into the folder are another receipt's, and no input of this plan.
    if (combined !== null && now.file(fileId)?.mergedInto !== combined) continue;
    const file = ctx.file(fileId);
    if (file === null || file.folder !== folderId(row.to) || ctx.isTakenBack(movedBy)) continue;
    if (!ctx.monthFolder(row.to)) continue;
    const back = planChange(movedBy, ctx, undefined, { laterMoves, leftOver: false });
    if (back.kind === "kept" && back.reason.kind === "file in use") continue;
    const known = left.get(movedBy.id);
    if (known !== undefined) known.names.push(file.name);
    else
      left.set(movedBy.id, {
        ...{ change: filing.id, names: [file.name], movedBy, folder: row.to, from: row.from },
        canMoveBack: back.kind === "steps" && back.steps.some((s) => s.kind === "move file" && s.fileId === fileId),
      });
  }
  return [...left.values()];
}

/** Groups with a change in common are one. */
function joined(groups: readonly ReadonlySet<string>[]): string[][] {
  let all: Set<string>[] = [];
  for (const group of groups) {
    const meets = (g: ReadonlySet<string>): boolean => [...g].some((id) => group.has(id));
    const met = all.filter(meets);
    all = [...all.filter((g) => !meets(g)), new Set([...met, group].flatMap((g) => [...g]))];
  }
  return all.map((g) => [...g]);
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
 *
 * `leftOver` when it made a form that its line never got (`isLeftOver`): whatever the line shows, the form goes, and the
 * line's cells go back that still show what the change wrote (`lineStillAsLeft`).
 *
 * A receipt's filing on a Cash tab isn't finished by a second click, so undo takes back what is in of one that stopped
 * (`isOnCashTab`): when its last write shows what was there before, that never landed, and needs nothing.
 */
function planChange(
  logged: LogChange,
  ctx: PlanContext,
  held: HeldAction | undefined,
  { laterMoves, leftOver }: { laterMoves: LaterMoves; leftOver: boolean },
): UnitOutcome {
  const { change: moved, stays } = laterMoves.landed(logged);
  const { change, open } = closingLanded(moved, ctx);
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
  const filing = filingOf(change, ctx, laterMoves);
  if (filing !== null) return { kind: "kept", reason: { kind: "move of a filing", filing } };
  // A Cash line that the log knows never landed is on no tab. One that shows its words is somebody's.
  const isThere = (t: LogTarget | null): boolean => t?.kind !== "cell" || becameOf(change, t) !== "never in";
  const logs = unitsOf(change);
  const units = logs.filter((u) => isThere(u.target));
  // Nor did its record get on that line. When a cell shows it all the same, a person put it there.
  const neverIn = logs.find((u) => !isThere(u.target))?.target;
  if (neverIn?.kind === "cell" && !leftOver && recordMadeIn(change) !== null)
    return { kind: "kept", reason: { kind: "file in use", line: { rowIs: "", tab: neverIn.tab } } };
  // What no state now can change goes first, so a change is kept for what it is before what moved since.
  for (const unit of units) {
    if (unit.mixed)
      return { kind: "kept", reason: { kind: "no handler", rowKind: unit.rows.map((r) => r.kind).join(", ") } };
    const reason = unit.handler.keep?.(unit, ctx);
    if (reason) return { kind: "kept", reason };
  }
  const steps: PlannedStep[] = [];
  const apart = rowsApart(change, ctx);
  const addsLine = units.some((u) => u.target !== null && isBalanceAdded(u.target));
  const onCash = addsLine || isOnCashTab(change);
  if (addsLine && units.some((unit) => isTypedAgain(unit, apart)))
    return { kind: "kept", reason: { kind: "changed by hand", target: "cell" } };
  const unsure = addsLine ? lineUnsure(change, units, apart) : null;
  if (unsure !== null) return { kind: "kept", reason: unsure };
  for (const unit of units) {
    if (leftOver && unit.target?.kind === "cell") continue;
    const outcome = unit.handler.plan(onCash ? asGiven(unit, apart) : unit, apart);
    if (outcome.kind === "kept") {
      const { kind } = outcome.reason;
      const isNowhere = addsLine && (kind === "row not found" || kind === "row not certain");
      const mayNeverHaveLanded = isNowhere || (onCash && unit.target && isLastWrite(change, unit.target));
      if ((undoneBy === undefined && !mayNeverHaveLanded) || !unit.handler.isBack?.(unit, apart)) return outcome;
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
  if (leftOver) {
    const line = lineStillAsLeft(units, apart);
    if (Array.isArray(line)) steps.push(...line);
    // A Cash line the change added goes with its record, or neither does.
    else if (addsLine) {
      const isGone = units.every((u) => u.target?.kind !== "cell" || u.handler.isBack?.(u, apart));
      if (!isGone) return { kind: "kept", reason: line };
    }
  }
  if (steps.length > 0) {
    steps.push(...stays.map((s) => ({ kind: "file stays" as const, ...s })));
    steps.push(...open.map((s) => ({ kind: "item stays open" as const, where: "Tool spreadsheet" as const, ...s })));
  }
  return undoneBy !== undefined && steps.length === 0 ? already(undoneBy) : { kind: "steps", steps };
}

/** The filing that stands, whose line still shows the scan this change only moved for it; null when there is none. */
function filingOf(change: LogChange, ctx: PlanContext, laterMoves: LaterMoves): LogChange | null {
  if (isFiling(change)) return null;
  for (const t of change.targets) {
    if (t.kind !== "file") continue;
    for (const cell of rowsPointingAt(change, t.id, ctx.groups)) {
      const filing = ctx.groups.changes.get(cell.first.change)!;
      if (filing.undoneWhole || !laterMoves.isMoveOf(change, filing, t.id)) continue;
      const now = ctx.cell({ ...cell, rowIs: cell.first.rowIs }, filing);
      if (!("kind" in now) && pointsAt(now.exact, t.id)) return filing;
    }
  }
  return null;
}

/** A row about a cell of a finance sheet. */
const isOnLine = (row: LogRow): boolean => row.kind === "cell" && row.where === "Finance sheet";

/**
 * Why the Cash lines these steps clear can't go yet: each balance counts from the line above, so a line goes only as the
 * tab's last, or with all those below it.
 */
function linesBelow(
  steps: readonly PlannedStep[],
  now: UndoNow,
  overlay: Overlay,
  saw: <T>(what: string, value: T) => T,
): KeptReason | null {
  const clears = steps.flatMap((s) => (s.kind === "cell" && s.value.kind === "clear" ? [s] : []));
  const lines = clears.filter((s) => hasCashLayout(s.tab) && s.column === CASH_BALANCE);
  // The lowest first: of two lines the change added, only what is below both is somebody else's.
  for (const { where, tab, row } of lines.sort((a, b) => b.row - a.row)) {
    const grid = now.cells(where, tab)!;
    const last = lastFilledRow(
      grid,
      (r, c) =>
        clears.some((s) => s.where === where && s.tab === tab && s.row === r && s.col === c) ||
        overlay.cells.get(cellKey(where, tab, r, c))?.exact === "empty",
    );
    const words = cashWordsAt((c) => grid[last]?.[c]?.text ?? "").join(WORD_SEPARATOR);
    // Somebody wrote more on the line itself, or a later change put a receipt there.
    const why: KeptReason = last === row ? { kind: "changed since" } : { kind: "lines below", tab, last: words };
    const reason = saw(`below ${where} ${tab} ${row}`, last < row ? null : why);
    if (reason !== null) return reason;
  }
  return null;
}

/** Whether the change filed a receipt on a Cash line that was there: its receipt column alone, and a file moved or uploaded. */
function isOnCashTab(change: LogChange): boolean {
  const cells = change.targets.flatMap((t) => (t.kind === "cell" && t.where === "Finance sheet" ? [t] : []));
  const hasFile = change.rows.some((r) => r.kind === "file moved" || r.kind === "file uploaded");
  return hasFile && cells.length > 0 && cells.every((t) => hasCashLayout(t.tab) && t.column === CASH_RECEIPT);
}

/** A cell that points at a Drive file, by a chip or a link, in its exact form. */
const isFile = (exact: string): boolean => /^(chip|link):/.test(exact);

/** What says on a Cash line that no receipt belongs to it. */
const isNotNeeded = ({ tab, column, newest }: LogTarget & { kind: "cell" }): boolean =>
  hasCashLayout(tab) && column === CASH_RECEIPT && newest.newExact === "text:N/A";

/**
 * Whether the target is part of the change's last write, which is logged before it is made and so may never have landed: a
 * receipt's chip or link, the scan's move with its details, or an item's cells. Only then may it show what was there before
 * without anybody having put that back.
 */
function isLastWrite(change: LogChange, target: LogTarget): boolean {
  const writeOf = ({ kind, where, tab, column }: LogRow): string =>
    kind !== "cell" ? "file" : [where, tab, where === "Finance sheet" ? column : ""].join("\u0000");
  // The N/A of a new Cash line is a write of its own, one for each tab. Without it the line is no less the change's.
  if (target.kind === "cell" && isNotNeeded(target)) return change.rows.some(givesBalance);
  if (target.kind === "cell" && target.where === "Finance sheet" && !isFile(target.newest.newExact)) return false;
  return writeOf(target.newest) === writeOf(change.rows.at(-1)!);
}

/**
 * Whether a line the change added was cleared by an undo that broke off, and typed again by a person since. An undo writes a
 * tab's cells all or none. So once its log has the Receipt cell and that cell is empty, its write landed, and a line that
 * still shows the change's words is somebody's.
 */
function isTypedAgain({ change, target }: UndoUnit, ctx: PlanContext): boolean {
  if (target?.kind !== "cell" || !hasCashLayout(target.tab) || target.column !== CASH_RECEIPT) return false;
  const wasCleared = change.undoneBy.some(
    (r) => r.kind === "cell" && r.where === target.where && r.tab === target.tab && r.column === CASH_RECEIPT,
  );
  if (!wasCleared) return false;
  const now = ctx.cell({ ...target, rowIs: target.first.rowIs }, change);
  return !("kind" in now) && now.exact === "empty";
}

/**
 * Why a line the change added can't be cleared, though it may show all the change wrote: nothing says that the line there is
 * the change's, and not one a person typed in the same words. Either the app stopped before it knew that the line was in, or
 * an undo of it before it knew that the line was cleared. Null when every line is known, or is gone.
 *
 * After a broken undo, the change's own file on the line tells that it wasn't cleared: its cells go all or none. An `N/A`
 * doesn't, since a person types that too.
 */
function lineUnsure(change: LogChange, units: readonly UndoUnit[], ctx: PlanContext): KeptReason | null {
  for (const at of linesAddedBy(change)) {
    const its = units.filter(
      ({ target: t }) => t?.kind === "cell" && t.where === at.where && t.tab === at.tab && t.row === at.row,
    );
    if (its.length === 0 || its.every((u) => u.handler.isBack?.(u, ctx))) continue;
    if (becameOf(change, at) === "unknown") return { kind: "line unsure", tab: at.tab, since: "added" };
    if (!mayBeCleared(change, at)) continue;
    const showsFile = its.some(({ target: t }) => {
      if (t?.kind !== "cell" || !isFile(t.newest.newExact)) return false;
      const now = ctx.cell({ ...t, rowIs: t.first.rowIs }, change);
      return !("kind" in now) && now.exact === t.newest.newExact;
    });
    if (!showsFile) return { kind: "line unsure", tab: at.tab, since: "undone" };
  }
  return null;
}

/** The unit by the row that says what is in its cell now: the "@" of a dropped chip, when the link in its place never landed. */
function asGiven(unit: UndoUnit, ctx: PlanContext): UndoUnit {
  const { change, target, rows } = unit;
  if (target?.kind !== "cell") return unit;
  const now = ctx.cell({ ...target, rowIs: target.first.rowIs }, change);
  const newest = "kind" in now ? undefined : rows.findLast((r) => r.newExact !== "" && r.newExact === now.exact);
  return newest === undefined ? unit : { ...unit, target: { ...target, newest } };
}

/**
 * The form that the change made, when the log says that it stopped at its line: it wrote nothing after the line's cells, as
 * it does once the line has the form. A write is logged before it is made, so the line may have the form or not. Null for
 * any other change.
 */
function formStoppedAtLine(change: LogChange): string | null {
  const last = change.rows.at(-1);
  return last !== undefined && isOnLine(last) ? recordMadeIn(change) : null;
}

/**
 * Whether the change made a form that its line never got, and that nothing points at. One that any bank line or Cash line
 * shows by now is in use: its line had it after all and a person moved it, or a person put it there. `lineTabs`: the tabs
 * that hold such lines.
 */
function isLeftOver(
  change: LogChange,
  lineTabs: readonly string[],
  showsFile: (tab: string, id: string) => boolean,
): boolean {
  const id = formStoppedAtLine(change);
  if (id === null) return false;
  const tabs = new Set([...change.rows.filter(isOnLine).map((row) => row.tab), ...lineTabs]);
  return ![...tabs].some((tab) => showsFile(tab, id));
}

/**
 * Puts back what a left-over form's change did write on the line: the note, or the "@" of a dropped chip. Each cell only
 * while it shows what the change gave it at some point: what somebody else wrote stays. When another form is on the line by
 * now, as on an equal line with one of its own, the note is that form's, and nothing there is touched: then it gives why. So
 * too for a Cash line, whose cells go all or none.
 */
function lineStillAsLeft(units: readonly UndoUnit[], ctx: PlanContext): PlannedStep[] | KeptReason {
  const steps: PlannedStep[] = [];
  for (const unit of units) {
    const { change, target, rows, handler } = unit;
    if (target?.kind !== "cell") continue;
    const now = ctx.cell({ ...target, rowIs: target.first.rowIs }, change);
    if ("kind" in now) return now;
    if (now.exact === target.first.oldExact) continue;
    const isNote = isNoteOnMasked(change, target) && handler.plan(unit, ctx).kind === "steps";
    const newest = isNote ? target.newest : rows.find((row) => row.newExact !== "" && row.newExact === now.exact);
    if (newest === undefined) {
      if (isOtherForm(now.exact, change, ctx.groups) || hasCashLayout(target.tab)) return { kind: "changed since" };
      continue;
    }
    if (ctx.takenSince(change, target) !== null || wasPutBack(change, target)) return { kind: "changed since" };
    const outcome = handler.plan({ ...unit, target: { ...target, newest } }, ctx);
    if (outcome.kind === "kept") return outcome.reason;
    steps.push(...outcome.steps);
  }
  return steps;
}

/**
 * Whether a cell points at a form that another change put on a line: one it made itself, or, as the command line files one,
 * one it wrote this change's own note for.
 */
function isOtherForm(exact: string, change: LogChange, groups: LogGroups): boolean {
  const isSameNote = (row: LogRow): boolean =>
    isOnLine(row) &&
    change.rows.some((r) => isOnLine(r) && r.column === row.column && r.newExact !== "" && r.newExact === row.newExact);
  return [...groups.changes.values()].some((by) => {
    if (by.id === change.id) return false;
    const made = recordMadeIn(by);
    if (made !== null && pointsAt(exact, made)) return true;
    return by.rows.some((row) => isOnLine(row) && row.newExact === exact) && by.rows.some(isSameNote);
  });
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
  /** The newer changes this undo keeps, since their line may be an equal one. */
  readonly keptAlike: LogChange[] = [];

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
      case "file stays":
      case "item stays open":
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
  equalLines: EqualLines,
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
    [...groups.changes.values()]
      .map(withoutNeverIn)
      .filter((c) => c.targets.some((t) => t.kind === "cell" && hasCashLayout(t.tab))),
  );
  const cashRewordings = once(() =>
    cashChanges()
      .flatMap((c) => c.rows)
      .filter((r) => r.kind === "cell" && hasCashLayout(r.tab) && isRowWord(r.column)),
  );

  /**
   * The one Cash line a change wrote, wherever it is now, or why none can be told. A later change that stands may have
   * given another line these words, while a person removed or reworded this one: then the line that shows them may be
   * that one.
   */
  const cashLine = (grid: Grid, target: LoggedCell, by: LogChange): CashLineFound => {
    const found = lineOf(grid, target, by);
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
    const line = lineOf(grid, { ...t, rowIs }, by);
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

  /**
   * The line by its words, and where two lines share them, by the row number the log has: two withdrawals of one amount in
   * a day are ordinary. Only for a line the change added, or put a receipt on and nothing else, and only while that row
   * shows what the change wrote there: every word of a line it added, or the very file.
   */
  const lineOf = (grid: Grid, target: LoggedCell, by: LogChange): CashLineFound => {
    const found = lineByWords(grid, target, by);
    if (found !== "not one" || isMislogged(by, target)) return found;
    const { where, tab, row } = target;
    const cells = by.targets.filter((t) => t.kind === "cell" && t.where === where && t.tab === tab && t.row === row);
    const wrote = cells.some(isBalanceAdded)
      ? wordsWritten(by, where, tab, row)
      : isOnCashTab(by)
        ? cells.filter((t) => isFile(t.newest.newExact))
        : [];
    const isThere = (t: LogTarget): boolean =>
      t.kind === "cell" &&
      wordAt(grid, target, row - 1, CASH_COLUMN_NAMES.indexOf(t.column)).exact === t.newest.newExact;
    return wrote.length > 0 && wrote.every(isThere) ? { row: row - 1, byNumber: true } : found;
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

  /** The text this undo's earlier steps leave in a tab's cells. */
  const textLeftOn =
    ({ where, tab }: { where: string; tab: string }): RowWordsNow["left"] =>
    (row, col) =>
      overlay.cells.get(cellKey(where, tab, row, col))?.text;

  /** Whether this undo keeps a newer change, for an equal line's sake, that gave a line of the tab other words. */
  const keepsNewWords = ({ where, tab }: { where: string; tab: string }): boolean =>
    overlay.keptAlike.some((c) =>
      c.targets.some((t) => t.kind === "cell" && t.where === where && t.tab === tab && isRowWord(t.column)),
    );

  /** The row a change wrote on a tab with a header row, by its number and words, unless it may be an equal line's. */
  const rowOnTab = (grid: Grid, target: LoggedRow, by: LogChange): number | KeptReason => {
    const { where, tab, rowIs } = target;
    const shown: RowWordsNow = { own: ownWords(by, where, tab, target.row), left: textLeftOn(target) };
    const row = findRow(grid, target.row - 1, rowIs, shown);
    if (rowIs === "" || (typeof row === "object" && row.kind === "row unclear")) return row;
    const rows = rowsShowing(grid, rowIs, shown);
    const [any] = rows;
    if (any === undefined) return row;
    // This change's line may be the one that keeps its new words. One that shows the old ones elsewhere is then another.
    if (row !== target.row - 1 && keepsNewWords(target)) return { kind: "rows alike" };
    const unsure = equalLines.isUnsure(target, typeof row === "number" ? row : null, by, {
      rows,
      allWords: shown.own.size === 0,
      width: Math.max(...grid.map((cells) => cells.length)),
      exact: (r, col) => overlay.cells.get(cellKey(where, tab, r, col))?.exact ?? exactNow(grid[r]?.[col]),
      columnOf: (name) => findColumn(tab, grid, any, name),
    });
    return unsure ? { kind: "rows alike" } : row;
  };

  /**
   * On a tab with a header row, whether a later change's cell is on another row than the target, though the log has the
   * same words for both: two bank lines can be equal. A reason when its row can't be told.
   */
  const rowApart = (change: LogChange, target: LogTarget, by: LogChange, theirs: LogTarget): boolean | KeptReason => {
    if (target.kind !== "cell" || theirs.kind !== "cell" || hasCashLayout(target.tab)) return false;
    if (target.first.rowIs === "" || theirs.first.rowIs === "") return false;
    const isAlike = (row: number | KeptReason): row is KeptReason =>
      typeof row === "object" && row.kind === "rows alike";
    const unsure: KeptReason = { kind: "row not certain" };
    const grid = now.cells(target.where, target.tab);
    if (grid === null) return unsure;
    const mine = rowOnTab(grid, { ...target, rowIs: target.first.rowIs }, change);
    if (typeof mine !== "number") return isAlike(mine) ? mine : unsure;
    // With the old words back, the two could have been one line.
    if (keepsNewWords(target)) return { kind: "rows alike" };
    const wasAdded = theirs.first.kind === "row added";
    const byNumber = (rowIs: string, own: ReadonlySet<string>) =>
      findRow(grid, theirs.row - 1, rowIs, { own, left: textLeftOn(theirs) });
    const wrote = ownWords(by, theirs.where, theirs.tab, theirs.row);
    const its = wordsByNow(theirs).map((rowIs) =>
      wasAdded ? byNumber(rowIs, wrote) : rowOnTab(grid, { ...theirs, rowIs }, by),
    );
    // Its line shows the words of one of these by now, and among equal lines that may be this one.
    const alike = its.find(isAlike);
    if (alike !== undefined) return alike;
    if (its.includes(mine)) {
      // A row that was added has only words the change wrote, so any line at its number would do: this one must show them.
      return wasAdded && byNumber(theirs.first.rowIs, new Set()) !== mine;
    }
    return its.every((row) => typeof row !== "number") ? unsure : true;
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
      if (grid === null) {
        const finished = where === "Finance sheet" ? (now.finishedYear?.(target.tab) ?? null) : null;
        return saw(label, finished === null ? NOT_FOUND : ({ kind: "year finished", ...finished } as const));
      }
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
      const rowNow = (): number | { row: number; putBack?: true; byNumber?: true } | KeptReason => {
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
        return rowOnTab(grid, target, by);
      };
      const found = rowNow();
      if (typeof found === "object" && "kind" in found) return saw(label, found);
      const row = typeof found === "number" ? found : found.row;
      const cash =
        typeof found === "number" || found.byNumber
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
      // The log has a new line's balance as its formula, and the sheet its answer. It follows from the other cells, so all
      // that counts is that it's there.
      const logged = by.targets.find((t) => isBalanceAdded(t) && t.kind === "cell" && isRowOf(t.first, target));
      const isThere = logged !== undefined && !holdsNothing(info ?? EMPTY_CELL);
      const shows = isThere ? logged.first.newExact : exact;
      return saw(label, { where, tab: target.tab, row, col, exact: shows, text, seen: { text, exact }, ...cash });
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
      const read = now.labels(messageId);
      // Nothing says that Gmail keeps them in one order.
      saw(`labels ${messageId}`, read && [...read].sort());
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
      const doubtful = new Map<LogRow, KeptReason>();
      const took: Counts = (by, theirs, sure) => {
        if (!stillStands(by, change) || !didSomethingTo(target, change, theirs, by)) return false;
        const apart = sure ? rowApart(change, target, by, theirs) : false;
        if (apart === true) return false;
        if (typeof apart === "object") doubtful.set(theirs.newest, apart);
        // With another value there now, what the later change did is gone, or never landed: a write is logged before it is
        // made.
        return leftTheSame(target, theirs);
      };
      const row = laterOf(change, target, took);
      const why = (): KeptReason => {
        if (row === null || row === "unsure") return { kind: "changed since" };
        return doubtful.get(row) ?? laterChange(row);
      };
      const reason = row === null ? null : why();
      return saw(`taken ${change.id} ${target.kind} ${target.key}`, reason);
    },

    lineCleared(change, target) {
      if (target.kind !== "cell" || !hasCashLayout(target.tab)) return false;
      const { where, tab, row, first, newest } = target;
      const line = change.targets.flatMap((t) =>
        t.kind === "cell" && t.where === where && t.tab === tab && t.row === row ? [t] : [],
      );
      const isOurs = line.some(isBalanceAdded) || isOnCashTab(change);
      if (!isOurs && change.undoneBy.length === 0) return false;
      const grid = now.cells(where, tab);
      if (grid === null || columnsMoved(tab, grid) !== null) return false;
      const at = { ...target, rowIs: first.rowIs };
      const found = cashLine(grid, at, change);
      const shows = (exact: string): boolean => grid.some((cells) => cells.some((c) => exactNow(c) === exact));
      const blank = wordsBefore(first.rowIs, wordsWritten(change, where, tab, row)) === null;
      const cleared = blank && found === "none" && wasPutBack(change, target);
      const gone = isOurs && typeof found !== "object" && !isMislogged(change, at) && isLineGone();
      // Somebody typed the line again, in other words, and gave it the same receipt.
      const again = isFile(newest.newExact) && shows(newest.newExact);
      return saw(`cleared ${change.id} ${target.key}`, (cleared || gone || (isOurs && isLaterFilings())) && !again);

      /**
       * The payment was filed again, and the one line that shows its words is one a later change that stands added. So this
       * change's own isn't there, as long as no line shows the record it made.
       */
      function isLaterFilings(): boolean {
        const record = recordMadeIn(change);
        const mine = lineOf(grid!, at, change);
        if (record === null || typeof mine !== "object" || "reworded" in mine) return false;
        if (grid!.some((cells) => cells.some((c) => pointsAt(exactNow(c), record)))) return false;
        const added = (later: LogChange): boolean =>
          later.targets.some(
            (t) =>
              t.kind === "cell" &&
              t.where === where &&
              t.tab === tab &&
              isBalanceAdded(t) &&
              becameOf(later, t) === "in" &&
              isOnLine(grid!, t, later, mine.row) === "yes",
          );
        return cashChanges().some((c) => isBefore(change.first, c.first) && stillStands(c, change) && added(c));
      }

      /**
       * What cash.ts wrote isn't there: an undo cleared it and then broke off, or the line never landed. Its receipt's
       * file names it best, and else its row is empty: the one the undo wrote, or the change's own when that was its last write.
       */
      function isLineGone(): boolean {
        const undone = change.undoneBy.flatMap((r) =>
          r.kind === "cell" && r.where === where && r.tab === tab && r.row !== null ? [r.row] : [],
        );
        const receipt = line.find((t) => isFile(t.newest.newExact));
        if (undone.length > 0 && receipt !== undefined) return !shows(receipt.newest.newExact);
        const last = change.rows.at(-1)!;
        // Of equal lines, only when no line at all shows the words: else this one may have moved.
        const wrote = wordsWritten(change, where, tab, row);
        const isShown = grid!.some((_, r) =>
          wrote.every((t) => wordAt(grid!, at, r, CASH_COLUMN_NAMES.indexOf(t.column)).exact === t.newest.newExact),
        );
        const neverLanded =
          (found === "none" || !isShown) && last.kind === "cell" && last.where === where && last.tab === tab;
        const rows = undone.length > 0 ? undone : neverLanded ? [row] : [];
        const isEmpty = (r: number, t: LogTarget & { kind: "cell" }): boolean =>
          holdsNothing(grid![r - 1]?.[CASH_COLUMN_NAMES.indexOf(t.column)] ?? EMPTY_CELL);
        return rows.length > 0 && rows.every((r) => line.every((t) => isEmpty(r, t)));
      }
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

/**
 * The one line a change wrote, or none, or more than one that could be it, or the later change that reworded it. One found
 * `byNumber` shares its words with another, so they don't say afterwards that it is still there: its other cells do.
 */
type CashLineFound = { row: number; putBack?: true; byNumber?: true } | { reworded: LogRow } | "none" | "not one";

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

/**
 * The rows of a tab, 0-based and in order, that show the words the log keeps for a line (`Row is`). More than one when
 * lines look the same; none when the log has no words for it, or the tab lacks the columns. Without `now`, the tab as
 * it is.
 */
export function rowsShowing(
  grid: Grid,
  rowIs: string,
  now: RowWordsNow = { own: new Set(), left: () => undefined },
): number[] {
  const matched = rowIs === "" ? null : matchedWords(grid, rowIs, now);
  return matched === null ? [] : grid.flatMap((_, row) => (matched(row) === null ? [] : [row]));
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
  // Nothing was left out, so the text is the same or another. Most rows of a tab end here, before the slow scrub.
  if (text !== logged && !logged.includes(LEFT_OUT)) return false;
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
