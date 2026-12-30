// An admin's single action: a change they click, such as labelling an item or setting a Category. It is logged under an
// ID of its own, and isn't a run: it takes no lock and writes no `run started` or `run finished` row, which is how undo
// tells the two apart. A test lists what calls this: a new caller opens a door.
//
// What must hold, in the order the answers count: Settings are read again and must be good; no run may hold the lock; the
// action's own check reads, and says which cells it would change and what the admin saw in each; each of those cells
// must still show it; Google says who is signed in; the log is found. Then the lock is looked at again, and the action
// writes. Everything before the write refuses with nothing logged or written.
//
// Each call to Google takes a part of a second, so those that need no other's answer are sent together: they only read.
// - They are sent beside the fresh read of Settings, on the program and labels of the last good one. What they say counts
//   only when the fresh read gives the same program, tabs and labels. Otherwise it is thrown away and they are sent again.
// - The check waits for the first look at the lock to find it free: what it read while a run was going could have changed
//   by the time the run let go, with both looks finding the lock free.
// - The tabs of the tool spreadsheet that they look at first come in one request (opening-read.ts), sent once the click has
//   its turn. Each is used once, before the last look at the lock. That look and all that the write reads ask Google.
//   Reads that are sent again have no such request, and neither has the first click after a start.
// - The check may run while Settings need fixing, and twice for one click. An earlier answer that refuses wins all the
//   same, whatever a later one says, and without waiting for it.
// - The last look at the lock is sent once all of them have answered, and the write once that look has.
//
// Since a click takes no lock, a run can still start after the second look. What holds then:
// - The run writes nothing for at least two seconds, the time takeLock waits before it reads its claim back.
// - Whichever writes a cell second leaves it: the write path reads each cell just before it writes, and refuses one that
//   no longer shows what was seen, emptied cells too. The answer is then the same 409, and says whether another part
//   was saved. A cell the action itself wrote it may write again, one write at a time and not in a batch, while it
//   still holds what that write left.
// - Between that read and the write the action adds its row to the log of the year, one call to Google: the log is found
//   before that look. The first change of a year makes its log there too, which is a few more. A change made to the cell just
//   then is written over. If the app or a tool made it, both are in the log. If somebody typed it in the sheet, only the
//   version history of the sheet has it.
// - A file has no such check: an action that moves one looks in its own check at where the file is.
// - On the year's first change both may make the year's log. No run can then start until support removes one. Both may
//   also finish a half-made one: every change is still logged, but the header and the `log made` row are in it twice. A
//   run gets to its log two seconds or more after the second look, so this takes a slow click.
//
// A click on a line of a finished year is for the one month of it that is open for changes. Whether it still is open is read
// again beside the last look at the lock, in a read of its own. Another Mac can close it in the one call to Google that is
// left between that and the write: the log then has the change after the closing.
//
// Clicks in one app go one after the other, so the second of a double click sees what the first wrote. Two Macs don't
// wait for each other, and the points above hold between them. One that comes from the receipts' line is told to
// come again while it isn't its turn (notYetMs), so whatever else the admin clicks goes first.

import { randomBytes } from "node:crypto";
import { FINANCE_SHEETS_TAB, type FinanceSheet, readFinanceSheets } from "../../shared/finance-sheets/list";
import type { SheetsPorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { newRunId } from "../../shared/run-lock/record";
import { type CellInfo, EMPTY_CELL } from "../../shared/sheet-cells";
import { READS_A_MINUTE, sheetsReads } from "../../shared/sheets-reads";
import { parseMonthTab } from "../../shared/tabs";
import { type AdminOverwrite, adminOverwrite, type SeenCell } from "../../shared/write-path/admin-overwrite";
import { columnName } from "../../shared/write-path/columns";
import { ColumnsRefused, planWrite } from "../../shared/write-path/plan";
import { type LogFound, type LoggedPorts, type Refused, WriteRefused } from "../../shared/write-path/run";
import { monthAndYear, monthWasClosed } from "./month-words";
import { EVERY_CLICK_OPENS, OpeningRead } from "./opening-read";
import type { Click } from "./problems";
import type { ProgramRead } from "./program-source";
import type { AppContext } from "./routes";
import { type LockLook, type RunDeps, runInTheWay } from "./runs";
import { isFailure, told } from "./told";
import { namingTwoLogs } from "./tool-drive";
import {
  CHECK_WRITE,
  readOnlyPorts,
  type ReadPorts,
  type ReadWork,
  type Refusal,
  sentences,
  type WriteWork,
} from "./work-ports";

export { CHECK_WRITE };

/** A cell the action would change, empty or filled, and what it showed the admin. */
export interface SeenAt extends SeenCell {
  /** `Finance sheet` for a tab of the finance sheets as one, by the name it has there. */
  where: "Finance sheet" | "Tool spreadsheet";
}

/** What an action's check works with. */
export interface CheckWork extends ReadWork {
  /** The labels Settings give items, from the read of Settings this check runs on. */
  itemLabels: readonly string[];
  /**
   * Reads a whole tab, once however often it is asked. The cells in `seen` on a tab read this way are compared with this
   * read; on any other tab, with a read of their own made after the check. Only for an action whose write finds its cells
   * again by what names them and refuses all that changed since, as an item's do. An action that names cells it doesn't
   * write leaves them to that later read, and marks them (`stays`) for the write path to compare once more.
   */
  look: ReadTab;
  /** Takes a whole tab the check has read another way, with many in one request: `look` then gives it, on the same terms. */
  looked: (where: Refused["where"], tab: string, cells: CellInfo[][]) => void;
}

export interface SingleAction<C, T> {
  /** The log's Why for a write that gives none of its own. */
  why: string;
  /** What the click is called in the problem that is kept when it fails. */
  click: Click;
  /** The tabs of the tool spreadsheet that `check` looks at whatever it finds: they come with the click's first request. */
  opens?: readonly string[];
  /**
   * It may change a line in a month of a finished year that is open for changes: `sheets` then has that month too. Without
   * it a finished year isn't in `sheets` at all.
   */
  inOpenMonth?: true;
  /**
   * Finds what the action would change, by its key and never by a row number the screen sent, and only reads. It names
   * every cell it would change in `seen`, none for one that only adds a line; `go` reaches `write`. Or it refuses with
   * an answer of its own. It may be asked twice for one click, and its answer may go unused.
   */
  check(work: CheckWork): Promise<{ go: C; seen: readonly SeenAt[] } | { refuse: Refusal }>;
  /**
   * Makes the change. `overwrite` goes to `ports.under`, so the cells named in `seen` may be changed while they show
   * what was seen. A filled cell it never named is left alone, and is in the answer's `refused`.
   */
  write(work: ActionWork, checked: C): Promise<T>;
}

export interface ActionWork extends WriteWork {
  overwrite: AdminOverwrite;
  person: string;
  /**
   * Why this tab of the finance sheets may not be written any more, since its month of a finished year was closed; null for
   * any other, which asks Google for nothing. For an action that does much before it writes there.
   */
  whyClosed: (tab: string) => Promise<string | null>;
}

/** A cell that shows something else than the admin saw. */
export interface ChangedCell {
  where: Refused["where"];
  tab: string;
  /** 1-based, as the sheet shows it. */
  row: number;
  column: string;
  /** What it shows now. */
  now: string;
}

export type ActionResult<T> =
  | { status: 200; value: T; refused: Refused[] }
  /**
   * Settings, a run, or the action's own check. With a `problemId` when Google couldn't be asked for the Settings or the
   * lock: that is a failure, and any other refusal keeps no problem.
   */
  | Refusal
  /** A cell changed since it was shown. `saved`: another part of the action was logged, so it may be written. */
  | { status: 409; body: { error: string; changed: ChangedCell[]; saved: boolean } }
  /** Something failed. `saved` as above. */
  | { status: 502; body: { error: string; saved: boolean; problemId: string } };

export const CELL_CHANGED = "This changed since you opened it. Read it again.";
export const NOTHING_SAVED = "Nothing was changed.";
export const PARTLY_SAVED = "Part of it may be saved. The log shows what was.";

/** What an action needs of the app. */
export type ActionApp = Pick<AppContext, "opts" | "settings" | "runDeps" | "dropPorts" | "lifetime" | "problems">;

/** Each app's last click, by its lifetime, until it is done: the next one waits for it. */
const lastClick = new WeakMap<ActionApp["lifetime"], Promise<unknown>>();

/** Carries out a single action, and gives the answer for the screen that asked. It never throws. */
export function singleAction<C, T>(app: ActionApp, action: SingleAction<C, T>): Promise<ActionResult<T>> {
  // Quit waits for the click: the process never ends between a log row and its write.
  return app.lifetime.whileSaving(() => {
    const before = lastClick.get(app.lifetime) ?? Promise.resolve();
    const click = before.then(() => act(app, action));
    lastClick.set(app.lifetime, click);
    void click.then(() => lastClick.get(app.lifetime) === click && lastClick.delete(app.lifetime));
    return click;
  });
}

/** What a filing and the pages' new look after it read of Google Sheets, and what is left free for the admin's next click. */
const [FILING_READS, FREE_READS] = [19, 10];

/** The shortest time between two tries of one that isn't to start yet. */
const NOT_YET_MS = 1000;

/**
 * How long a click that others of the admin's were in line before has to wait, or 0 when it may start now: no click is on
 * its way, and Google's limit a minute has room for it and for what the admin clicks next. The caller starts it in the same
 * step, with no await between, so that no two get the last room. It reads nothing.
 */
export function notYetMs({ opts, lifetime, settings }: Pick<ActionApp, "opts" | "lifetime" | "settings">): number {
  // Settings that can't be used are read again at each request, and the click says what is wrong with them.
  if (settings.lastRead()?.problem) return 0;
  const ms = (opts.sheetsReads ?? sheetsReads).msUntil(READS_A_MINUTE - FILING_READS - FREE_READS);
  return ms > 0 || lastClick.has(lifetime) ? Math.max(NOT_YET_MS, ms) : 0;
}

/** What a click has to know before it writes, each sent without waiting for another. All of it only reads. */
interface Reads<C> {
  deps: RunDeps;
  /** The click's first request, when these reads have one. */
  opening: OpeningRead | null;
  /** The first look at the lock: why no click may change anything now, or null. */
  lock: ReturnType<typeof runInTheWay>;
  check: Promise<Checked<C> | { refuse: Refusal }>;
  person: Promise<string>;
  log: Promise<LogFound>;
}

interface Checked<C> {
  go: C;
  seen: readonly SeenAt[];
  /** The cells in `seen` that show something else. */
  changed: ChangedCell[];
  /** Starts another look at the two spreadsheets, as they are by then. */
  again: () => ReadTab;
}

/**
 * Sends them, on the program and the labels this read of Settings gave. `opens`: with one request for the tabs of the tool
 * spreadsheet they look at first, Settings anew among them.
 */
function startReads<C, T>(
  app: ActionApp,
  action: SingleAction<C, T>,
  settings: ProgramRead,
  { opens }: { opens: boolean },
): Reads<C> {
  const { program, tool } = settings;
  const deps = app.runDeps(program, { forOneClick: true });
  const send = <A>(ask: () => Promise<A>): Promise<A> => {
    const answer = (async () => ask())();
    // It may never be waited for, so its failure is taken here too, and does what any failure does: the real ports keep a
    // failed sign-in, so the next request signs in again.
    answer.catch(() => app.dropPorts(program));
    return answer;
  };
  const open = (): OpeningRead => {
    const { tool: target } = deps.targets();
    // By the tabs that read listed: one that isn't there would fail the request for all of them.
    const listed = tool.state === "seen" ? tool.tabs : [];
    const titles = [...EVERY_CLICK_OPENS, ...(action.opens ?? [])].filter((title) => listed.includes(title));
    // Not by `send`: whoever looks at a tab of it takes its failure as that of a read of its own.
    const ask = async () => (await deps.unlogged.openSheets(target)).readTabs(titles);
    return new OpeningRead(target.id, titles, ask());
  };
  const opening = opens ? open() : null;
  const firstLook: LockLook = {
    dateFormat: deps.dateFormat,
    lock: async () => {
      const ports = await deps.lock();
      return { ...ports, sheets: opening?.forLock(ports.sheets, deps.targets().tool.id) ?? ports.sheets };
    },
  };
  const lock = send(() => runInTheWay(firstLook, app.opts.thisMac.host));
  const check = async (): Promise<Checked<C> | { refuse: Refusal }> => {
    // The one read that needs another's answer. A run that is going now may end before the last look at the lock, and
    // what the check read beside it would then count, though the run had changed it since.
    const inTheWay = await lock;
    if (inTheWay !== null) return { refuse: inTheWay };
    const targets = deps.targets();
    const asking = readOnlyPorts(deps.unlogged, CHECK_WRITE);
    const ports: ReadPorts = {
      ...asking,
      openSheets: async (target) => {
        const opened = await asking.openSheets(target);
        return opening?.forCheck(opened, target.id) ?? opened;
      },
    };
    const sheets = await ports.openSheets(action.inOpenMonth ? deps.withOpened : deps.finance);
    const itemLabels = tool.state === "seen" ? tool.itemLabels : [];
    // The tabs the check looks at, so that its cells are compared with that same look, and the rest are read after it.
    const { look, looked } = reader({
      "Finance sheet": sheets,
      "Tool spreadsheet": await ports.openSheets(targets.tool),
    });
    const answer = await action.check({ ports, sheets, program, targets, itemLabels, look, looked });
    opening?.dropForCheck();
    if ("refuse" in answer) return answer;
    const again = { "Finance sheet": sheets, "Tool spreadsheet": await asking.openSheets(targets.tool) };
    return { ...answer, changed: await changedCells(answer.seen, look), again: () => reader(again).look };
  };
  return {
    deps,
    opening,
    lock,
    check: send(check),
    person: send(async () => (await deps.claimant()).person),
    log: send(() => deps.findLog()),
  };
}

/** Whether what was read on the one holds for the other: the same program, tabs and labels. */
function sameSettings(a: ProgramRead, b: ProgramRead): boolean {
  // The same Settings give back the same program object (ProgramSource).
  return a.program === b.program && JSON.stringify(a.tool) === JSON.stringify(b.tool);
}

async function act<C, T>(app: ActionApp, action: SingleAction<C, T>): Promise<ActionResult<T>> {
  let deps: RunDeps | null = null;
  let logged: LoggedPorts | null = null;
  const saved = (): boolean => (logged?.rowsLogged() ?? 0) > 0;
  /** Keeps what failed as a problem, and gives its ID for the answer. The log's line is without the Why: it may name a vendor. */
  const kept = (err: unknown, program: Program): string => {
    const rows = saved() ? logged!.rowsLogged() : null;
    const { id } = app.problems.clickFailed(err, action.click, { logged: rows, program });
    app.opts.log(`Single action: ${app.problems.forLog(id, err)}`);
    return id;
  };
  /** The refusal of a lock that a run holds, or that couldn't be read. */
  const refusing = (
    { status, body, failed }: NonNullable<Awaited<ReturnType<typeof runInTheWay>>>,
    program: Program,
  ): Refusal => ({ status, body: failed === undefined ? body : { ...body, problemId: kept(failed, program) } });
  try {
    // Settings are read again, as Start does, so a tool spreadsheet or shared drive that has become the wrong one is seen
    // before anything is logged beside it.
    const last = app.settings.lastRead();
    const early = last?.problem === null ? startReads(app, action, last, { opens: true }) : null;
    const settings = await app.settings.read({ fresh: true, ...(early?.opening ? { opening: early.opening } : {}) });
    if (settings.problem !== null) {
      const { problem: error, error: failed, program } = settings;
      // Settings to fix, or a tool spreadsheet the app itself turned down, is a refusal: the pages say what to do.
      return { status: 422, body: { error, ...(isFailure(failed) ? { problemId: kept(failed, program) } : {}) } };
    }
    const isAsRead = early !== null && last !== null && sameSettings(last, settings);
    const reads = isAsRead ? early : startReads(app, action, settings, { opens: false });
    deps = reads.deps;
    const { program, finance, unlogged } = deps;
    const targets = deps.targets();

    // One after the other, in the order they count.
    const inTheWay = await reads.lock;
    if (inTheWay !== null) return refusing(inTheWay, program);
    const answer = await reads.check;
    if ("refuse" in answer) return answer.refuse;
    const { seen, changed } = answer;
    if (changed.length > 0) return { status: 409, body: { error: CELL_CHANGED, changed, saved: false } };
    const person = await reads.person;
    const log = await reads.log;

    // The ID is made now, not before the reads: the log's reader takes an ID older than its first row's log for a run
    // that started the year before.
    const now = unlogged.now();
    const runId = newRunId(now, -now.getTimezoneOffset(), randomBytes(3).toString("hex"));
    const writing = deps.logged({ runId, person, why: action.why, holdsLock: false, log });
    logged = writing;

    // From here on every look is a real one, whatever of the first request nobody has looked at.
    reads.opening?.drop();
    // The last look at the lock, and at which month is open, with as little as can be between them and the write.
    const readList = async () => (await unlogged.openSheets(targets.tool)).readCells(FINANCE_SHEETS_TAB);
    const months = openMonthsIn(
      seen.flatMap((s) => (s.where === "Finance sheet" ? [s.tab] : [])),
      program,
    );
    const [refuse, closed] = await Promise.all([
      runInTheWay(deps, app.opts.thisMac.host),
      closedSince(months, readList),
    ]);
    if (refuse !== null) return refusing(refuse, program);
    if (closed !== null) return { status: 409, body: { error: closed } };
    // Only a write that the look above was made for gets the opened month: any other finds no tab of a finished year.
    const sheets = await writing.openSheets(months.length > 0 ? deps.withOpened : finance);
    const whyClosed: ActionWork["whyClosed"] = (tab) => closedSince(openMonthsIn([tab], program), readList);
    const work = { ports: writing, sheets, program, targets, whyClosed };
    let value: { written: T } | null = null;
    try {
      const written = await namingTwoLogs(unlogged, () =>
        action.write({ ...work, overwrite: adminOverwrite(seen), person }, answer.go),
      );
      value = { written };
    } catch (err) {
      // A value that doesn't fit a Cash tab's columns: no cell changed since, and the refusal says what is wrong.
      if (!(err instanceof WriteRefused) || err instanceof ColumnsRefused) throw err;
    }
    // Cells the write path left alone. One that was named has changed in the moment since; the rest are the action's
    // to tell, such as a line filled since a rule's preview.
    const refused = writing.refused();
    const since = refused.filter((r) => r.reason === "changed since you looked");
    if (since.length === 0 && value !== null) return { status: 200, value: value.written, refused };
    const error = sentences(CELL_CHANGED, saved() ? PARTLY_SAVED : "");
    return {
      status: 409,
      body: { error, changed: await showNow(since.length > 0 ? since : refused, answer.again()), saved: saved() },
    };
  } catch (err) {
    // The real ports keep a failed sign-in, so the next request signs in again.
    if (deps !== null) app.dropPorts(deps.program);
    const problemId = kept(err, deps?.program ?? app.settings.latest());
    const error = sentences(told(err), saved() ? PARTLY_SAVED : NOTHING_SAVED);
    return { status: 502, body: { error, saved: saved(), problemId } };
  }
}

/** The finished years whose open month has one of these tabs. */
function openMonthsIn(tabs: readonly string[], { financeSheets }: Program): FinanceSheet[] {
  return (financeSheets ?? []).filter((s) => s.finishedOn !== null && s.opened && tabs.includes(s.opened.tab));
}

/**
 * Why the action may not write to them any more, or null. It reads the list again: another Mac may have closed the month
 * since Settings were read, and what the first looks of a click found says nothing of that.
 */
async function closedSince(
  months: readonly FinanceSheet[],
  readList: () => Promise<CellInfo[][]>,
): Promise<string | null> {
  if (months.length === 0) return null;
  const now = readFinanceSheets(await readList(), { opened: true });
  // The whole row: one that was closed and opened again since counts as closed, like any other change to it.
  const isStillOpen = (was: FinanceSheet): boolean =>
    now.ok && now.list.some((is) => JSON.stringify(is) === JSON.stringify(was));
  const closed = months.find((m) => !isStillOpen(m));
  return closed === undefined ? null : monthWasClosed(monthAndYear(parseMonthTab(closed.opened!.tab)!));
}

type ReadTab = (where: Refused["where"], tab: string) => Promise<CellInfo[][]>;

/** A look at the two spreadsheets as they are now, each tab read once in it. */
function reader(open: Record<SeenAt["where"], Pick<SheetsPorts, "readCells">>): Pick<CheckWork, "look" | "looked"> {
  const tabs = new Map<string, Promise<CellInfo[][]>>();
  const keyOf = (where: Refused["where"], tab: string) => `${where}\u0000${tab}`;
  return {
    look: (where, tab) => {
      const key = keyOf(where, tab);
      if (!tabs.has(key)) tabs.set(key, open[where as SeenAt["where"]].readCells(tab));
      return tabs.get(key)!;
    },
    looked: (where, tab, cells) => void tabs.set(keyOf(where, tab), Promise.resolve(cells)),
  };
}

/** planWrite asks who writes and when, for the log rows it plans. None is logged here. */
const NOBODY = { run: "", person: "", via: "", version: "", time: new Date(0), offsetMinutes: 0 };

/**
 * The cells that no longer show what was seen, by the write path's own rule: this asks planWrite what it would refuse,
 * so the answer now and the refusal at the write can't differ. A cell that was filled and is empty now has changed too.
 */
async function changedCells(seen: readonly SeenAt[], read: ReadTab): Promise<ChangedCell[]> {
  const changed: ChangedCell[] = [];
  for (const cell of seen) {
    const { where, tab, row, col } = cell;
    const grid = await read(where, tab);
    const now = grid[row]?.[col] ?? EMPTY_CELL;
    const column = columnName(tab, grid, row, col);
    const cells = [{ tab, row, col, column, value: { kind: "clear" as const } }];
    const { refused } = planWrite(
      () => now,
      { why: "", change: "", cells, overwrite: adminOverwrite([cell]) },
      { ...NOBODY, where },
    );
    if (refused.length > 0) changed.push({ where, tab, row: row + 1, column, now: now.text });
  }
  return changed;
}

/** What the cells the write path refused show now. */
async function showNow(refused: readonly Refused[], read: ReadTab): Promise<ChangedCell[]> {
  const cells: ChangedCell[] = [];
  for (const { where, tab, row, column } of refused) {
    const grid = await read(where, tab);
    const now = (grid[row - 1] ?? []).find((_, col) => columnName(tab, grid, row - 1, col) === column);
    cells.push({ where, tab, row, column, now: now?.text ?? "" });
  }
  return cells;
}
