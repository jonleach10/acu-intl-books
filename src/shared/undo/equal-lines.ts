// Whether the row undo found for a change may be an equal bank line's instead. Two lines can share their date, vendor and
// amount, so the words the log has (Row is) name both, and the row number says nothing once a line was added, removed or
// sorted. This only ever refuses a row, and never names another: undo writes nowhere it wouldn't by number and words. Pure.
//
// Undo writes only to a line that shows all that the change left on it: a holder. The log says at which row numbers such
// lines got it, and by which change: a claim. Then:
// - Nothing moved when the claims are at the very rows of the holders. A line added or removed anywhere above leaves a
//   claim at a row that doesn't hold it, or a holder nothing claims. Lines keep their order through that, so each claim is
//   its own row's. A sort can swap two equal lines and leave no trace, so each cell in which the holders differ must also
//   be as the log last left it at that row number. The change's line is then the one at its number. That the lines around
//   it stand where they were isn't enough: a sort or a drag can swap the two and no other line.
// - Where nothing moved but the holders differ in a cell the log has nothing of, it doesn't matter which line is whose when
//   this undo takes back every claim, all of them the same, as long as each is undone. The planner makes sure of that
//   (`together`).
// - When only one line is left, it is the change's if the log has no other claim.
// - In every other case it can't be told, and the change is kept, also when only one of the lines holds the value.
//
// What no log can show: a person cleared or removed the change's line, and an equal one that held the same value from
// before the log is now at its number, or the only one left, so undo takes that one. Or the first of two filled lines was
// removed and one below them given the same value by hand: the same two rows hold it, each a line further on.

import type { LogChange, LogGroups, LogRow, LogTarget } from "../log/read";

/** A line as the log has it: its tab, its number then (1-based), and its words. */
interface LoggedLine {
  where: string;
  tab: string;
  row: number;
  rowIs: string;
}

/** The tab now, through the undo's own earlier steps. Rows and columns are 0-based. */
export interface LinesNow {
  /** The rows that show the line's words, but for those the change wrote itself. */
  rows: readonly number[];
  /** Whether the change wrote none of those words, so that two rows that show them are equal lines. */
  allWords: boolean;
  width: number;
  exact(row: number, col: number): string;
  /** The column the log calls this. */
  columnOf(name: string): number | null;
}

type CellTarget = LogTarget & { kind: "cell" };
/** By row number, 0-based, and column: the log's newest row for a cell of a line with these words. */
type Left = ReadonlyMap<number, ReadonlyMap<string, LogRow>>;

export class EqualLines {
  /** The changes whose lines were told only together: when one of them is kept, none may be undone this way. */
  readonly together: ReadonlySet<string>[] = [];
  private byWords: ReadonlyMap<string, readonly LogRow[]> | null = null;

  constructor(
    private readonly groups: LogGroups,
    private readonly isTakenBack: (change: LogChange) => boolean,
    /** The changes this undo takes back that may be undone together. */
    private readonly undoing: ReadonlySet<string>,
  ) {}

  /** Whether the change's line can't be told from an equal one. `found` is its row by number and words, null for none. */
  isUnsure(line: LoggedLine, found: number | null, by: LogChange, now: LinesNow): boolean {
    const wrote = cellsOn(by, line);
    const cells = wrote.map((t) => ({ col: now.columnOf(t.column), left: t.newest.newExact }));
    const holders = now.rows.filter((row) =>
      cells.every(({ col, left }) => col !== null && left !== "" && now.exact(row, col) === left),
    );
    // No line to write to: what is at the row then says why the change is kept.
    if (holders.length === 0) return false;
    if (!(now.allWords && now.rows.length > 1) && holders.length < 2 && !this.namedTwice(line)) return false;
    if (found === null) return true;

    const logged = line.row - 1;
    const left = this.leftOn(line, by);
    const claims = [...left.keys()]
      .filter((row) => wrote.every((t) => left.get(row)!.get(t.column)?.newExact === t.newest.newExact))
      .sort((a, b) => a - b);
    // The only line left.
    if (found !== logged) return !sameRows(claims, [logged]);
    if (!holders.includes(logged)) {
      // An undo that broke off had put this line back already, so it isn't a holder: every other claim is.
      const others = claims.filter((row) => row !== logged);
      return by.undoneBy.length === 0 || !sameRows(others, holders);
    }
    if (!sameRows(claims, holders)) return true;
    if (this.differAsLogged(holders, left, now)) return false;

    const ids = new Set(claims.map((row) => this.claimant(row, wrote, left)));
    if (ids.has(null)) return true;
    if (ids.size > 1) this.together.push(ids as ReadonlySet<string>);
    return false;
  }

  /** The change this undo takes back that wrote a claim, when it did to that line just what `wrote` did; else null. */
  private claimant(row: number, wrote: readonly CellTarget[], left: Left): string | null {
    const { change: id, where, tab } = left.get(row)!.get(wrote[0]!.column)!;
    const change = this.groups.changes.get(id);
    if (change === undefined || !this.undoing.has(id)) return null;
    const theirs = cellsOn(change, { where, tab, row: row + 1 });
    const alike = wrote.every((t) =>
      theirs.some(
        (o) =>
          o.column === t.column &&
          o.newest.newExact === t.newest.newExact &&
          o.first.oldExact === t.first.oldExact &&
          o.first.oldValue === t.first.oldValue,
      ),
    );
    return alike && theirs.length === wrote.length ? id : null;
  }

  /** Whether each cell in which these lines differ is as the log last left it at that row number. */
  private differAsLogged(rows: readonly number[], left: Left, now: LinesNow): boolean {
    if (rows.length < 2) return true;
    const logged = rows.map((row) => {
      const cells = [...(left.get(row) ?? [])].map(([name, r]) => [now.columnOf(name), r.newExact] as const);
      return new Map(cells);
    });
    for (let col = 0; col < now.width; col++) {
      const shown = rows.map((row) => now.exact(row, col));
      // "" is a cell whose exact form isn't known.
      if (shown.every((s) => s !== "" && s === shown[0])) continue;
      if (!shown.every((s, i) => s !== "" && s === (logged[i]!.get(col) ?? "empty"))) return false;
    }
    return true;
  }

  /** What the log last left on the lines with these words, but for changes taken back, and for tries to undo this one. */
  private leftOn(line: LoggedLine, by: LogChange): Left {
    const left = new Map<number, Map<string, LogRow>>();
    for (const r of this.rowsNamed(line)) {
      const change = this.groups.changes.get(r.change);
      if (change === undefined || r.undoes === by.id) continue;
      if (this.isTakenBack(change)) {
        // It found the cell empty, so what an earlier change was to write there never landed.
        if (r.oldExact === "empty") left.get(r.row! - 1)?.delete(r.column);
        continue;
      }
      const cells = left.get(r.row! - 1) ?? new Map<string, LogRow>();
      left.set(r.row! - 1, cells.set(r.column, r));
    }
    return left;
  }

  /** Whether one run wrote these words' line at two row numbers: there were two, even if only one is left. */
  private namedTwice(line: LoggedLine): boolean {
    const rowIn = new Map<string, number>();
    return this.rowsNamed(line).some((r) => {
      const row = rowIn.get(r.run) ?? r.row!;
      rowIn.set(r.run, row);
      return row !== r.row;
    });
  }

  private rowsNamed({ where, tab, rowIs }: LoggedLine): readonly LogRow[] {
    this.byWords ??= Map.groupBy(
      this.groups.rows.filter((r) => (r.kind === "cell" || r.kind === "row added") && r.row !== null),
      (r) => wordsKey(r),
    );
    return this.byWords.get(wordsKey({ where, tab, rowIs })) ?? [];
  }
}

const wordsKey = ({ where, tab, rowIs }: Pick<LoggedLine, "where" | "tab" | "rowIs">): string =>
  [where, tab, rowIs].join("\u0000");

/** Two lists of rows, each in order. */
function sameRows(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((row, i) => row === b[i]);
}

/** The cells a change wrote on one line, by its number then. */
function cellsOn(change: LogChange, line: { where: string; tab: string; row: number }): CellTarget[] {
  return change.targets.filter(
    (t): t is CellTarget => t.kind === "cell" && t.where === line.where && t.tab === line.tab && t.row === line.row,
  );
}
