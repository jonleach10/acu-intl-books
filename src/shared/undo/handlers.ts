// The undo registry: one handler per Kind and Where, each the pure planning part of undoing what
// one target's rows wrote. No ports: a handler says what it reads (`reads`), and plans from what the caller read
// (`PlanContext`).
// A row two handlers match is a bug: `handlerFor` throws.
//
// The table, as built:
// - `cell`: unchanged when the cell's exact form now is the newest row's New (exact); undo writes the first row's
//   Old (exact) back, or clears it. Details a filing added its note to have no exact form when the text before it is masked:
//   undo takes the note off and leaves the rest (`isNoteOnMasked`).
// - `file moved`: unchanged when the file is in the To folder and, unless the row is masked, has the logged name;
//   undo moves it back to the From folder under the name it has now. Kept while a cell outside the change shows it.
// - `file uploaded`: into the inbox outside a filing's change, kept. Any other, unchanged when the file is
//   in the To folder and no cell outside the change, as the log knows them, shows a chip or a hyperlink to it;
//   undo moves it to Duplicates in its year folder. Such a cell it can't find now keeps the change.
// - `label` with a message: unchanged when the email has every label the change added and none it removed; undo
//   takes back what it added and adds back what it removed. Kept on the test copy. A label made is left as it is.
// - `file properties` (one row per key): unchanged when the key holds the logged new value; undo writes the
//   old one back, `none` for a key the file didn't hold (no key is removed).
// - A change that made a form or a record (`recordMadeIn`) differs in two ways here: the file keeps the property that says
//   what it is, and an item's cell that was never closed doesn't keep the change. plan.ts has a third (`isLeftOver`).
// - `tab added` keeps its change; a folder, spreadsheet or log made is left as it is.
// - `row added`: a line in the Needs attention tab is left as it is. A row in a month tab or the Import ledger is the
//   import's and keeps its change. One added anywhere else has no handler, so its change is kept too.

import { scrubBankIds } from "../bank-ids";
import { FINANCE_SHEETS_TAB, OPENED_HEADERS } from "../finance-sheets/list";
import { ITEMS_TAB } from "../items/line";
import { type Exact, exactOf, formatExact, parseExact } from "../log/format";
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
import { REPORT_SENT_WHY } from "../problem-report/report";
import { type CellValue, EMPTY_CELL } from "../sheet-cells";
import { parseMonthTab } from "../tabs";
import { LANDED_DIFFERENTLY } from "../write-path/run";
import { givesBalance } from "./cash-lines";
import type { CellNow, KeptReason, PlanContext, UndoReads, UnitOutcome } from "./plan";

/** One target's rows in one change, or one row with no target, and the handler that plans its undo. */
export interface UndoUnit {
  change: LogChange;
  target: LogTarget | null;
  /** The change's rows for the target, in log order; the one row for a unit with no target. */
  rows: LogRow[];
  handler: UndoHandler;
}

export interface UndoHandler {
  name: string;
  matches(row: LogRow): boolean;
  /** What its plan reads, so the caller reads it first. */
  reads?(unit: UndoUnit, groups: LogGroups): Partial<UndoReads>;
  /** A reason that keeps the change whatever is there now, checked before any unit is planned. */
  keep?(unit: UndoUnit, ctx: PlanContext): KeptReason | null;
  plan(unit: UndoUnit, ctx: PlanContext): UnitOutcome;
  /** Whether the target is as it was before the change: put back by an undo that then broke off, or by hand. */
  isBack?(unit: UndoUnit, ctx: PlanContext): boolean;
}

/** A property the undo writes for a key the file didn't hold: a withdrawn decision. */
export const WITHDRAWN = "none";

const kept = (reason: KeptReason): UnitOutcome => ({ kind: "kept", reason });
const steps = (...list: Extract<UnitOutcome, { kind: "steps" }>["steps"]): UnitOutcome => ({
  kind: "steps",
  steps: list,
});
const isSheet = (where: string): boolean => where === "Finance sheet" || where === "Tool spreadsheet";

/** The property that says the program made the file itself, and as what (stored-scan.ts): a form stays one in Duplicates. */
const RECORD_KIND = "scan.record";

/** The file ID of the form or record that the change made and uploaded; null for a change that made none. */
export function recordMadeIn(change: LogChange): string | null {
  const files = change.rows.flatMap((r) => (r.kind === "file uploaded" ? (itemId(r.what) ?? []) : []));
  const isRecord = (id: string): boolean =>
    change.rows.some((r) => r.kind === "file properties" && r.column === RECORD_KIND && itemId(r.what) === id);
  return files.find(isRecord) ?? null;
}

/**
 * A new Cash line's running balance: the one formula the app writes. The log has the formula, and the sheet its answer. By
 * the first row: a later one may say that the line never landed.
 */
export const isBalanceAdded = (t: LogTarget): boolean => t.kind === "cell" && givesBalance(t.first);

/** Why a blank exact column can't be put back: the scrub masked it, or the cell held what the form can't. */
const blank = (row: LogRow): KeptReason => (row.masked ? { kind: "masked" } : { kind: "not recorded" });

const CELL: UndoHandler = {
  name: "cell",
  matches: (row) => row.kind === "cell" && isSheet(row.where),
  reads(unit) {
    if (unit.target?.kind !== "cell") return {};
    const left = readExact(unit.target.newest.newExact);
    return {
      tabs: [{ where: unit.target.where, tab: unit.target.tab }],
      // Its name is what the chip shows, so words beside it can be told.
      ...(left?.kind === "chip" ? { files: [left.fileId] } : {}),
    };
  },
  // The way back is the other button, which looks at what is open by then.
  keep: ({ target }) => (target?.kind === "cell" && isOpenedMonth(target) ? { kind: "month opened" } : null),
  plan(unit, ctx) {
    const t = unit.target;
    if (t?.kind !== "cell") return kept({ kind: "unreadable" });
    const { first, newest } = t;
    if (isNoteOnMasked(unit.change, t)) return withoutNote(unit.change, t, ctx);
    if (first.oldExact === "") return kept(blank(first));
    if (newest.newExact === "") return kept(blank(newest));
    const old = readExact(first.oldExact);
    if (old === null || readExact(newest.newExact) === null) return kept({ kind: "unreadable" });

    const now = ctx.cell({ where: t.where, tab: t.tab, row: t.row, column: t.column, rowIs: first.rowIs }, unit.change);
    if ("kind" in now) return kept(now);
    if (now.exact !== newest.newExact) {
      // A form is filed though closing its item failed, and that write was logged before it was made. The item is as it was.
      if (isItemCell(first) && now.exact === first.oldExact && recordMadeIn(unit.change) !== null) return steps();
      return kept(ctx.changed(unit.change, t));
    }
    if (first.oldExact === newest.newExact) return steps();
    if (now.putBack) return kept({ kind: "changed by hand", target: "cell" });
    if (!isChipAlone(now.text, newest, unit.change, ctx)) return kept({ kind: "words by the chip", column: t.column });
    return steps({
      kind: "cell",
      where: now.where,
      tab: now.tab,
      row: now.row,
      col: now.col,
      column: t.column,
      value: valueOf(old),
      showed: first.oldValue,
      seen: now.seen,
      ...(now.lineShows === undefined ? {} : { lineShows: now.lineShows }),
      ...(first.rowIs === "" ? {} : { rowIs: first.rowIs }),
    });
  },
  isBack(unit, ctx) {
    const t = unit.target;
    if (t?.kind !== "cell") return false;
    const isNote = isNoteOnMasked(unit.change, t);
    if (t.first.oldExact === "" && !isNote) return false;
    const now = ctx.cell({ ...t, rowIs: t.first.rowIs }, unit.change);
    if (isNote) return !("kind" in now) && isPlainText(now) && showsMasked(now.text, t.first.oldValue);
    if ("kind" in now) return ctx.lineCleared(unit.change, t);
    const old = readExact(t.first.oldExact);
    // Undo puts a chip back as a link when Sheets drops the chip.
    return now.exact === t.first.oldExact || (old?.kind === "chip" && pointsAt(now.exact, old.fileId));
  },
};

type CellTarget = LogTarget & { kind: "cell" };

/** What a filing added after the words in a line's Details, as the log has it: "; Missing Receipt Form". */
const noteAdded = ({ first, newest }: CellTarget): string => newest.newValue.slice(first.oldValue.trimEnd().length);

/**
 * Whether the change filed something on a line and added its note after a text that the log keeps masked, such as one with
 * a long reference number. Of such a text the log has no exact form to put back, but the cell has it still, before the
 * note. Only for a change that wrote the line's Receipt too: a filing adds after a text and never changes it, where a
 * correction by hand can put another number in, which the log masks the same.
 */
export function isNoteOnMasked(change: LogChange, t: CellTarget): boolean {
  const { first, newest } = t;
  const isBlank = first.masked && newest.masked && first.oldExact === "" && newest.newExact === "";
  if (!isBlank || t.where !== "Finance sheet" || t.column !== "Details") return false;
  const isAdded = newest.newValue.startsWith(first.oldValue.trimEnd()) && /^; \S/.test(noteAdded(t));
  const isReceipt = (o: LogTarget): boolean =>
    o.kind === "cell" && o.where === t.where && o.tab === t.tab && o.row === t.row && o.column === "Receipt";
  return isAdded && first.oldValue.trim() !== "" && change.targets.some(isReceipt);
}

/** The cell holds text alone: no chip, link or number. */
const isPlainText = (now: CellNow): now is CellNow & { text: string } =>
  now.text !== null && now.exact === formatExact({ kind: "text", text: now.text });

/** Whether a text is what the log masked, as far as the log can say. Spaces at the end went when the note was added. */
const showsMasked = (text: string, logged: string): boolean => scrubBankIds(text).trimEnd() === logged.trimEnd();

/**
 * Takes the note off and leaves what is before it as the cell has it: the numbers come from the cell, never from the log.
 * Kept when the cell isn't what the filing left, by all that the log shows of it. A number that somebody typed over with
 * another of its kind looks the same there: it is theirs, and stays.
 */
function withoutNote(change: LogChange, t: CellTarget, ctx: PlanContext): UnitOutcome {
  const { first, newest } = t;
  const now = ctx.cell({ where: t.where, tab: t.tab, row: t.row, column: t.column, rowIs: first.rowIs }, change);
  if ("kind" in now) return kept(now);
  const note = noteAdded(t);
  if (!isPlainText(now) || !now.text.endsWith(note) || !showsMasked(now.text, newest.newValue)) {
    return kept(ctx.changed(change, t));
  }
  const text = now.text.slice(0, -note.length);
  if (!showsMasked(text, first.oldValue)) return kept({ kind: "masked" });
  return steps({
    kind: "cell",
    where: now.where,
    tab: now.tab,
    row: now.row,
    col: now.col,
    column: t.column,
    value: { kind: "text", text },
    showed: first.oldValue,
    seen: now.seen,
    ...(first.rowIs === "" ? {} : { rowIs: first.rowIs }),
  });
}

/**
 * Whether a cell the change left a chip in shows that chip and nothing beside it. The exact form names the chip's file
 * only, so words a person added there would go unseen. A chip shows its file's name, which can be one the file had before
 * the change named it, or before a later run did, or the "@" it is written as.
 */
function isChipAlone(text: string | null, newest: LogRow, change: LogChange, ctx: PlanContext): boolean {
  const left = readExact(newest.newExact);
  if (left?.kind !== "chip" || text === null) return true;
  const names = change.rows.flatMap((r) =>
    itemId(r.what) === left.fileId ? [r.oldValue, r.newValue, r.what.replace(/\s*\([^()]+\)$/, "")] : [],
  );
  const shows = scrubBankIds(text.trim());
  return [
    "",
    "@",
    ctx.file(left.fileId)?.name ?? "",
    newest.newValue,
    ...names,
    nameWhenLeft(newest, left.fileId, ctx),
  ].some((n) => scrubBankIds(n.trim()) === shows);
}

/**
 * The name a file had when the change left its chip, once the app renamed it: a run that moves a scan later doesn't write
 * the chip again. "" when the log shows no rename since, or the file had a name, now or between two moves, that no logged
 * move gave it. A person renamed it then.
 */
function nameWhenLeft(chip: LogRow, fileId: string, ctx: PlanContext): string {
  const now = scrubBankIds(ctx.file(fileId)?.name ?? "");
  const moves = ctx.groups.rows.filter(
    (r) => r.kind === "file moved" && itemId(r.what) === fileId && isBefore(chip.place, r.place),
  );
  // Each name is the one the move before gave it, or the one it had when Google failed that move.
  const follows = (name: string, before: LogRow | undefined): boolean =>
    before === undefined || name === before.newValue || name === before.oldValue;
  if (!moves.every((r, i) => follows(r.oldValue, moves[i - 1])) || !follows(now, moves.at(-1))) return "";
  // The first one only: a chip that shows a name from between two renames was written again by somebody.
  return moves.find((r) => r.oldValue !== r.newValue)?.oldValue ?? "";
}

const FILE_MOVED: UndoHandler = {
  name: "file moved",
  matches: (row) => row.kind === "file moved",
  reads(unit, groups) {
    if (unit.target?.kind !== "file") return {};
    const from = folderId(unit.target.first.from);
    return {
      files: [unit.target.id],
      folders: from === null ? [] : [from],
      tabs: rowsPointingAt(unit.change, unit.target.id, groups).map((t) => ({ where: t.where, tab: t.tab })),
    };
  },
  plan(unit, ctx) {
    const t = unit.target;
    if (t?.kind !== "file") return kept({ kind: "unreadable" });
    const from = folderId(t.first.from);
    const to = folderId(t.newest.to);
    if (from === null || to === null) return kept({ kind: "unreadable" });
    const file = ctx.file(t.id);
    if (file === null || file.folder !== to || (!t.newest.masked && file.name !== t.newest.newValue)) {
      return kept(ctx.changed(unit.change, t));
    }
    const used = usedBy(unit, t.id, ctx);
    if (used !== null) return kept(used);
    if (ctx.folderGone(from)) return kept({ kind: "folder gone" });
    return steps({ kind: "move file", fileId: t.id, from: to, to: from, name: file.name });
  },
  isBack(unit, ctx) {
    const from = unit.target === null ? null : folderId(unit.target.first.from);
    return unit.target?.kind === "file" && from !== null && ctx.file(unit.target.id)?.folder === from;
  },
};

/** A filing's change holds a finance-sheet cell (`undoneFilings`'s rule). */
export function isFiling(change: LogChange): boolean {
  return change.targets.some((t) => t.kind === "cell" && t.where === "Finance sheet");
}

/**
 * An upload into the inbox (`pull-email`, `split`, `record`): outside a filing's change, into an inbox folder. An
 * upload into a month folder whose cell the write path refused, or whose run stopped before the cell, is not one.
 */
function isInboxUpload(unit: UndoUnit, ctx: PlanContext): boolean {
  if (isFiling(unit.change) || unit.target?.kind !== "file") return false;
  const to = folderId(unit.target.newest.to);
  return to !== null && ctx.inboxes.has(to);
}

/**
 * Whether an exact form points at the file: a chip to it, or a hyperlink to it. The Amazon
 * tool writes a hyperlink when Sheets refuses or drops a chip. A link's URL is read as a chip's is, so both name the
 * file by the one rule, whatever the link's label.
 */
export function pointsAt(exact: string, fileId: string): boolean {
  const value = readExact(exact);
  if (value?.kind === "chip") return value.fileId === fileId;
  if (value?.kind !== "link") return false;
  const linked = exactOf({ ...EMPTY_CELL, chipUris: [value.url] });
  return linked?.kind === "chip" && linked.fileId === fileId;
}

/** Cells of other Changes the log shows were given a chip or a hyperlink to the file, one row per cell. */
export function rowsPointingAt(change: LogChange, fileId: string, groups: LogGroups): (LogTarget & { kind: "cell" })[] {
  const cells = new Map<string, LogTarget & { kind: "cell" }>();
  for (const row of groups.rows) {
    if (row.change === change.id || !pointsAt(row.newExact, fileId)) continue;
    // An undo that didn't land logs what is there still: another row gave it that.
    if (row.undoes !== "" && row.why === LANDED_DIFFERENTLY) continue;
    const t = targetOf(row);
    // By the line's words too: two lines can have had one number, with a line added in between.
    if (t?.kind === "cell" && isSheet(t.where))
      cells.set(`${t.key}\u0000${row.rowIs}`, { ...t, first: row, newest: row });
  }
  return [...cells.values()];
}

/**
 * Whether a cell the change didn't write shows a chip or a hyperlink to the file, as far as the log knows the cells.
 * Maybe: one that was given it can't be found now, so it may still.
 */
function usedBy(unit: UndoUnit, fileId: string, ctx: PlanContext): KeptReason | null {
  // A cell this change wrote too gets its old value back, whoever else gave it the file before or since.
  const own = new Set(
    unit.change.targets.flatMap((t) => {
      if (t.kind !== "cell") return [];
      const now = ctx.cell({ ...t, rowIs: t.first.rowIs }, unit.change);
      return "kind" in now ? [] : [placeOf(now)];
    }),
  );
  let unsure = false;
  for (const other of rowsPointingAt(unit.change, fileId, ctx.groups)) {
    const by = ctx.groups.changes.get(other.first.change)!;
    const now = ctx.cell({ ...other, rowIs: other.first.rowIs }, by);
    // A Cash line this undo has cleared can't be found any more, and no longer shows it. One of two equal bank lines is
    // there, and may show the file again though its own filing was undone.
    if ("kind" in now) unsure ||= !ctx.isTakenBack(by) || now.kind === "rows alike";
    else if (!own.has(placeOf(now)) && pointsAt(now.exact, fileId))
      return { kind: "file in use", line: { rowIs: other.first.rowIs, tab: other.tab } };
  }
  return unsure ? { kind: "file maybe in use" } : null;
}

const placeOf = (c: CellNow): string => [c.where, c.tab, c.row, c.col].join("\u0000");

const FILE_UPLOADED: UndoHandler = {
  name: "file uploaded",
  matches: (row) => row.kind === "file uploaded",
  reads(unit, groups) {
    if (unit.target?.kind !== "file") return {};
    const to = folderId(unit.target.newest.to);
    return {
      files: [unit.target.id, ...(to === null ? [] : [to])],
      uploadsIn: to === null ? [] : [to],
      tabs: rowsPointingAt(unit.change, unit.target.id, groups).map((t) => ({ where: t.where, tab: t.tab })),
    };
  },
  keep(unit, ctx) {
    if (isInboxUpload(unit, ctx)) return { kind: "inbox upload" };
    // An inbox that Settings name otherwise now isn't found, and its documents must never go to Duplicates: outside a
    // filing, only what went into a month's folder does.
    if (isFiling(unit.change) || unit.target?.kind !== "file") return null;
    return ctx.monthFolder(unit.target.newest.to) ? null : { kind: "upload elsewhere" };
  },
  plan(unit, ctx) {
    const t = unit.target;
    if (t?.kind !== "file") return kept({ kind: "unreadable" });
    const to = folderId(t.newest.to);
    if (to === null) return kept({ kind: "unreadable" });
    const file = ctx.file(t.id);
    if (file === null || file.folder !== to) return kept(ctx.changed(unit.change, t));
    const used = usedBy(unit, t.id, ctx);
    if (used !== null) return kept(used);
    const folder = ctx.file(to);
    if (folder === null) return kept(ctx.changed(unit.change, t));
    if (ctx.duplicatesTwice(folder.folder)) return kept({ kind: "two Duplicates folders" });
    return steps({ kind: "file to duplicates", fileId: t.id, from: to, yearFolder: folder.folder, name: file.name });
  },
  /** Only the undo that moved it to Duplicates knows which folder that is: its row says so. */
  isBack(unit, ctx) {
    const id = unit.target?.kind === "file" ? unit.target.id : null;
    const folder = id === null ? undefined : ctx.file(id)?.folder;
    return (
      folder !== undefined &&
      unit.change.undoneBy.some((r) => r.kind === "file moved" && itemId(r.what) === id && folderId(r.to) === folder)
    );
  },
};

/** A label row's names: comma-separated, as the logged Gmail writes them. */
function labelNames(text: string): string[] {
  return text
    .split(", ")
    .map((n) => n.trim())
    .filter((n) => n !== "");
}

/** What a change's label rows for one email did in all: the names it added and the names it removed. */
function netLabels(rows: readonly LogRow[]): { added: string[]; removed: string[] } {
  let added: string[] = [];
  let removed: string[] = [];
  for (const row of rows) {
    for (const name of labelNames(row.from)) {
      if (added.includes(name)) added = added.filter((n) => n !== name);
      else if (!removed.includes(name)) removed.push(name);
    }
    for (const name of labelNames(row.to)) {
      if (removed.includes(name)) removed = removed.filter((n) => n !== name);
      else if (!added.includes(name)) added.push(name);
    }
  }
  return { added, removed };
}

/**
 * Whether a later change's `theirs` did something to the target that undoing this change would take back as well. One that
 * left it as it found it didn't: the same value or chip again, a file renamed where it is, an email's other labels.
 */
export function didSomethingTo(target: LogTarget, change: LogChange, theirs: LogTarget, by: LogChange): boolean {
  switch (target.kind) {
    case "cell":
    case "property":
      // Two masked values are both "", and may differ.
      return theirs.first.oldExact === "" || theirs.first.oldExact !== theirs.newest.newExact;
    case "file":
      return folderId(theirs.first.from) !== folderId(theirs.newest.to);
    case "message": {
      const labels = (of: LogChange, t: LogTarget) => netLabels(of.rows.filter((r) => targetOf(r)?.key === t.key));
      const [mine, its] = [labels(change, target), labels(by, theirs)];
      return mine.added.some((n) => its.added.includes(n)) || mine.removed.some((n) => its.removed.includes(n));
    }
  }
}

/** Whether both changes left the same in a target, so what is there now can be either's. */
export function leftTheSame(target: LogTarget, theirs: LogTarget): boolean {
  if (target.kind === "message") return true;
  if (target.kind === "file") return folderId(target.newest.to) === folderId(theirs.newest.to);
  return theirs.newest.newExact === "" || theirs.newest.newExact === target.newest.newExact;
}

const LABEL: UndoHandler = {
  name: "label",
  matches: (row) => row.kind === "label" && row.what.trim() !== "",
  reads: (unit) =>
    unit.target?.kind === "message"
      ? {
          messages: [unit.target.id],
          labelNames: unit.rows.flatMap((r) => [...labelNames(r.from), ...labelNames(r.to)]),
        }
      : {},
  keep: (_, ctx) => (ctx.testCopy ? { kind: "labels on the test copy" } : null),
  plan(unit, ctx) {
    const t = unit.target;
    if (t?.kind !== "message") return kept({ kind: "unreadable" });
    const { added, removed } = netLabels(unit.rows);
    const ids = new Map<string, string>();
    for (const name of [...removed, ...added]) {
      const id = ctx.labelId(name);
      if (id === null) return kept({ kind: "label unknown", name });
      ids.set(name, id);
    }
    const now = ctx.labels(t.id);
    const addedIds = added.map((n) => ids.get(n)!);
    const removedIds = removed.map((n) => ids.get(n)!);
    if (now === null || !addedIds.every((id) => now.includes(id)) || removedIds.some((id) => now.includes(id))) {
      return kept(ctx.changed(unit.change, t));
    }
    if (addedIds.length === 0 && removedIds.length === 0) return steps();
    return steps({ kind: "labels", messageId: t.id, add: removedIds, remove: addedIds });
  },
  isBack(unit, ctx) {
    const now = unit.target?.kind === "message" ? ctx.labels(unit.target.id) : null;
    if (now === null) return false;
    const { added, removed } = netLabels(unit.rows);
    const has = (name: string): boolean | null => {
      const id = ctx.labelId(name);
      return id === null ? null : now.includes(id);
    };
    return added.every((n) => has(n) === false) && removed.every((n) => has(n) === true);
  },
};

const LABEL_MADE: UndoHandler = {
  name: "label made",
  matches: (row) => row.kind === "label" && row.what.trim() === "",
  plan: () => steps(),
};

const FILE_PROPERTIES: UndoHandler = {
  name: "file properties",
  matches: (row) => row.kind === "file properties",
  reads: (unit) => (unit.target?.kind === "property" ? { files: [unit.target.id] } : {}),
  plan(unit, ctx) {
    const t = unit.target;
    if (t?.kind !== "property") return kept({ kind: "unreadable" });
    const { first, newest } = t;
    if (t.column === RECORD_KIND && recordMadeIn(unit.change) === t.id) return steps();
    if (first.oldExact === "") return kept(blank(first));
    if (newest.newExact === "") return kept(blank(newest));
    const old = readExact(first.oldExact);
    if (old === null || (old.kind !== "empty" && old.kind !== "text")) return kept({ kind: "unreadable" });

    const file = ctx.file(t.id);
    const value = file?.properties[t.column];
    const now = value === undefined || value === "" ? "empty" : formatExact({ kind: "text", text: value });
    if (file === null || now !== newest.newExact) return kept(ctx.changed(unit.change, t));
    if (first.oldExact === newest.newExact) return steps();
    return steps({
      kind: "file properties",
      fileId: t.id,
      key: t.column,
      value: old.kind === "empty" ? WITHDRAWN : old.text,
      was: value ?? "",
    });
  },
  isBack(unit, ctx) {
    const t = unit.target;
    const file = t?.kind === "property" ? ctx.file(t.id) : null;
    const old = t === null ? null : readExact(t.first.oldExact);
    if (t?.kind !== "property" || file === null) return false;
    const value = file.properties[t.column] ?? "";
    return old?.kind === "empty" ? value === "" || value === WITHDRAWN : old?.kind === "text" && value === old.text;
  },
};

const TAB_ADDED: UndoHandler = {
  name: "tab added",
  matches: (row) => row.kind === "tab added",
  keep: () => ({ kind: "tab made" }),
  plan: () => kept({ kind: "tab made" }),
};

/** The import record's tab, as the import names it, in the finance sheet or the tool spreadsheet. */
export const IMPORT_LEDGER = "Import ledger";

/** A row the bank import added: a bank line in a month tab, or the import record's own lines. */
export function isImportedRow(row: LogRow): boolean {
  if (row.kind !== "row added") return false;
  return row.tab === IMPORT_LEDGER || (row.where === "Finance sheet" && parseMonthTab(row.tab) !== null);
}

/** A problem report saved in Drive for support: its files, and the folder they are in when that send made it. */
export function isReportSent(change: LogChange): boolean {
  return (
    change.why === REPORT_SENT_WHY && change.rows.every((r) => r.kind === "folder made" || r.kind === "file uploaded")
  );
}

/** A needs-attention item's line added to its tab: a cell of it, or the one row a summarised tab gets. */
export function isItemLineAdded(row: LogRow): boolean {
  return row.kind === "row added" && isItemCell(row);
}

/** A row about the items' tab, whatever it did there. */
export function isItemCell(row: LogRow): boolean {
  return row.where === "Tool spreadsheet" && row.tab === ITEMS_TAB;
}

/** A cell that says which month of a finished year is open for changes. */
export function isOpenedMonth({ where, tab, column }: Pick<LogRow, "where" | "tab" | "column">): boolean {
  const isColumn = (OPENED_HEADERS as readonly string[]).includes(column);
  return where === "Tool spreadsheet" && tab === FINANCE_SHEETS_TAB && isColumn;
}

const ROW_IMPORTED: UndoHandler = {
  name: "row imported",
  matches: isImportedRow,
  keep: () => ({ kind: "imported rows" }),
  plan: () => kept({ kind: "imported rows" }),
};

export const ITEM_LINE: UndoHandler = {
  name: "item line added",
  matches: isItemLineAdded,
  plan: () => steps(),
};

const MADE: UndoHandler = {
  name: "made",
  matches: (row) => row.kind === "folder made" || row.kind === "spreadsheet made" || row.kind === "log made",
  plan: () => steps(),
};

/** Run rows and `undo` rows: a Change never holds the first, and an undo's change is kept before any unit. */
const NOT_A_CHANGE: UndoHandler = {
  name: "not a change",
  matches: (row) => row.kind === "run started" || row.kind === "run finished" || row.kind === "undo",
  keep: () => ({ kind: "an undo" }),
  plan: () => kept({ kind: "an undo" }),
};

/** The registry. */
export const HANDLERS: readonly UndoHandler[] = [
  CELL,
  FILE_MOVED,
  FILE_UPLOADED,
  LABEL,
  LABEL_MADE,
  FILE_PROPERTIES,
  TAB_ADDED,
  ROW_IMPORTED,
  ITEM_LINE,
  MADE,
  NOT_A_CHANGE,
];

/** A row no handler matches: a Kind a later version added, or a cell or an added row somewhere no handler knows. */
export const NO_HANDLER: UndoHandler = {
  name: "no handler",
  matches: () => false,
  keep: (unit) => ({ kind: "no handler", rowKind: unit.rows[0]?.kind ?? "" }),
  plan: (unit) => kept({ kind: "no handler", rowKind: unit.rows[0]?.kind ?? "" }),
};

/** The one handler for a row, or `NO_HANDLER`. Two that match are a bug in the registry. */
export function handlerFor(row: LogRow, handlers: readonly UndoHandler[] = HANDLERS): UndoHandler {
  const matching = handlers.filter((h) => h.matches(row));
  if (matching.length > 1) {
    throw new Error(`Two undo handlers match a ${row.kind} row: ${matching.map((h) => h.name).join(", ")}`);
  }
  return matching[0] ?? NO_HANDLER;
}

/** The value that puts an exact form back in a cell. A chip goes back as a chip to the same Drive file. */
export function valueOf(exact: Exact): CellValue {
  switch (exact.kind) {
    case "empty":
      return { kind: "clear" };
    case "text":
      return { kind: "text", text: exact.text };
    case "number":
      return { kind: "number", value: exact.value };
    case "chip":
      return { kind: "fileChip", uri: `https://drive.google.com/file/d/${exact.fileId}/view` };
    case "link":
      return { kind: "hyperlink", url: exact.url, label: exact.label };
  }
}

/** An exact column's text read back, or null when it isn't one. */
export function readExact(text: string): Exact | null {
  try {
    return parseExact(text);
  } catch {
    return null;
  }
}
