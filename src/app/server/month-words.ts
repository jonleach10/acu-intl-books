// Words about months that the months screen, a month's bank lines and the needs-attention list share, so they say the
// same thing. Pure.

import { scrubBankIds } from "../../shared/bank-ids";
import { cashTabYear } from "../../shared/cash-book/layout";
import { type CalendarDate, MONTH_NAMES } from "../../shared/dates";
import type { YearMonth } from "../../shared/items/line";
import type { Program } from "../../shared/program";
import { formatDateFor, formatMoneyFor } from "../../shared/program-format";
import { parseMonthTab } from "../../shared/tabs";
import type { MonthGap } from "./month-status";

/** A month's state, or a bank line's. */
export const STATE_LABELS = { done: "Done", waiting: "Waiting", "needs-you": "Needs You" } as const;

export function monthName(month: number): string {
  return MONTH_NAMES[month - 1]!;
}

/** "October 2026". */
export function monthAndYear({ year, month }: YearMonth): string {
  return `${monthName(month)} ${year}`;
}

/** A click on a line of a finished year whose month isn't open for changes, or not any more. */
export const monthWasClosed = (month: string): string => `${month} was closed. Open it again to change it.`;

/** "October", "October and November", or with their years when they aren't all of one. */
export function monthsInWords(months: readonly YearMonth[]): string {
  const oneYear = new Set(months.map((m) => m.year)).size === 1;
  const names = months.map((m) => (oneYear ? monthName(m.month) : monthAndYear(m)));
  const last = names.at(-1) ?? "";
  return names.length < 2 ? last : `${names.slice(0, -1).join(", ")} and ${last}`;
}

/** "2026-10", for the selection in the address. */
export function monthKey({ year, month }: YearMonth): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

export function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * A gap with no row, a sentence for each of its parts. A gap of a month with no tab of its own shows under another
 * month (`shownUnder`), so it names its month first.
 */
export function gapSentences(
  program: Pick<Program, "moneyFormat" | "dateFormat">,
  shownUnder: YearMonth,
  g: MonthGap,
): string[] {
  const parts: string[] = [];
  if (g.leftCents > 0) parts.push(`Cash unaccounted: ${formatMoneyFor(program, g.leftCents)}.`);
  if (g.shortCents > 0) {
    parts.push(`Cash receipts are ${formatMoneyFor(program, g.shortCents)} more than the cash withdrawn.`);
  }
  const n = g.withoutReceipt.length;
  if (n > 0) parts.push(`${plural(n, "cash payment")} ${n === 1 ? "has" : "have"} no receipt.`);
  if (g.unread.length > 0) parts.push(unreadSentence(program, g.unread));
  const own = g.year === shownUnder.year && g.month === shownUnder.month ? "" : `${monthAndYear(g)}: `;
  return parts.map((p) => own + p);
}

/** For each open year whose finance sheet has month tabs and no Cash tab. The view over the sheets puts its year in each title. */
export function noCashTab(monthTabs: readonly { title: string }[], cashTabs: readonly { title: string }[]): string[] {
  const withCash = cashTabs.map(({ title }) => cashTabYear(title));
  if (withCash.includes(null)) return [];
  const years = [...new Set(monthTabs.flatMap(({ title }) => parseMonthTab(title)?.year ?? []))].sort((a, b) => a - b);
  return years
    .filter((year) => !withCash.includes(year))
    .map((year) => `The finance sheet for ${year} has no Cash tab, so its cash isn't here.`);
}

const FILE_CASH =
  "Look in Receipts for those that were paid in cash. If something on the Cash tab is wrong or missing, ask support.";
const ASK_ABOUT_CASH =
  "A cash withdrawal may be missing, or an amount may be wrong. Ask support to look at the Cash tab.";

/**
 * What to do about a month's cash; null when all that is wrong is an amount that can't be read, whose own sentence says it.
 * Where the year beside it isn't open, cash withdrawn before New Year and spent after it can show with nothing wrong: then
 * a correction would do harm. Open years that follow each other are counted across, and there is nothing to ask.
 */
export function cashNextStep(
  g: Pick<MonthGap, "year" | "month" | "leftCents" | "shortCents" | "withoutReceipt" | "notCounted">,
  today: CalendarDate,
): string | null {
  if (g.leftCents === 0 && g.shortCents === 0 && g.withoutReceipt.length === 0) return null;
  const { before, after } = g.notCounted;
  const isSpentAfter = g.leftCents > 0 && today.year > g.year && after;
  const year = isSpentAfter ? g.year : g.shortCents > 0 && g.month === 1 && before ? g.year - 1 : null;
  if (year !== null)
    return `Cash withdrawn in ${year} and spent in ${year + 1} can show in both years for now. Ask support before you change anything.`;
  // A receipt that is filed uses cash up, so it helps no month whose payments come to more than its cash.
  if (g.leftCents === 0 && g.withoutReceipt.length === 0) return ASK_ABOUT_CASH;
  if (g.shortCents === 0 || !before) return FILE_CASH;
  // Cash from before New Year can be spent in any later month, but by then it's as likely that a line is missing.
  return `If the cash was withdrawn in ${g.year - 1}, ask support before you change anything. Otherwise: ${FILE_CASH}`;
}

/**
 * Which months a month's cash is counted over, when they are of more than one year. Not over every open finance sheet: one
 * may have no Cash tab, or stand apart because a year between them is missing.
 */
export function cashAcross({ across }: Pick<MonthGap, "across">): string | null {
  return across && `Cash is counted from ${monthAndYear(across.from)} to ${monthAndYear(across.to)}.`;
}

/** How many lines a sentence names before it counts the rest. */
const NAMED_AT_MOST = 3;

/** Names the lines whose amount can't be read: no figure has them, and nothing else on the screen says so. */
function unreadSentence(program: Pick<Program, "dateFormat">, unread: MonthGap["unread"]): string {
  const named = unread.slice(0, NAMED_AT_MOST).map(({ on, vendor, date }) => {
    const name = scrubBankIds(vendor).trim();
    return `the ${on}${name === "" ? "" : ` ${name}`}${date === null ? "" : ` on ${formatDateFor(program, date)}`}`;
  });
  const rest = unread.length - named.length;
  const all = rest === 0 ? named : [...named, `${plural(rest, "more line")}`];
  const lines = all.length === 1 ? all[0]! : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
  return unread.length === 1
    ? `The amount of ${lines} can't be read. Ask support to correct it.`
    : `The amounts of ${lines} can't be read. Ask support to correct them.`;
}
