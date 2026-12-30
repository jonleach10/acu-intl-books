// Undoing a filing whose scan a later run moved, on drawn months: filings of one scan and of two pages, moves Google fails,
// later runs that finish them, and whatever a person or another change did since. Where no move failed, undo answers as it
// did before it knew of such moves, held to the frozen planner of helpers/undo-by-number.ts: that one differs from it only
// on bank lines with the same words, and none are drawn here. Synthetic data only.

import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { buildLogRow, type Exact, type LogEntry } from "../src/shared/log/format";
import { groupLog, type LogGroups, parseLog } from "../src/shared/log/read";
import type { CellInfo } from "../src/shared/sheet-cells";
import { type DriveNow, planUndo, type UndoNow, type UndoStep } from "../src/shared/undo/plan";
import { UNDONE_WHOLE } from "../src/shared/write-path/run";
import { DEMO_PERSON } from "./helpers/log-rows";
import { forAll, type Gen } from "./helpers/property";
import { planUndo as planAsBefore } from "./helpers/undo-by-number";

const TAB = "(10) October 2026";
const RECEIPT = 5;
const YEAR = "folder-year";
const folder = (name: string, id: string) => ({ path: `2026 Demo Finances / ${name}`, id });
const INBOX = folder("Receipts inbox", "folder-inbox");
const MONTH = folder("(10) October 2026 Receipts", "folder-month");
const OTHER = folder("(11) November 2026 Receipts", "folder-other");
const DUPLICATES = folder("Duplicates", "folder-duplicates");
type Folder = typeof INBOX;
const FOLDERS = [INBOX, MONTH, OTHER, DUPLICATES];
/** What a filing stores on a scan as it moves it. */
const DETAIL = "scan.line";
const SCANS = ["scan-1", "scan-2", "scan-3"] as const;
const LINES = ["Example Bakery", "Example Books", "Example Garage"];

const chipTo = (id: string): CellInfo => cell("", { chipUris: [`https://drive.google.com/file/d/${id}/view`] });
const shownBy = (c: CellInfo | undefined): string | undefined => c?.chipUris[0]?.split("/")[5];
const exactIn = (c: CellInfo | undefined): Exact => {
  const fileId = shownBy(c);
  if (fileId !== undefined) return { kind: "chip", fileId };
  return c === undefined || c.text === "" ? { kind: "empty" } : { kind: "text", text: c.text };
};
const detailExact = (value: string | undefined): Exact =>
  value === undefined ? { kind: "empty" } : { kind: "text", text: value };

interface File extends DriveNow {
  properties: Record<string, string>;
}
/** A receipt on a line: the file its cell shows, and its scans, with what each is named and stores once it is moved. */
interface Filing {
  change: string;
  row: number;
  shows: string;
  scans: { id: string; name: string; stores: string | null }[];
}

class Month {
  readonly grid = [
    headerRow(),
    ...LINES.map((v, i) => [`0${i + 1}.10.2026`, v, "€9.00", "", "", ""].map((t) => cell(t))),
  ];
  readonly files = new Map<string, File>(
    SCANS.map((id, i) => [id, { folder: INBOX.id, name: `Scan ${i + 1}.pdf`, properties: {} }]),
  );
  readonly filings: Filing[] = [];
  /** Each run's changes, but for undos. */
  readonly changes: string[] = [];
  /** The changes with a move that Google failed. */
  readonly failed = new Set<string>();
  /** The filings the log has no move of, since Google failed before it heard of one. */
  readonly unlogged = new Set<string>();
  /** The changes that did nothing but move scans to the month's folder. */
  readonly finishing = new Set<string>();
  private readonly rows: LogEntry[] = [];
  private runs = 0;

  private change(over: { undoes?: string } = {}) {
    const run = `20261114-${100000 + ++this.runs}-a1b2c3`;
    const id = `${run}-1`;
    const log = (entry: Partial<LogEntry>) =>
      this.rows.push({
        ...{ time: new Date("2026-11-14T14:20:05.000Z"), offsetMinutes: 60 },
        ...{ run, change: id, person: DEMO_PERSON, why: "A write", kind: "cell", where: "Finance sheet" },
        ...{ via: "app", version: "0.1.0" },
        ...over,
        ...entry,
      });
    return { id, log };
  }

  private write(log: (e: Partial<LogEntry>) => void, row: number, col: number, to: CellInfo): void {
    const line = this.grid[row]!;
    log({
      ...{ tab: TAB, row: row + 1, column: ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"][col]! },
      rowIs: line
        .slice(0, 3)
        .map((c) => c.text)
        .join(" · "),
      ...{ oldValue: line[col]!.text, newValue: to.text, oldExact: exactIn(line[col]), newExact: exactIn(to) },
    });
    line[col] = to;
  }

  /** Logs a move, and what it stores, and makes both or neither. */
  private move(
    log: (e: Partial<LogEntry>) => void,
    id: string,
    to: Folder,
    { name, stores, lands = true, into }: { name: string; stores?: string | null; lands?: boolean; into?: string },
  ): void {
    const file = this.files.get(id)!;
    const what = { name, id };
    const from = FOLDERS.find((f) => f.id === file.folder)!;
    log({ kind: "file moved", where: "Drive", what, oldValue: file.name, newValue: name, from, to });
    const held = file.properties[DETAIL];
    if (stores != null && stores !== held)
      log({
        ...{ kind: "file properties", where: "Drive", what, column: DETAIL },
        ...{ oldValue: held ?? "", newValue: stores, oldExact: detailExact(held), newExact: detailExact(stores) },
      });
    if (!lands) return;
    this.files.set(id, {
      ...file,
      ...(into === undefined || into === id ? {} : { mergedInto: into }),
      ...{ folder: to.id, name },
      properties: stores == null ? file.properties : { ...file.properties, [DETAIL]: stores },
    });
  }

  /** `isDown`: Google is still down after a move it failed, so what comes next isn't even logged. */
  file(row: number, scans: Filing["scans"], lands: () => boolean, isDown: () => boolean, isLogged = true): void {
    const { id, log } = this.change();
    const [first] = scans;
    const combined = `combined-${this.runs}`;
    if (scans.length > 1) {
      log({ kind: "file uploaded", where: "Drive", what: { name: "Combined.pdf", id: combined }, to: MONTH });
      this.files.set(combined, { folder: MONTH.id, name: "Combined.pdf", properties: {} });
    }
    const filing = { change: id, row, shows: scans.length > 1 ? combined : first!.id, scans };
    this.write(log, row, RECEIPT, chipTo(filing.shows));
    if (!isLogged) this.unlogged.add(id);
    for (const { id: scan, name, stores } of isLogged ? scans : []) {
      const landed = lands();
      this.move(log, scan, MONTH, { name, stores, lands: landed, into: filing.shows });
      if (landed) continue;
      this.failed.add(id);
      if (isDown()) break;
    }
    this.filings.push(filing);
    this.changes.push(id);
  }

  /** The next run: it moves what is in the inbox of each receipt that is on its line. */
  finish(lands: () => boolean, name = (is: string) => is): void {
    for (const { row, shows, scans } of this.filings) {
      if (shownBy(this.grid[row]![RECEIPT]) !== shows) continue;
      const left = scans.filter((s) => this.files.get(s.id)!.folder === INBOX.id);
      if (left.length === 0) continue;
      const { id, log } = this.change();
      for (const s of left) {
        const landed = lands();
        this.move(log, s.id, MONTH, { name: name(s.name), stores: s.stores, lands: landed, into: shows });
        if (!landed) this.failed.add(id);
      }
      this.changes.push(id);
      this.finishing.add(id);
    }
  }

  /** Another change of the log: it moves a scan, marks a line, or both at once. */
  other({ scan, to, mark }: { scan?: string; to?: Folder; mark?: number }): void {
    const { id, log } = this.change();
    if (mark !== undefined) this.write(log, mark, 3, cell("Food"));
    if (scan !== undefined && to !== undefined) this.move(log, scan, to, { name: this.files.get(scan)!.name });
    this.changes.push(id);
    if (mark === undefined && to === MONTH) this.finishing.add(id);
  }

  undo(id: string): void {
    const groups = this.log();
    const { steps, undo } = planUndo([groups.changes.get(id)!], groups, this.now());
    if (undo.length === 0) return;
    const { log } = this.change({ undoes: id });
    for (const step of steps) this.carryOut(step, log);
    log({ kind: "undo", where: "Tool spreadsheet", why: UNDONE_WHOLE });
  }

  carryOut(step: UndoStep, log: (e: Partial<LogEntry>) => void = () => {}): void {
    if (step.kind === "cell") {
      expect(step.value.kind).toBe("clear");
      this.write(log, step.row, step.col, cell(""));
    } else if (step.kind === "move file" || step.kind === "file to duplicates") {
      const to = step.kind === "move file" ? FOLDERS.find((f) => f.id === step.to)! : DUPLICATES;
      expect(this.files.get(step.fileId)).toMatchObject({ folder: step.from, name: step.name });
      this.move(log, step.fileId, to, { name: step.name });
    } else if (step.kind === "file properties") {
      const { name, properties } = this.files.get(step.fileId)!;
      const [oldExact, newExact] = [detailExact(properties[step.key]), detailExact(step.value)];
      log({
        kind: "file properties",
        where: "Drive",
        what: { name, id: step.fileId },
        column: step.key,
        oldExact,
        newExact,
      });
      properties[step.key] = step.value;
    }
  }

  log(): LogGroups {
    return groupLog(parseLog(this.rows.map(buildLogRow), 2026));
  }

  now(): UndoNow {
    return {
      cells: (where, tab) => (where === "Finance sheet" && tab === TAB ? this.grid : null),
      file: (id) =>
        FOLDERS.some((f) => f.id === id) ? { folder: YEAR, name: id, properties: {} } : (this.files.get(id) ?? null),
      labels: () => null,
      labelId: () => null,
      testCopy: true,
      inboxes: [INBOX.id],
      folderGone: () => false,
      duplicatesTwice: () => false,
      monthFolder: (to) => [MONTH, OTHER].some((f) => to.endsWith(`[${f.id}]`)),
    };
  }
}

/** `silent`: how often a filing's moves aren't even logged. */
function drawMonth(fails: number, silent = 0): (g: Gen) => Month {
  return (g) => {
    const month = new Month();
    const lands = () => !g.bool(fails);
    const scan = () => g.pick(SCANS);
    const fileOne = () => {
      const open = [1, 2, 3].filter((r) => exactIn(month.grid[r]![RECEIPT]).kind === "empty");
      const shown = new Set(month.filings.filter((f) => shownBy(month.grid[f.row]![RECEIPT]) === f.shows));
      const onLine = new Set([...shown].flatMap((f) => f.scans.map((s) => s.id)));
      const free = SCANS.filter((id) => !onLine.has(id) && month.files.get(id)!.folder === INBOX.id);
      if (open.length === 0 || free.length === 0) return;
      const row = g.pick(open);
      const pages = free.length > 1 && g.bool(0.4) ? free.slice(0, 2) : [g.pick(free)];
      const scans = pages.map((id, i) => ({
        id,
        name: `${LINES[row - 1]!}_${i + 1}.pdf`,
        stores: g.bool(0.4) ? `Line ${row}` : null,
      }));
      month.file(row, scans, lands, () => g.bool(), silent === 0 || !g.bool(silent));
    };
    const hand = () => {
      const file = month.files.get(scan())!;
      g.pick([
        () => void (file.folder = g.pick([INBOX, INBOX, MONTH, OTHER]).id),
        () => void (file.name = "By hand.pdf"),
        () => void (file.properties[DETAIL] = "By hand"),
        () => void (month.grid[g.int(1, 3)]![RECEIPT] = g.pick([cell(""), cell("N/A"), chipTo(scan())])),
      ])();
    };
    /** A person puts a filed scan back in the inbox, and the next run finds it there. */
    const putBack = () => {
      const filed = month.filings.flatMap((f) => f.scans.map((s) => month.files.get(s.id)!));
      const file = g.pick(filed);
      if (file.folder === MONTH.id) file.folder = INBOX.id;
      if (g.bool()) finish();
    };
    const other = () =>
      month.other(
        g.pick([
          { scan: scan(), to: g.pick([INBOX, MONTH, OTHER]) },
          { scan: scan(), to: MONTH, mark: g.int(1, 3) },
          { mark: g.int(1, 3) },
        ]),
      );
    const finish = () => month.finish(lands, g.bool(0.2) ? (is) => is.replace(".pdf", " (2).pdf") : undefined);
    fileOne();
    for (let i = g.int(1, 6); i > 0; i--)
      g.pick([fileOne, finish, finish, putBack, putBack, hand, other, () => month.undo(g.pick(month.changes))])();
    return month;
  };
}

/** What undoing one change gives, under both planners. The digest is left out: it is only ever compared with itself. */
function answers(month: Month, groups: LogGroups, id: string) {
  const [change, now] = [groups.changes.get(id)!, month.now()];
  const said = (plan: ReturnType<typeof planUndo>) => ({
    steps: plan.steps,
    undone: plan.undo.map((c) => c.id),
    kept: plan.kept.map((k) => k.reason),
    untouched: plan.untouched.map((c) => c.id),
  });
  return {
    before: said(planAsBefore([change], groups, now) as ReturnType<typeof planUndo>),
    after: said(planUndo([change], groups, now)),
  };
}

describe("undo on drawn months", () => {
  it("answers as before where no move failed", { timeout: 60_000 }, () => {
    const seen = { undone: 0, kept: 0, finishing: 0 };
    forAll({ seed: 593, runs: 600 }, drawMonth(0), (month) => {
      const groups = month.log();
      for (const id of month.changes) {
        const { before, after } = answers(month, groups, id);
        expect(after).toEqual(before);
        seen[after.undone.length > 0 ? "undone" : "kept"]++;
        if (month.finishing.has(id)) seen.finishing++;
      }
    });
    // A person had put those scans back in the inbox.
    expect(Math.min(seen.undone, seen.kept, seen.finishing)).toBeGreaterThan(100);
  });

  it("writes the same for a filing whose move wasn't logged, and what it tells of can be undone then", () => {
    const seen = { told: 0, pages: 0, movedBack: 0, quiet: 0 };
    forAll({ seed: 737, runs: 800 }, drawMonth(0, 0.6), (month) => {
      const groups = month.log();
      const told = [];
      for (const id of month.changes) {
        const { before, after } = answers(month, groups, id);
        expect(after).toEqual(before);
        const { leftInMonth } = planUndo([groups.changes.get(id)!], groups, month.now());
        told.push(...leftInMonth);
        if (leftInMonth.length === 0) seen.quiet++;
      }
      for (const { change, names } of told) {
        expect(month.unlogged.has(change)).toBe(true);
        const { scans } = month.filings.find((f) => f.change === change)!;
        const inMonth = scans.map((s) => month.files.get(s.id)!).filter((f) => f.folder !== INBOX.id);
        for (const name of names) expect(inMonth.map((f) => f.name)).toContain(name);
        seen.told++;
        if (names.length > 1) seen.pages++;
      }
      // One of them, done as the words say: the filing first, then the change that moved its scans.
      const one = told.find((l) => l.canMoveBack);
      if (one === undefined) return;
      const { scans } = month.filings.find((f) => f.change === one.change)!;
      const moved = scans.filter((s) => one.names.includes(month.files.get(s.id)!.name));
      month.undo(one.change);
      expect(moved.map((s) => month.files.get(s.id)!.folder)).not.toContain(INBOX.id);
      month.undo(one.movedBy.id);
      for (const s of moved) expect(one.from).toContain(`[${month.files.get(s.id)!.folder}]`);
      seen.movedBack++;
    });
    expect(Math.min(seen.told, seen.movedBack, seen.quiet)).toBeGreaterThan(100);
    expect(seen.pages).toBeGreaterThan(20);
  });

  it(
    "answers otherwise only for a filing whose move failed, and takes back all of it and nothing else",
    { timeout: 60_000 },
    () => {
      const seen = { alone: 0, withLaterMove: 0, named: 0, pages: 0 };
      forAll({ seed: 5931, runs: 800 }, drawMonth(0.5), (month) => {
        const groups = month.log();
        for (const id of month.changes) {
          const { before, after } = answers(month, groups, id);
          if (isDeepStrictEqual(after, before)) continue;
          expect(before.undone).toEqual([]);
          if (after.undone.length === 0 && month.failed.has(id) && !month.finishing.has(id)) {
            // Another part of the filing changed since, and that is why now, not the later run's move.
            expect(after.kept).toHaveLength(1);
            continue;
          }
          if (after.undone.length === 0) {
            // The move alone is refused as before, in other words.
            expect(month.finishing.has(id)).toBe(true);
            const [reason] = after.kept as [{ kind: string; filing: { id: string } }];
            expect(reason.kind).toBe("move of a filing");
            expect(month.failed.has(reason.filing.id)).toBe(true);
            seen.named++;
            continue;
          }
          expect(month.failed.has(id)).toBe(true);
          const change = groups.changes.get(id)!;
          const own = (kind: string) =>
            change.rows.filter((r) => r.kind === kind).map((r) => /\(([^()]+)\)$/.exec(r.what)![1]!);
          const [logged, uploads] = [own("file moved"), own("file uploaded")];
          // A page of its own that the log has no move of, and that the undo takes along.
          const pages = month.filings
            .find((f) => f.change === id)!
            .scans.map((s) => s.id)
            .filter((s) => !logged.includes(s) && after.steps.some((step) => "fileId" in step && step.fileId === s));
          const scans = [...logged, ...pages];
          seen.pages += pages.length;
          const [row] = change.rows.filter((r) => r.kind === "cell").map((r) => r.row! - 1);
          const was = structuredClone({ grid: month.grid, files: month.files });
          for (const step of after.steps) month.carryOut(step);

          expect(month.grid[row!]![RECEIPT]).toEqual(cell(""));
          for (const scan of scans) expect(month.files.get(scan)!.folder).toBe(INBOX.id);
          for (const file of uploads) expect(month.files.get(file)!.folder).toBe(DUPLICATES.id);
          for (const [file, now] of month.files)
            if (![...scans, ...uploads].includes(file)) expect(now).toEqual(was.files.get(file));
          month.grid[row!]![RECEIPT] = was.grid[row!]![RECEIPT]!;
          expect(month.grid).toEqual(was.grid);
          // As it was, for the month's other changes.
          for (const [file, before] of was.files) month.files.set(file, before);
          seen[after.steps.some((s) => s.kind === "move file") ? "withLaterMove" : "alone"]++;
        }
      });
      expect(Math.min(seen.alone, seen.withLaterMove, seen.named)).toBeGreaterThan(100);
      expect(seen.pages).toBeGreaterThan(5);
    },
  );
});
