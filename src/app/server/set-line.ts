// Setting, changing or clearing a bank line's Category and Tag: one single action (single-action.ts). It may change a
// filled cell of the finance sheet, so it is a one-way door: only its route reaches it, and a test fails if anything else
// does.
//
// - The line is found by its key each time, never by a row number, and again just before the write: a row put in above it
//   since the check is a refusal, and so is a link or a formula put in a cell, which the write path's own look at the text
//   can't see.
// - The cells are one write, which the write path takes whole or refuses whole. Then comes what the save ends on the Needs
//   attention tab (line-ends.ts), one write too: a missing Category that is filled leaves a closed No Category line, and
//   an open vendor rule's proposal for a cell that changed is closed.
// - Those are two spreadsheets, so the second write can fail once it is logged. Lines it was to close make a second Change
//   of the same action, so undo can still take the cells back. Undoing either takes both back when both are in.
// - The answer then says what is in and what isn't, and the same save sent again only finishes the rest: a cell that holds
//   what is asked is never written again.

import { formatKey, type ItemKey, parseBankLineKey } from "../../shared/items/key";
import { addedNow, ITEMS_TAB, type LineToWrite, newLine } from "../../shared/items/line";
import { ItemLineRefused, ItemReader, ItemStore, NoItemsTab } from "../../shared/items/store";
import { RULE_BOOK_TABS } from "../../shared/rules/load";
import type { ValueSet } from "../../shared/rules/offer";
import { KINDS } from "../../shared/items/kinds";
import { planValueSet, type ValueCell, type ValueColumn, type ValueLists } from "../../shared/rules/set-value";
import { localIso, RUN_LOCK_TAB } from "../../shared/run-lock/record";
import { buildUpdateCellsRequest } from "../../shared/sheet-cells";
import { WriteRefused } from "../../shared/write-path/run";
import type { LineBody, LineRefused, LineSaved } from "../api";
import { cashStays, changesCash, finishedYearOf, whyNotInYear } from "./finished-years";
import { bankLineName } from "./items";
import { endedBy, type Ending, leftOpen, type LineEnds, noCategoryKey, whyOf } from "./line-ends";
import { findLine, type FoundLine, LINE_CHANGED, parseSeen, readLine, readLists, type SeenParts } from "./lines";
import { NO_LOCK_TAB } from "./runs";
import { type ActionApp, type SeenAt, singleAction } from "./single-action";
import { isTypedIn, LINE_TWICE, TYPED_IN_ITS_LINE } from "./stored-items";
import { readGroups } from "./undo";
import type { Refusal } from "./work-ports";

export const NOT_A_LINE_SET = "That isn't something the app can do to a bank line.";

/** What a checked save writes. */
interface Plan extends LineEnds {
  found: FoundLine;
  lists: ValueLists;
  cells: ValueCell[];
}

export type LineAnswer =
  { status: 200; body: LineSaved } | { status: Refusal["status"] | 400 | 502; body: LineRefused };

/**
 * Each app's last save on a line with an equal: the request, and `seen.line` as that save left it. A save changes that part
 * itself there, so a double click would be told that the line changed. The same request again, on a row that shows just what
 * the save left, is that save. In memory only: after a restart, or from another Mac, it is a 409 as any other change.
 */
const lastOnEqual = new WeakMap<ActionApp["lifetime"], { request: string; line: string }>();

/** Carries out the save a request's body asks for on the line with this key, and gives the whole answer. It never throws. */
export async function setLine(app: ActionApp, key: string, body: unknown): Promise<LineAnswer> {
  const asked = askedIn(body);
  if (asked === null) return { status: 400, body: { error: NOT_A_LINE_SET } };
  const { set, seen } = asked;
  const request = JSON.stringify([key, set, seen]);
  /** Set once the cells are in and what goes with them failed. */
  let missed = null as Pick<LineSaved, "missed" | "problemId"> | null;
  /** The Change an undo of this save takes back: its cells', or of one that writes none, the one it finishes. */
  let change = "";
  /**
   * Whether the tool spreadsheet has a tab of just this name, by the read of Settings the check runs on. Google may answer
   * for a name in other capitals, and the write, which goes by the exact one, would then miss it with the cells in.
   */
  const hasTab = (title: string): boolean => {
    const tool = app.settings.lastRead()?.tool;
    return tool?.state !== "seen" || tool.tabs.includes(title);
  };

  const result = await singleAction<Plan, "saved" | "changed">(app, {
    why: "The admin set a bank line's Category or Tag",
    click: "Setting a Category or Tag",
    opens: [...RULE_BOOK_TABS, ITEMS_TAB],
    inOpenMonth: true,
    check: async (work) => {
      if (!hasTab(RUN_LOCK_TAB)) return refused(422, NO_LOCK_TAB);
      const found = await findLine(work.sheets, (tab) => work.look("Finance sheet", tab), key, work.program);
      if (found === null) {
        // The page can be from before the year was finished, or its month closed.
        const why = whyNotInYear(work.program, parseBankLineKey(key)?.tab ?? "");
        return why === null ? CHANGED : refused(409, why);
      }
      const finished = finishedYearOf(work.program, found.tab.title);
      const last = lastOnEqual.get(app.lifetime);
      const isSentAgain = last?.request === request && last.line === found.seen.line;
      if (found.seen.line !== seen.line && !isSentAgain) return CHANGED;
      const tool = await work.ports.openSheets(work.targets.tool);
      const { lists, missing } = await readLists(tool, set.tags === undefined ? null : work.sheets, found);
      if (lists === null) return refused(422, missing.join(" "));
      if (!COLUMNS.every((column) => isAsSeen(column, found, seen, set, lists))) return CHANGED;
      const planned = planValueSet(found.values, set, lists);
      if (!planned.ok) return refused(422, planned.refusals.map((r) => r.sentence).join(" "));

      const reader = new ItemReader(
        { listTabs: () => tool.listTabs(), readCells: (tab) => work.look("Tool spreadsheet", tab) },
        KINDS,
      );
      const { cells } = planned;
      const seenAt: SeenAt[] = cells.map(({ tab, row, col, seen }) => ({
        where: "Finance sheet",
        tab,
        row,
        col,
        seen,
      }));
      if (finished !== null) {
        const category = cells.find((c) => c.column === "Category");
        const to = category?.value.kind === "text" ? category.value.text : "";
        if (category && changesCash(work.program, category.seen, to)) return refused(422, cashStays(finished));
        // Also a save with nothing left to write is one in the opened month.
        const { col, cell } = found.values.category;
        if (cells.length === 0)
          seenAt.push({
            where: "Finance sheet",
            tab: found.tab.title,
            row: found.values.row,
            col,
            seen: cell.text,
            stays: "compared",
          });
      }
      try {
        if (!hasTab(ITEMS_TAB)) throw new NoItemsTab();
        const stored = await reader.read();
        const now = endedBy(cells, stored, found);
        const unwritten = COLUMNS.filter((c) => isGiven(c, set) && !cells.some(({ column }) => column === c));
        const readLog = () => readGroups(work.ports, work.program, work.targets);
        const earlier = await leftOpen(unwritten, stored, found, readLog);
        const close = [...now.close, ...earlier.close];
        // A finished year has no item, so there is none to say of that it ended.
        const addNoCategory = finished === null ? (now.addNoCategory ?? earlier.addNoCategory) : null;
        const plan: Plan = { found, lists, cells, close, addNoCategory };
        if (close.some(({ line }) => isTypedIn(line))) return refused(422, TYPED_IN_ITS_LINE);
        for (const { line } of close) {
          // Made-up values: which cells close a line is the same whatever the time, the person and the Change will be.
          const closing = {
            do: "close",
            how: "?",
            at: localIso(new Date(0), 0),
            by: { person: "?" },
            change: "?",
          } as const;
          for (const cell of await reader.cellsOf(line, closing)) seenAt.push({ ...cell, where: "Tool spreadsheet" });
        }
        return { go: plan, seen: seenAt };
      } catch (err) {
        if (err instanceof NoItemsTab) return refused(422, err.message);
        if (!(err instanceof ItemLineRefused)) throw err;
        return err.reason === "two alike" ? refused(422, LINE_TWICE) : CHANGED;
      }
    },
    write: async ({ ports, sheets, program, targets, overwrite, person }, plan) => {
      const { found, cells, close, addNoCategory } = plan;
      const now = await findLine(sheets, (tab) => sheets.readCells(tab), key, program);
      if (now === null || now.seen.line !== found.seen.line) return "changed";
      const still = planValueSet(now.values, set, plan.lists);
      if (!still.ok || JSON.stringify(still.cells) !== JSON.stringify(cells)) return "changed";
      const at = ports.now();
      const offset = -at.getTimezoneOffset();
      const over = addNoCategory ? [noCategoryLine(found, addedNow(at, offset))] : [];
      const endings = new Map(close.map((c) => [formatKey(c.line.key, KINDS), c as Ending]));
      if (addNoCategory) endings.set(formatKey(noCategoryKey(found)), addNoCategory);
      if (cells.length + endings.size === 0) return "saved";

      const why = cells.length > 0 ? whyOf(cells) : [...endings.values()][0]!.how;
      const store = await ItemStore.open(ports, targets.tool, KINDS);
      let cellsChange = "";
      if (cells.length > 0) {
        const requests = cells.map((c) => buildUpdateCellsRequest(now.tab.sheetId, c));
        const write = async (changeId: () => string) => {
          await sheets.batchUpdate(requests);
          cellsChange = changeId();
        };
        await ports.under("line", why, write, overwrite);
        change = cellsChange;
        if (now.hasEqual) lastOnEqual.set(app.lifetime, { request, line: now.lineOnceWritten(textsOf(cells)) });
      }
      if (endings.size === 0) return "saved";
      let itemsChange = "";
      try {
        const endingOf = (key: ItemKey): Ending => endings.get(formatKey(key, KINDS))!;
        const closing = { how: (key: ItemKey) => endingOf(key).how, at: localIso(at, offset), by: { person } };
        const write = (changeId: () => string) =>
          store.close(
            close.map((c) => c.line),
            over,
            closing,
            (key) => {
              const { names } = endingOf(key);
              return names === "cells" ? cellsChange : names === "items" ? (itemsChange = changeId()) : names.change;
            },
          );
        // Undo leaves an added line as it is, so one alone can't hold up the undo of the cells and needs no Change.
        await ports.under(close.length === 0 ? "line" : "items", why, write, overwrite);
        const finished = [...endings.values()].flatMap((e) => (typeof e.names === "object" ? [e.names.change] : []));
        change ||= finished[0] ?? itemsChange;
      } catch (err) {
        if (cells.length === 0 && err instanceof ItemLineRefused) return "changed";
        if (cells.length === 0) throw err;
        const at = { logged: ports.rowsLogged(), program };
        // An item that changed meanwhile is a refusal: nothing failed, and it keeps no problem.
        const isRefused = err instanceof ItemLineRefused || err instanceof WriteRefused;
        const problemId = isRefused ? undefined : app.problems.clickFailed(err, "Setting a Category or Tag", at).id;
        missed = { missed: missedWords(cells), ...(problemId === undefined ? {} : { problemId }) };
        const forSupport = problemId === undefined ? app.problems.errorLine(err) : app.problems.forLog(problemId, err);
        app.opts.log(`Setting a bank line, its items: ${forSupport}`);
        app.dropPorts(program);
      }
      return "saved";
    },
  });

  const saved: LineSaved = { saved: true, ...(change === "" ? {} : { change }) };
  // First: a line of the tab that changed since makes the action's own answer a 409, though the cells are in.
  if (missed !== null) return { status: 200, body: { ...saved, ...missed } };
  if (result.status === 200 && result.value === "saved") {
    // The page reads the months at once.
    app.settings.goodForMonths();
    return { status: 200, body: saved };
  }
  if (result.status === 502) {
    const { error, problemId } = result.body;
    return { status: 502, body: { error, problemId } };
  }
  const changed = result.status === 200 || "changed" in result.body || result.body.error === LINE_CHANGED;
  // The cells that changed hold the sheet's own text, so they never go out.
  if (!changed) {
    const { error, runGoing, problemId } = result.body as LineRefused;
    const more = { ...(runGoing ? { runGoing } : {}), ...(problemId === undefined ? {} : { problemId }) };
    return { status: result.status, body: { error, ...more } };
  }
  return { status: 409, body: { error: LINE_CHANGED, ...(await lineNow(app, key)) } };
}

/** The line as it is now, or nothing when it can't be read: that is support's to know, and why it wasn't saved comes first. */
async function lineNow(app: ActionApp, key: string): Promise<Pick<LineRefused, "line">> {
  const program = app.settings.latest();
  try {
    return { line: await readLine(app.runDeps(program), app.settings.lastRead()?.tool ?? { state: "none" }, key) };
  } catch (err) {
    app.dropPorts(program);
    app.opts.log(`Reading a bank line again: ${app.problems.errorLine(err)}`);
    return {};
  }
}

const COLUMNS: readonly ValueColumn[] = ["Category", "Tag"];

function isGiven(column: ValueColumn, set: ValueSet): boolean {
  return (column === "Category" ? set.category : set.tags) !== undefined;
}

/**
 * Whether the save may go on for this column: it isn't asked for, its cell shows what the admin saw, or it holds what is
 * asked already, as when the same save is sent twice.
 */
function isAsSeen(column: ValueColumn, found: FoundLine, seen: SeenParts, set: ValueSet, lists: ValueLists): boolean {
  if (!isGiven(column, set)) return true;
  if (column === "Category" ? found.seen.category === seen.category : found.seen.tag === seen.tag) return true;
  const own = planValueSet(
    found.values,
    column === "Category" ? { category: set.category } : { tags: set.tags },
    lists,
  );
  return own.ok && own.cells.length === 0;
}

/** A No Category item's first line. It is closed as it is added. */
function noCategoryLine(found: FoundLine, added: string): LineToWrite {
  const { month, words } = found;
  return newLine(
    {
      key: noCategoryKey(found),
      month,
      what: bankLineName(words, month),
      where: words.tab,
      waitFrom: null,
      holds: null,
    },
    added,
  );
}

/** What each cell holds once it is written, by its column. */
function textsOf(cells: readonly ValueCell[]): Map<number, string> {
  return new Map(cells.map(({ col, value }) => [col, value.kind === "text" ? value.text : ""]));
}

function missedWords(cells: readonly ValueCell[]): string {
  const what = cells.map((c) => c.column).join(" and ");
  return `The ${what} ${cells.length === 1 ? "is" : "are"} saved in the finance sheet, but the Needs attention tab couldn't be updated. Save it again to finish.`;
}

/** What the request asks, or null when it isn't a save. */
function askedIn(body: unknown): { set: ValueSet; seen: SeenParts } | null {
  const { seen, category, tags } = (typeof body === "object" && body !== null ? body : {}) as {
    [K in keyof LineBody]?: unknown;
  };
  const parts = typeof seen === "string" ? parseSeen(seen) : null;
  const goodCategory = category === undefined || typeof category === "string";
  const goodTags = tags === undefined || (Array.isArray(tags) && tags.every((t) => typeof t === "string"));
  if (parts === null || !goodCategory || !goodTags || (category === undefined && tags === undefined)) return null;
  return {
    set: { ...(category === undefined ? {} : { category }), ...(tags === undefined ? {} : { tags }) },
    seen: parts,
  };
}

function refused(status: Refusal["status"], error: string): { refuse: Refusal } {
  return { refuse: { status, body: { error } } };
}

const CHANGED = refused(409, LINE_CHANGED);
