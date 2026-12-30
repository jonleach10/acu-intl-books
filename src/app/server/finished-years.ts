// The years the admin has finished, for reading. Months names them from the list, which costs no request; a year's sheet is
// read only once somebody opens the year. Nothing here has a state or asks for anything: a finished year is only told.

import { scrubBankIds } from "../../shared/bank-ids";
import { cashTabYear } from "../../shared/cash-book/layout";
import type { FinanceSheet } from "../../shared/finance-sheets/list";
import { yearIsFinished } from "../../shared/finance-sheets/open";
import type { ItemLine } from "../../shared/items/line";
import type { Program } from "../../shared/program";
import { formatDateFor } from "../../shared/program-format";
import { parseMonthTab } from "../../shared/tabs";
import type { FinishedYear, FinishedYearView } from "../api";
import { type ItemsInput, planItems, tagOn } from "./items";
import { monthLines } from "./month-lines";
import { dayOf, type SheetReads } from "./month-tabs";
import { monthAndYear, monthKey, monthWasClosed } from "./month-words";

type Listed = Partial<Pick<Program, "financeSheets">>;

const finishedIn = ({ financeSheets }: Listed, year: number | null | undefined): FinanceSheet | undefined =>
  financeSheets?.find((s) => s.year === year && s.finishedOn !== null);

/** The finished year that a tab of the finance sheets is of, by the name the view over them has for it; else null. */
export const finishedYearOf = (program: Listed, tab: string): number | null =>
  finishedIn(program, parseMonthTab(tab)?.year ?? cashTabYear(tab))?.year ?? null;

/** Whether the months of this finished year can be opened for changes: the list has the columns that say which one is. */
export const canOpen = (sheet: FinanceSheet): boolean => sheet.finishedOn !== null && sheet.opened !== undefined;

/**
 * Why no month of it can be opened though the list has some of the three headers for it: which one support has to put
 * right. Null when they are right, and when the list has none of them.
 */
export function whyNoneOpens({ openedToFix }: FinanceSheet): string | null {
  if (openedToFix === undefined) return null;
  const { missing, twice } = openedToFix;
  const named = (names: readonly string[], or: string) => names.map((n) => `"${n}"`).join(` ${or} `);
  const wrong = [
    ...(missing.length === 0 ? [] : [`has no header ${named(missing, "or")}`]),
    ...(twice.length === 0 ? [] : [`has ${named(twice, "and")} more than once in its header row`]),
  ];
  return `No month can be opened for changes: The Finance sheets tab ${wrong.join(" and ")}. Call support.`;
}

/**
 * The finished year this tab is of, and its month in words when that can be opened for changes; null for any other tab, and
 * for the month that is open: what is wrong there isn't that the year is finished.
 */
export function finishedTab(program: Listed, tab: string): { year: number; month: string | null } | null {
  const sheet = finishedIn(program, finishedYearOf(program, tab));
  if (sheet === undefined || sheet.opened?.tab === tab) return null;
  const month = parseMonthTab(tab);
  return { year: sheet.year, month: canOpen(sheet) && month ? monthAndYear(month) : null };
}

/** Why a line on this tab can't be changed, when its year is finished; null when it isn't. */
export function whyNotInYear(program: Listed, tab: string): string | null {
  const finished = finishedTab(program, tab);
  if (finished === null) return null;
  return finished.month === null ? yearIsFinished(finished.year) : monthWasClosed(finished.month);
}

/**
 * The cash left on a finished year's withdrawals was carried over into the next year's Cash tab, and a line counts as a
 * withdrawal by its Category alone.
 */
export const cashStays = (year: number): string =>
  `This would change the cash carried over into ${year + 1}. Call support.`;

/** Whether a line would become a cash withdrawal, or stop being one. */
export function changesCash(
  { cashWithdrawalCategory }: Pick<Program, "cashWithdrawalCategory">,
  from: string,
  to: string,
): boolean {
  const isCash = (category: string) => category.trim().toLowerCase() === cashWithdrawalCategory.trim().toLowerCase();
  return isCash(from) !== isCash(to);
}

/** Newest first. */
export function finishedYears(program: Listed & Pick<Program, "dateFormat">): FinishedYear[] {
  return (program.financeSheets ?? [])
    .flatMap((sheet) => {
      const { year, finishedOn } = sheet;
      if (finishedOn === null) return [];
      const opened = openedMonth(sheet, program);
      const cantOpen = whyNoneOpens(sheet);
      return [
        {
          year,
          finishedOn: formatDateFor(program, finishedOn),
          canOpen: canOpen(sheet),
          opened,
          ...(cantOpen === null ? {} : { cantOpen }),
        },
      ];
    })
    .reverse();
}

function openedMonth({ opened }: FinanceSheet, program: Pick<Program, "dateFormat">): FinishedYear["opened"] {
  const month = opened ? parseMonthTab(opened.tab) : null;
  if (!opened || month === null) return null;
  // The log's name for a person has their email address in brackets.
  const by = scrubBankIds(opened.by.replace(/ \([^()]*\)$/, ""));
  return { key: monthKey(month), name: monthAndYear(month), on: opened.on && formatDateFor(program, opened.on), by };
}

/**
 * The stored items without those on a finished year's bank line, or about its cash. They would show on another year's month
 * and ask for something nobody can do. A receipt stays, whatever its month: its file still waits in an inbox.
 */
export function withoutFinished(program: Listed, lines: readonly ItemLine[]): ItemLine[] {
  return lines.filter((line) => {
    if (!line.known) return true;
    const { subject } = line.key;
    if (subject.type === "row") return finishedYearOf(program, subject.tab) === null;
    return subject.type !== "month" || finishedIn(program, subject.year) === undefined;
  });
}

/** Reads the months of a finished year, in one request beside the list of its tabs. */
export async function readFinishedYear(
  sheets: SheetReads,
  listed: FinishedYear,
  { now, program, isProduction }: { now: Date; program: ItemsInput["program"]; isProduction: boolean },
): Promise<FinishedYearView> {
  const titles = (await sheets.listTabs()).flatMap(({ title }) => (parseMonthTab(title) === null ? [] : [title]));
  const today = dayOf(now);
  const plan = planItems({ monthTabs: await sheets.readTabs(titles), cashTabs: [], lines: [], program, today });
  return {
    ...listed,
    sheet: isProduction ? "finance sheet" : "test copy",
    readOn: formatDateFor(program, today),
    months: plan.status.months
      .map((m) => {
        const tab = plan.tabs.find((t) => t.title === m.tab)!;
        const lines = monthLines(plan, m, program).map((line, i) => ({ ...line, tag: tagOn(tab, m.lines[i]!.row) }));
        return { key: monthKey(m), name: monthAndYear(m), lines };
      })
      .reverse(),
  };
}
