// Opening one month of a finished year for changes, and closing it again: each is the admin's click, a single action
// (single-action.ts), and writes three cells of the year's own row in the Finance sheets tab, all of them or none. Only
// its route reaches it. A month stays open until somebody closes it, on either Mac: the app closes none by itself.
//
// - One month at a time in each year. A second Mac that opens another in the same moment is refused by the write path: the
//   cells it saw empty hold something by then.
// - The row is found by its year each time, and its Year, Finance sheet and Finished on have to show at the write what was
//   read: a row put in above it would else give the month to another year.
// - The same click again has nothing left to write, and is answered as done.
// - What an open month lets through isn't decided here: finance-sheets/open.ts cuts the sheet down to it, and an action
//   has to ask for that view (`inOpenMonth`).

import { receiptsInboxPath } from "../../shared/config";
import { formatDate } from "../../shared/dates";
import {
  FINANCE_SHEETS_TAB,
  type FinanceSheet,
  inboxYearsOf,
  openedCells,
  type OpenedCells,
  readFinanceSheets,
} from "../../shared/finance-sheets/list";
import { finishedSheetTarget } from "../../shared/finance-sheets/open";
import { unlessGone } from "../../shared/google-errors";
import type { YearMonth } from "../../shared/items/line";
import { fileIdIn } from "../../shared/log/format";
import { isBefore, type LogChange, type LogGroups } from "../../shared/log/read";
import { buildUpdateCellsRequest, type CellInfo } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import type { MonthNotOpened, MonthOpened } from "../api";
import { whyNoneOpens } from "./finished-years";
import { dayOf } from "./month-tabs";
import { monthAndYear, monthKey } from "./month-words";
import { type ActionApp, type SeenAt, singleAction } from "./single-action";
import { folderAt } from "./undo";
import type { ReadWork, Refusal } from "./work-ports";

export const CANT_OPEN = "No month of a finished year can be opened here yet. Call support.";
export const LIST_CHANGED = "The list of finance sheets changed since you looked. Click Read Again.";
export const OPEN_SAYS = {
  notFinished: (year: number) => `${year} isn't finished, so its months need no opening.`,
  otherOpen: (month: YearMonth) => `${monthAndYear(month)} is open for changes. Close it first.`,
  noTab: (month: YearMonth) => `The finance sheet for ${month.year} has no tab for ${monthAndYear(month)}.`,
  twoTabs: (month: YearMonth) =>
    `The finance sheet for ${month.year} has two tabs for ${monthAndYear(month)}. Call support.`,
} as const;

export type OpenAnswer = { status: 200; body: MonthOpened } | { status: Refusal["status"] | 502; body: MonthNotOpened };

/** The cells to write, and the tab to open; null to close. */
interface Plan {
  at: OpenedCells;
  tab: string | null;
}

/** Opens the month for changes, or closes it. It never throws. */
export async function setMonthOpen(app: ActionApp, month: YearMonth, open: boolean): Promise<OpenAnswer> {
  const why = open ? `The admin opened ${monthAndYear(month)} for changes` : `The admin closed ${monthAndYear(month)}`;
  const result = await singleAction<Plan | null, null>(app, {
    why,
    click: open ? "Opening a month" : "Closing a month",
    check: async ({ ports, program, targets }) => {
      const listed = program.financeSheets?.find((s) => s.year === month.year);
      if (listed === undefined || listed.finishedOn === null) return refused(422, OPEN_SAYS.notFinished(month.year));
      if (listed.opened === undefined) return refused(422, whyNoneOpens(listed) ?? CANT_OPEN);
      const now = listed.opened && parseMonthTab(listed.opened.tab);
      const isOpen = now !== null && monthKey(now) === monthKey(month);
      if (isOpen === open) return { go: null, seen: [] };
      if (now !== null && !isOpen) return refused(409, OPEN_SAYS.otherOpen(now));

      let tab: string | null = null;
      if (open) {
        const target = finishedSheetTarget(program, month.year, { production: targets.tool.isProduction })!;
        const tabs = (await (await ports.openSheets(target)).listTabs()).filter(({ title }) => {
          const of = parseMonthTab(title);
          return of !== null && monthKey(of) === monthKey(month);
        });
        if (tabs.length !== 1) return refused(422, (tabs.length === 0 ? OPEN_SAYS.noTab : OPEN_SAYS.twoTabs)(month));
        tab = tabs[0]!.title;
      }
      // Not `look`: this row is found once, so its cells are compared with a read made after this one.
      const cells = await (await ports.openSheets(targets.tool)).readCells(FINANCE_SHEETS_TAB);
      const at = isAsListed(cells, listed) ? openedCells(cells, month.year) : null;
      return at === null ? refused(409, LIST_CHANGED) : { go: { at, tab }, seen: seenIn(at) };
    },
    write: async ({ ports, targets, overwrite, person }, plan) => {
      if (plan === null) return null;
      const { row, opened } = plan.at;
      const tool = await ports.openSheets(targets.tool);
      const { sheetId } = (await tool.listTabs()).find((t) => t.title === FINANCE_SHEETS_TAB)!;
      const texts = plan.tab === null ? null : [plan.tab, formatDate(dayOf(ports.now())), person];
      const requests = opened.map(({ col }, i) =>
        buildUpdateCellsRequest(sheetId, {
          row,
          col,
          value: texts === null ? { kind: "clear" } : { kind: "text", text: texts[i]! },
        }),
      );
      await ports.under("month", why, () => tool.batchUpdate(requests), overwrite);
      return null;
    },
  });
  if (result.status === 200) return { status: 200, body: { saved: true } };
  // The cells that changed are the tab's own text, so they never go out.
  if (result.status === 409 && "changed" in result.body) return { status: 409, body: { error: LIST_CHANGED } };
  const { error, problemId, runGoing } = result.body as MonthNotOpened;
  const more = { ...(problemId === undefined ? {} : { problemId }), ...(runGoing ? { runGoing } : {}) };
  return { status: result.status, body: { error, ...more } };
}

/** Whether the tab as it is now says of the year what the program was read from. */
function isAsListed(cells: readonly (readonly CellInfo[])[], listed: FinanceSheet): boolean {
  const now = readFinanceSheets(cells, { opened: true });
  const sheet = now.ok ? now.list.find((s) => s.year === listed.year) : undefined;
  return JSON.stringify(sheet) === JSON.stringify(listed);
}

const seenIn = ({ row, own, opened }: OpenedCells): SeenAt[] => {
  const at = { where: "Tool spreadsheet", tab: FINANCE_SHEETS_TAB, row } as const;
  return [
    ...own.map(({ col, text }) => ({ ...at, col, seen: text, stays: "compared" as const })),
    ...opened.map(({ col, text }) => ({
      ...at,
      col,
      seen: text,
      ...(text === "" ? { holdsNothing: true as const } : {}),
    })),
  ];
};

function refused(status: Refusal["status"], error: string): { refuse: Refusal } {
  return { refuse: { status, body: { error } } };
}

/**
 * What was changed in the open month since it was opened, oldest first, without what was undone since: what the admin may
 * have to tell the finance contact. An undo of something older is a change like any other. When the logs don't hold the
 * opening any more, all they have of the month.
 */
export function changesSinceOpened(groups: LogGroups, tab: string): LogChange[] {
  const all = [...groups.changes.values()];
  const opening = all.findLast((c) =>
    c.targets.some((t) => t.kind === "cell" && t.tab === FINANCE_SHEETS_TAB && t.newest.newValue === tab),
  );
  const isSince = (change: LogChange): boolean => opening === undefined || isBefore(opening.first, change.first);
  return all.filter((change) => {
    const isIn = change.targets.some((t) => t.kind === "cell" && t.where === "Finance sheet" && t.tab === tab);
    if (!isIn || !isSince(change) || change.undoneWhole) return false;
    const { undoes } = change.rows[0]!;
    if (undoes === "") return true;
    // Both the change and its undo go when they were made since. The logs may not hold the change any more.
    const undone = groups.changes.get(undoes);
    return undone === undefined || !isSince(undone);
  });
}

/**
 * How many of these changes put a receipt on a line and left a file of it in a receipts inbox. The log names a file before
 * it is moved, so only Drive can say where it is. Asks for nothing when no receipt was filed.
 */
export async function halfFiled(
  changes: readonly LogChange[],
  { ports, program, targets }: Pick<ReadWork, "ports" | "program" | "targets">,
): Promise<number> {
  const filings = changes.flatMap(({ targets: wrote }) => {
    const chips = wrote.flatMap((t) =>
      t.kind === "cell" && t.where === "Finance sheet" ? (fileIdIn(t.newest.newExact) ?? []) : [],
    );
    const moved = wrote.flatMap((t) => (t.kind === "file" ? [t.id] : []));
    return chips.length === 0 ? [] : [new Set([...chips, ...moved])];
  });
  if (filings.length === 0) return 0;
  const drive = await ports.openDrive();
  const inboxes = new Set<string>();
  for (const year of inboxYearsOf(program.financeSheets ?? [], dayOf(ports.now()))) {
    const inbox = await folderAt(drive, receiptsInboxPath(program, targets.drive(), year));
    if (inbox !== null) inboxes.add(inbox);
  }
  let n = 0;
  for (const files of filings) {
    const at = await Promise.all([...files].map((id) => unlessGone(() => drive.getFile(id))));
    if (at.some((file) => file?.parents?.some((folder) => inboxes.has(folder)))) n++;
  }
  return n;
}
