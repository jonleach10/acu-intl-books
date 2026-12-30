// A filing whose scan Google didn't move: the receipt is on its line, and the scan stays in the inbox until a later run
// moves it. The log has a move before Drive makes it, so the filing's rows hold one that never landed. Undo then takes the
// filing for what landed: without that move, or with the later run's in its place, so that both are put back. Pure.
//
// - That a move never landed has to be shown. Drive renames a file and stores its details in the same call that moves it, so
//   a scan that is in the folder it was to leave, with the name and the details from before, wasn't moved. A person who put
//   it back in the inbox by hand left it its new name. Where a move changes neither, nothing tells the two apart, and undo
//   goes by the log's rows as they are.
// - A later change stands in for the move only when it did nothing else: the same scans, out of the same folder into the same
//   one, storing nothing the filing didn't. Its name for a scan may differ, as when the folder has that name by now.
// - While Google is down, the filing may have no row at all for a page after the first one it couldn't move. Such a page is
//   the filing's when the later change moved it along with that one (`pagesMovedLater`).
// - When the log heard of none of the filing's moves, or a page was moved without the others, nothing in the filing's rows
//   names the scan. Undo then leaves it where the later change put it, and only says so (`unloggedMoves`).
// - Any other change that moved the scan since, and any place or name the log doesn't account for, leaves the rows as they are.

import { scrubBankIds } from "../bank-ids";
import { fileIdIn, formatExact } from "../log/format";
import {
  folderId,
  isBefore,
  itemId,
  type LogChange,
  type LogGroups,
  type LogRow,
  targetOf,
  targetsOf,
} from "../log/read";
import { isFiling, pointsAt } from "./handlers";
import type { DriveNow } from "./plan";

/** A scan that is where it was before the filing: undo leaves it. `folder` is the folder's path and ID, as the log has it. */
export interface StaysThere {
  fileId: string;
  folder: string;
  name: string;
}

/** A filing by what landed of it. */
export interface Landed {
  change: LogChange;
  stays: StaysThere[];
}

/** One scan's move in a change, with the details it was to store: they are logged right after it. */
interface Move {
  row: LogRow;
  details: LogRow[];
}

/** What became of a scan the filing didn't move. */
interface ScanNow {
  /** The later changes that only moved it, or were to. */
  later: LogChange[];
  /** The one whose move landed and stands; null when the scan is back, or never left. */
  movedBy: LogChange | null;
}

export class LaterMoves {
  private byFile: ReadonlyMap<string, readonly LogRow[]> | null = null;

  constructor(
    private readonly groups: LogGroups,
    private readonly file: (id: string) => DriveNow | null,
    private readonly isTakenBack: (change: LogChange) => boolean,
  ) {}

  /** The filing as it landed; the change itself when each of its moves did, or nothing shows that one didn't. */
  landed(change: LogChange): Landed {
    const stays: StaysThere[] = [];
    if (!isFiling(change)) return { change, stays };
    const never = new Set<LogRow>();
    const instead: LogRow[] = [];
    const later = new Set<LogChange>();
    const pages = pagesMovedLater(change, this.groups);
    const whole = withPages(change, pages);
    const take = ({ row }: Move, now: ScanNow): void => {
      const fileId = itemId(row.what)!;
      const move = now.movedBy && moveOf(now.movedBy, fileId);
      if (move) instead.push(...rowsIn(move));
      else stays.push({ fileId, folder: row.from, name: this.file(fileId)!.name });
    };
    for (const move of movesOf(change)) {
      const now = this.scanNow(whole, itemId(move.row.what)!);
      if (now === null) continue;
      for (const r of rowsIn(move)) never.add(r);
      for (const c of now.later) later.add(c);
      take(move, now);
    }
    if (never.size === 0) return { change, stays };
    for (const page of pages) {
      const by = this.groups.changes.get(page.row.change)!;
      if (!later.has(by) || this.isTakenBack(by)) continue;
      const now = this.scanNow(whole, itemId(page.row.what)!);
      if (now === null) instead.push(...rowsIn(page));
      else take(page, now);
    }
    const targets = targetsOf([...change.rows.filter((r) => !never.has(r)), ...instead]);
    // Its rows keep the names a scan had, which its chip may still show.
    return { change: { ...change, rows: [...change.rows, ...instead], targets }, stays };
  }

  /** Whether a later change only moved a scan the filing didn't, so undoing the filing takes that move back too. */
  isMoveOf(later: LogChange, filing: LogChange, fileId: string): boolean {
    if (!isFiling(filing)) return false;
    const whole = withPages(filing, pagesMovedLater(filing, this.groups));
    return this.scanNow(whole, fileId)?.later.includes(later) === true;
  }

  /** What became of one of the filing's scans, when the log and Drive show that the filing didn't move it; else null. */
  private scanNow(filing: LogChange, fileId: string): ScanNow | null {
    const [move, file] = [moveOf(filing, fileId), this.file(fileId)];
    if (move === null || file === null) return null;
    const later: LogChange[] = [];
    for (const change of this.movedAfter(filing, fileId, move.row)) {
      const last = later.at(-1);
      if (last !== undefined && undoes(change, last)) continue;
      if (!isOnlyMove(change, filing)) return null;
      later.push(change);
    }

    const last = later.at(-1);
    const lastMove = last && moveOf(last, fileId);
    if (!isShownNotMoved(move, lastMove ?? null, file)) return null;
    // Never moved by any of them.
    if (isAsBefore(move, file)) return { later, movedBy: null };
    if (!last || !lastMove) return null;
    const isNamed = lastMove.row.masked || scrubBankIds(file.name) === lastMove.row.newValue;
    if (!isNamed) return null;
    const isBack = file.folder === folderId(move.row.from);
    if (this.isTakenBack(last)) return isBack ? { later, movedBy: null } : null;
    if (last.undoneBy.length > 0) return null;
    // Back already where an undo of the filing broke off after it.
    const isThere = file.folder === folderId(lastMove.row.to) || (isBack && filing.undoneBy.length > 0);
    return isThere ? { later, movedBy: last } : null;
  }

  /** The changes that moved the scan after the filing was to, in log order, but for undos of the filing itself. */
  private movedAfter(filing: LogChange, fileId: string, own: LogRow): Set<LogChange> {
    this.byFile ??= Map.groupBy(
      this.groups.rows.filter((r) => targetOf(r)?.kind === "file"),
      (r) => itemId(r.what)!,
    );
    const after = (this.byFile.get(fileId) ?? []).filter(
      (r) => isBefore(own.place, r.place) && r.change !== filing.id && r.undoes !== filing.id,
    );
    return new Set(after.flatMap((r) => this.groups.changes.get(r.change) ?? []));
  }
}

/**
 * The pages of a receipt on its line as one combined file that the filing has no row for, since Google was still down when
 * their turn came: those a later change moved with one of its scans, as it was to move that one, storing only what the
 * filing was to store on its scans, such as the mark that a file is a scan. A change is about one receipt. Each page's
 * first move.
 */
export function pagesMovedLater(filing: LogChange, groups: LogGroups): Move[] {
  const shows = (id: string): boolean =>
    filing.targets.some((t) => t.kind === "cell" && t.where === "Finance sheet" && pointsAt(t.newest.newExact, id));
  if (!filing.targets.some((t) => t.kind === "file" && t.first.kind === "file uploaded" && shows(t.id))) return [];
  const pages = new Map<string, Move>();
  const stored = movesOf(filing).flatMap((m) => m.details);
  for (const { row: own } of movesOf(filing)) {
    const same = groups.rows.filter(
      (r) =>
        r.kind === "file moved" &&
        r.undoes === "" &&
        r.change !== filing.id &&
        isBefore(own.place, r.place) &&
        itemId(r.what) === itemId(own.what) &&
        isSameWay(r, own),
    );
    for (const { change } of same) {
      for (const move of movesOf(groups.changes.get(change)!)) {
        const id = itemId(move.row.what)!;
        const isKnown = pages.has(id) || filing.targets.some((t) => t.kind === "file" && t.id === id);
        const isAlike = move.details.every((d) => stored.some((o) => isSameDetail(d, o)));
        if (!isKnown && isAlike && isSameWay(move.row, own)) pages.set(id, move);
      }
    }
  }
  return [...pages.values()];
}

/** A later change's move of a file that the filing has no row for. */
export interface UnloggedMove {
  row: LogRow;
  /** The combined file the filing put on its line: the file moved is the filing's only when it is a page of that one. */
  combined: string | null;
}

/**
 * Moves that may be of a filing's own scans, when Google failed before the log heard of them: the newest of each file that
 * the filing has no row for, by a later change that wrote no line. Of a filing on its line by its one scan, that scan's; of
 * one by a combined file, every file moved into that one's folder. Undo takes none of them back with the filing.
 */
export function unloggedMoves(filing: LogChange, groups: LogGroups): UnloggedMove[] {
  const own = new Map(filing.targets.flatMap((t) => (t.kind === "file" ? [[t.id, t.first] as const] : [])));
  const shown = new Set(
    filing.targets.flatMap((t) =>
      t.kind === "cell" && t.where === "Finance sheet" ? (fileIdIn(t.newest.newExact) ?? []) : [],
    ),
  );
  if (shown.size === 0) return [];
  const combined = [...shown].filter((id) => own.get(id)?.kind === "file uploaded");
  const found = new Map<string, UnloggedMove>();
  for (const row of groups.rows) {
    if (row.kind !== "file moved" || row.undoes !== "" || !isBefore(filing.first, row.place)) continue;
    const [fileId, by] = [itemId(row.what), groups.changes.get(row.change)];
    if (fileId === null || own.has(fileId) || by === undefined || by.undoneWhole || isFiling(by)) continue;
    if (shown.has(fileId)) found.set(fileId, { row, combined: null });
    const into = combined.find((id) => folderId(own.get(id)!.to) === folderId(row.to));
    if (into !== undefined) found.set(fileId, { row, combined: into });
  }
  return [...found.values()];
}

const rowsIn = ({ row, details }: Move): LogRow[] => [row, ...details];

/** The filing as if it had those moves too. */
function withPages(filing: LogChange, pages: readonly Move[]): LogChange {
  return pages.length === 0 ? filing : { ...filing, rows: [...filing.rows, ...pages.flatMap(rowsIn)] };
}

/** Whether both rows are of moves out of one folder into one other. */
function isSameWay(a: LogRow, b: LogRow): boolean {
  const [from, to] = [folderId(a.from), folderId(a.to)];
  return from !== null && to !== null && from === folderId(b.from) && to === folderId(b.to);
}

/** A change's moves, each with the details logged with it. */
function movesOf({ rows }: LogChange): Move[] {
  return rows.flatMap((row, i) => {
    if (row.kind !== "file moved" || itemId(row.what) === null) return [];
    const after = rows.slice(i + 1);
    const end = after.findIndex((r) => r.kind !== "file properties" || itemId(r.what) !== itemId(row.what));
    return [{ row, details: end < 0 ? after : after.slice(0, end) }];
  });
}

/** The change's one move of a file; null when it did more to where the file is. */
function moveOf(change: LogChange, fileId: string): Move | null {
  const own = change.rows.filter((r) => targetOf(r)?.kind === "file" && itemId(r.what) === fileId);
  return own.length === 1 ? (movesOf(change).find((m) => m.row === own[0]) ?? null) : null;
}

const undoes = (change: LogChange, of: LogChange): boolean => change.rows.every((r) => r.undoes === of.id);

/** Whether a change did nothing but the moves the filing was to make, on scans that had the names they had then. */
function isOnlyMove(change: LogChange, filing: LogChange): boolean {
  const moves = movesOf(change);
  if (moves.reduce((n, m) => n + 1 + m.details.length, 0) !== change.rows.length) return false;
  return moves.every(({ row, details }) => {
    const own = moveOf(filing, itemId(row.what)!);
    return (
      own !== null &&
      moveOf(change, itemId(row.what)!) !== null &&
      row.undoes === "" &&
      isSameWay(row, own.row) &&
      row.oldValue === own.row.oldValue &&
      details.every((d) => own.details.some((o) => isSameDetail(d, o)))
    );
  });
}

/** Whether both store the same over the same. A masked value is blank in the log, and may be any. */
function isSameDetail(a: LogRow, b: LogRow): boolean {
  const isKnown = a.oldExact !== "" && a.newExact !== "";
  return isKnown && a.column === b.column && a.oldExact === b.oldExact && a.newExact === b.newExact;
}

/** Whether the file stores what it did before this detail was to change. */
function isDetailAsBefore({ column, oldExact }: LogRow, { properties }: DriveNow): boolean {
  const value = properties[column] ?? "";
  return oldExact === (value === "" ? "empty" : formatExact({ kind: "text", text: value }));
}

/** Whether the file is where it was before the move, with the name and the details it had. */
function isAsBefore({ row, details }: Move, file: DriveNow): boolean {
  return (
    file.folder === folderId(row.from) &&
    scrubBankIds(file.name) === row.oldValue &&
    details.every((d) => isDetailAsBefore(d, file))
  );
}

/**
 * Whether the scan was seen, by a later run or now, with a name or a detail from before that the move was to change, and
 * with none that it was to give. A later move with no row for a detail says that the scan stored no other value by then.
 */
function isShownNotMoved({ row, details }: Move, later: Move | null, file: DriveNow): boolean {
  const isLeft = (d: LogRow): boolean =>
    (later?.details.some((l) => isSameDetail(l, d)) ?? false) || isDetailAsBefore(d, file);
  if (!details.every(isLeft)) return false;
  const hadName = later === null ? scrubBankIds(file.name) === row.oldValue : later.row.oldValue === row.oldValue;
  return hadName && (row.oldValue !== row.newValue || details.some((d) => d.oldExact !== d.newExact));
}
