// Google allows 60 reads a minute for one person, and the Rules screen asks what a change would fill at every pause in the
// typing, so what was read for it is kept for up to a minute. Only the list and the preview go through here: a save reads
// the sheets itself, and refuses when they no longer say what the admin saw. Reading the list and saving drop all of it.
//
// Opening a bank line keeps its reads too, apart from those (`LineReads`).

import type { SpreadsheetTarget } from "../../shared/config";
import { maybeNoTab } from "../../shared/google-errors";
import { ITEMS_TAB } from "../../shared/items/line";
import { RECORD_TAB } from "../../shared/payment-side";
import type { Ports, SheetsPorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { RULE_BOOK_TABS } from "../../shared/rules/load";
import { isReadForMonths } from "./month-tabs";
import type { ToolSeen } from "./program-source";
import type { RunDeps } from "./runs";

export const KEEP_READS_MS = 60_000;

type Reads = Pick<SheetsPorts, "listTabs" | "readCells" | "readTabs" | "readValidation">;

export class KeptReads {
  private readonly kept = new Map<string, { at: number; read: Promise<unknown> }>();

  /** `sheets`, the spreadsheet `id`, with its tab list, its cells and its dropdowns kept. `now` gives the time in ms. */
  of<S extends Reads>(sheets: S, id: string, now: () => number): S {
    const reads: Reads = {
      listTabs: () => this.keep([id, "tabs"], now, () => sheets.listTabs()),
      readCells: (title, range) => this.keep([id, "cells", title, range], now, () => sheets.readCells(title, range)),
      // Each tab by itself, so that it is one readCells may give, and only those that aren't there are asked for.
      readTabs: (titles) => {
        const at = now();
        const cells = titles.map((title) => [id, "cells", title, undefined]);
        const toRead = [...new Set(titles.filter((_, i) => this.good(cells[i]!, () => at) === null))];
        const read = toRead.length === 0 ? null : sheets.readTabs(toRead);
        const tabs = titles.map((title, i) =>
          this.keep(
            cells[i]!,
            () => at,
            async () => (await read!).find((t) => t.title === title)!.cells,
          ),
        );
        return Promise.all(tabs.map(async (tab, i) => ({ title: titles[i]!, cells: await tab })));
      },
      readValidation: (title, col) =>
        this.keep([id, "dropdown", title, col], now, () => sheets.readValidation(title, col)),
    };
    return over(sheets, reads);
  }

  /**
   * `sheets`, for a caller that always asks Google for the tabs: each one it reads is kept once it is there, as `of` looks
   * for it, so nobody waits for this read, or fails with it. The tab list is small, and one that was kept is used.
   */
  from<S extends Reads>(sheets: S, id: string, now: () => number): S {
    return over(sheets, {
      listTabs: () => this.keep([id, "tabs"], now, () => sheets.listTabs()),
      readTabs: async (titles) => {
        const at = now();
        const tabs = await sheets.readTabs(titles);
        for (const { title, cells } of tabs) this.put([id, "cells", title, undefined], at, cells);
        return tabs;
      },
    });
  }

  drop(): void {
    this.kept.clear();
  }

  /** Never over a read that was sent later. */
  private put(of: readonly unknown[], at: number, is: unknown): void {
    const key = JSON.stringify(of);
    const own = this.kept.get(key);
    if (own === undefined || own.at <= at) this.kept.set(key, { at, read: Promise.resolve(is) });
  }

  /** The kept read, or null when there is none that is still good. */
  private good(of: readonly unknown[], now: () => number): Promise<unknown> | null {
    const own = this.kept.get(JSON.stringify(of));
    // Below zero once this Mac's clock was set back: nobody can say then how old it is.
    const age = own === undefined ? -1 : now() - own.at;
    return own !== undefined && age >= 0 && age < KEEP_READS_MS ? own.read : null;
  }

  private keep<T>(of: readonly unknown[], now: () => number, read: () => Promise<T>): Promise<T> {
    const own = this.good(of, now);
    if (own !== null) return own as Promise<T>;
    const key = JSON.stringify(of);
    const entry = { at: now(), read: read() };
    this.kept.set(key, entry);
    // A read that failed is asked again the next time.
    entry.read.catch(() => {
      if (this.kept.get(key) === entry) this.kept.delete(key);
    });
    return entry.read;
  }
}

/** `sheets` with these reads in place of its own. The real wrapper is a class, so its calls can't be copied. */
function over<S extends Reads>(sheets: S, reads: Partial<Reads>): S {
  return new Proxy(sheets, {
    get: (target, name) => {
      if (Object.hasOwn(reads, name)) return reads[name as keyof Reads];
      const own: unknown = Reflect.get(target, name);
      return typeof own === "function" ? (own.bind(target) as unknown) : own;
    },
  });
}

/** What opening a bank line needs of a run's `RunDeps`: nothing that writes. */
export type LineDeps = Pick<RunDeps, "program" | "withOpened" | "targets"> & {
  unlogged: Pick<RunDeps["unlogged"], "openSheets" | "now">;
};

/** A program's ports, whose spreadsheets answer from reads that are shared. For one GET, begun as this is called. */
export type Reading = <P extends Pick<Ports, "openSheets" | "now">>(ports: P) => P;

/** The app's runs, as far as they say whether the sheet may have changed. */
interface RunsNow {
  busy(): boolean;
  view(): { runId: string } | null;
}

/** The page asks for the line and the months at once: far less than a person takes to change the sheet and come back. */
const ONE_LOOK_MS = 2_000;

/** What the page reads right after a change. */
interface Look {
  began: number;
  /** The months were read in it: they are read once in a look. */
  hasMonths: boolean;
  /** The finance sheets' tabs, a request each. None of these fails: whoever needs a tab hears of it there. */
  tabs: Promise<void>[];
  /** The tool spreadsheet's were asked for, once those are there. */
  tool: Promise<void> | null;
}

interface Kept {
  reads: KeptReads;
  /** The lines asked for since, by key. */
  lines: Set<string>;
  /** Whose reads they are, and the latest run. */
  of: readonly unknown[];
  /** Null when they began with no change before them. */
  look: Look | null;
}

/**
 * What GET /api/lines/:id answers from: what the last read of the months and the lines opened since read, in memory only
 * and for up to a minute. Right after a change GET /api/months does too, as below, and so does working out a rule offer
 * (`forOffer`): taking it reads the sheets again. Nothing else may: a save, a click on an item, an undo, a rule's change and a
 * run read the sheets themselves, and a save refuses a line that is no longer as it was shown.
 *
 * Nothing is kept from before a change of the app's own, or from while one is on its way:
 * - Every request that isn't a GET counts as one, whatever its route does (`whileChanging`, routes/lifetime.ts), but for
 *   the few that only read, such as a rule offer (`ONLY_READS` there). A receipt from the line that is told to come again, with
 *   nothing begun, counts as none either: it asks as often as every second.
 * - So does a run, however it was started: while one is going nothing is kept, and what was kept before another run than
 *   the latest now isn't used. No run has to tell this, so none can forget to.
 *
 * A failed read drops it too, and so does another Google account that signed in: both drop the program's ports, and these
 * go with them (`dropPorts` and `dropAllPorts`, app.ts). Another program, or other Settings, shares none of it.
 *
 * Two open years never mix: each read is kept by its own spreadsheet's ID and the whole title there, below the view that
 * makes one of them (finance-sheets/open.ts).
 *
 * What is changed elsewhere, by hand or on another Mac, shows within the minute, or sooner: reading the months drops
 * everything, and so does asking for a line a second time. So no line is shown twice from the same old read.
 *
 * After a change the page asks for the line and, in the same moment, for the months. Those two are one look, whichever
 * comes first (`inOneLook`), and the months then drop nothing of it. The page asks for the line once more when it has the
 * months. With the line first, as the page sends them, that answer has the cells, the choices and the rules of the look,
 * and the time after it drops them. With the months first, it is a second time like any other and drops them itself.
 */
export class LineReads {
  private kept: Kept | null = null;
  private changes = 0;
  /** Goes up whenever what is kept is dropped or begun anew, and after each change. */
  private touched = 0;
  /** A change has ended, and no line or months were asked for since. */
  private isAfterChange = false;

  /** `toolId` gives the ID of a program's tool spreadsheet. */
  constructor(
    private readonly runs: RunsNow,
    private readonly toolId: (program: Program) => string | null,
  ) {}

  drop(): void {
    this.touched++;
    this.kept = null;
  }

  /**
   * Carries out a request that may change the sheet. Whatever is read before it ends isn't kept either. `isNone`: it
   * turned out to be no change, since it was told to come again with nothing begun. Then what was kept is there again, but
   * for when anything else was asked, dropped or changed meanwhile.
   */
  async whileChanging<T>(change: () => Promise<T>, isNone: () => boolean = () => false): Promise<T> {
    const { kept } = this;
    this.changes++;
    this.drop();
    const { touched } = this;
    try {
      return await change();
    } finally {
      this.changes--;
      if (!isNone()) {
        this.touched++;
        this.isAfterChange = true;
      } else if (this.touched === touched && this.changes === 0) this.kept = kept;
    }
  }

  /**
   * For a read of the months. It asks Google, but for what the line beside it asked for right after a change, and is kept
   * for the lines opened next.
   */
  forMonths(program: Program, tool: ToolSeen): Reading {
    return (ports) => {
      const now = () => ports.now().getTime();
      const isBesideLine = this.isLooking(program, now()) && !this.kept!.look!.hasMonths;
      const kept = isBesideLine ? this.kept : this.anew(program, now());
      if (kept === null) return ports;
      kept.lines.clear();
      const { look, reads } = kept;
      if (look === null) return opening(ports, (sheets, id) => reads.from(sheets, id, now));
      look.hasMonths = true;
      return opening(ports, (sheets, id) => this.inOneLook(sheets, id, now, { look, reads }, program, tool));
    };
  }

  /** For opening the line with this key: from what was kept, unless nothing may be. */
  forLine(program: Program, tool: ToolSeen, key: string): Reading {
    return (ports) => {
      const now = () => ports.now().getTime();
      const isFirst = this.isGood(this.kept, this.standing(program)) && !this.kept!.lines.has(key);
      const kept = isFirst ? this.kept : this.anew(program, now());
      if (kept === null) return ports;
      kept.lines.add(key);
      const { look, reads } = kept;
      if (look === null || !this.isLooking(program, now()))
        return opening(ports, (sheets, id) => reads.of(sheets, id, now));
      return opening(ports, (sheets, id) => this.inOneLook(sheets, id, now, { look, reads }, program, tool));
    };
  }

  /**
   * For working out a rule offer, which the page asks for beside the line and the months right after a save: from that same
   * look, whichever of the three comes first. At any other time it asks Google itself, and it drops nothing.
   */
  forOffer(program: Program, tool: ToolSeen): Reading {
    return (ports) => {
      const now = () => ports.now().getTime();
      const isLooking = this.isLooking(program, now());
      const kept = isLooking ? this.kept : this.isAfterChange ? this.anew(program, now()) : null;
      if (kept === null || kept.look === null) return ports;
      const { look, reads } = kept;
      return opening(ports, (sheets, id) => this.inOneLook(sheets, id, now, { look, reads }, program, tool));
    };
  }

  /**
   * A spreadsheet in the look after a change, where the first to need a tab asks for all that the line and the months need
   * of it: a finance sheet's as soon as its tabs are listed, and the tool spreadsheet's once every finance sheet's are
   * there, so that what a run raises for a line it has just read is in the list. One tab that is gone fails such a request
   * for all of them, so then each asks for its own, and says what it would have said by itself.
   */
  private inOneLook<S extends Reads>(
    sheets: S,
    id: string,
    now: () => number,
    { look, reads }: { look: Look; reads: KeptReads },
    program: Program,
    tool: ToolSeen,
  ): S {
    const isTool = id === this.toolId(program);
    const inTool = tool.state === "seen" ? tool.tabs : [];
    const isNeeded = (title: string) =>
      isReadForMonths(title) || (title === RECORD_TAB && !inTool.includes(RECORD_TAB));
    const listTabs = async () => {
      const tabs = await sheets.listTabs();
      // Sent before anybody has the list, so whoever goes by it finds these on their way.
      if (!isTool) look.tabs.push(bring(tabs.map((t) => t.title).filter(isNeeded)));
      return tabs;
    };
    const kept = reads.of(over(sheets, { listTabs }), id, now);
    const bring = (titles: readonly string[]): Promise<void> =>
      kept.readTabs(titles).then(
        () => {},
        () => {},
      );
    const together = LOOKED_AT_IN_TOOL.filter((t) => inTool.includes(t));
    const once = async <T>(titles: readonly string[], read: () => Promise<T>): Promise<T> => {
      if (isTool) {
        look.tool ??= Promise.all(look.tabs).then(() => void bring(together));
        await look.tool;
      }
      // Asked for with no other tab, or one that wasn't there already: the same request would only fail again.
      const isAlone = isTool && (titles.length === together.length || !titles.every((t) => together.includes(t)));
      try {
        return await read();
      } catch (err) {
        if (isAlone || !maybeNoTab(err)) throw err;
        return read();
      }
    };
    return over(kept, {
      readCells: (title, range) => once([title], () => kept.readCells(title, range)),
      readTabs: (titles) => once(titles, () => kept.readTabs(titles)),
    });
  }

  /** Drops what was kept and starts again; null while nothing may be kept. */
  private anew(program: Program, at: number): Kept | null {
    const of = this.standing(program);
    this.touched++;
    const look: Look | null = this.isAfterChange ? { began: at, hasMonths: false, tabs: [], tool: null } : null;
    this.kept = of && { reads: new KeptReads(), lines: new Set(), of, look };
    if (of !== null) this.isAfterChange = false;
    return this.kept;
  }

  /** What is kept is the look after a change, and that has only just begun. */
  private isLooking(program: Program, at: number): boolean {
    const age = this.kept?.look ? at - this.kept.look.began : -1;
    return age >= 0 && age < ONE_LOOK_MS && this.isGood(this.kept, this.standing(program));
  }

  private isGood(kept: Kept | null, now: readonly unknown[] | null): boolean {
    return kept !== null && now !== null && now.every((v, i) => v === kept.of[i]);
  }

  /** Whose reads these are and the latest run; null while a change is on its way. */
  private standing(program: Program): readonly unknown[] | null {
    if (this.changes > 0 || this.runs.busy()) return null;
    return [program, this.runs.view()?.runId ?? null];
  }
}

/** The tool spreadsheet's tabs that a line or the months are worked out from. */
const LOOKED_AT_IN_TOOL = [...RULE_BOOK_TABS, ITEMS_TAB, RECORD_TAB];

/** `ports`, each of whose spreadsheets is opened as `as` makes it. */
function opening<P extends Pick<Ports, "openSheets">>(
  ports: P,
  as: (sheets: SheetsPorts, id: string) => SheetsPorts,
): P {
  return { ...ports, openSheets: async (target: SpreadsheetTarget) => as(await ports.openSheets(target), target.id) };
}
