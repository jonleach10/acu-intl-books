// The finance sheets' month tabs and Cash tabs, as the app reads them: all of them for the months screen, or only those
// some items are worked out from. Reads only, and no tab twice.

import { CASH_TAB, hasCashLayout } from "../../shared/cash-book/layout";
import type { CalendarDate } from "../../shared/dates";
import type { Subject } from "../../shared/items/key";
import type { YearMonth } from "../../shared/items/line";
import type { SheetsPorts } from "../../shared/ports";
import type { TabCells } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";

export type SheetReads = Pick<SheetsPorts, "listTabs" | "readTabs">;

export interface TabsRead {
  monthTabs: TabCells[];
  /** Each sheet's that has one, `Cash 2027` in the view over them; none when they weren't asked for. */
  cashTabs: TabCells[];
  /** The months whose tab is there and wasn't read. */
  otherMonths: YearMonth[];
}

/**
 * Lists the tabs, then reads every month tab and Cash tab, or given `about`, only the tabs its subjects need, all in one
 * request to each finance sheet. A bank line needs its own tab. A month's cash needs them all: each payment uses up the
 * oldest cash first, whatever its month.
 */
export async function readTabs(
  sheets: SheetReads,
  about?: (tabMonths: readonly YearMonth[]) => readonly Subject[],
): Promise<TabsRead> {
  const tabs = (await sheets.listTabs()).map(({ title }) => ({ title, month: parseMonthTab(title) }));
  const subjects = about?.(tabs.flatMap((t) => t.month ?? []));
  const all = subjects === undefined || subjects.some((s) => s.type === "month");
  const titles: string[] = [];
  const otherMonths: YearMonth[] = [];
  for (const { title, month } of tabs) {
    if (month === null) {
      if (all && hasCashLayout(title)) titles.push(title);
    } else if (all || subjects.some((s) => s.type === "row" && s.tab === title)) titles.push(title);
    else otherMonths.push(month);
  }
  const read = await sheets.readTabs(titles);
  return {
    monthTabs: read.filter((t) => !hasCashLayout(t.title)),
    cashTabs: read.filter((t) => hasCashLayout(t.title)),
    otherMonths,
  };
}

/** Whether `readTabs` for all of them reads this tab, by its title in its own finance sheet, where Cash has no year. */
export function isReadForMonths(title: string): boolean {
  return title === CASH_TAB || parseMonthTab(title) !== null;
}

/** The day on this Mac's calendar. */
export function dayOf(now: Date): CalendarDate {
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}
