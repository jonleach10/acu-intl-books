// The months screen's data: each month tab's state, its bank lines and how many are in each state, the tiles for the year
// so far, and the notes for gaps with no row. The month status planner works them out from the cells read
// here; this file reads the sheet and puts the result into words and the program's money and date format.

import type { MonthLine, MonthsView, Tiles } from "../api";
import type { SpreadsheetTarget } from "../../shared/config";
import type { CalendarDate } from "../../shared/dates";
import type { Program } from "../../shared/program";
import { formatDateFor, formatMoneyFor } from "../../shared/program-format";
import type { TabCells } from "../../shared/sheet-cells";
import { finishedYears } from "./finished-years";
import { cashReceipts } from "./cash";
import { itemsView } from "./item-answers";
import { type ItemsInput, type ItemsPlan, planItems } from "./items";
import { monthLines } from "./month-lines";
import { type Counts, type MonthStatus, type MonthStatusPlan, planMonthStatus } from "./month-status";
import { dayOf, readTabs, type SheetReads } from "./month-tabs";
import { gapSentences, monthAndYear, monthKey, monthName, noCashTab, plural, STATE_LABELS } from "./month-words";
import type { RecordLine } from "../../shared/payment-side";
import type { StoredItems } from "./stored-items";

type Format = ItemsInput["program"] & Partial<Pick<Program, "financeSheets">>;

/**
 * Reads every month tab of the open finance sheets, and their Cash tabs, then the stored items and the import record. One
 * plan makes the counts, each month's bank lines and the needs-attention list. `now` gives today, on this Mac's calendar:
 * the day they were read on, and the day the receipt wait is counted to. `record` reads the import record, wherever it is;
 * without it there is none. Reads only.
 */
export async function readMonths(
  sheets: SheetReads,
  target: Pick<SpreadsheetTarget, "isProduction">,
  now: Date,
  program: Format,
  stored: () => Promise<StoredItems>,
  record: () => Promise<RecordLine[]> = async () => [],
): Promise<MonthsView> {
  const { monthTabs, cashTabs } = await readTabs(sheets);
  // After the sheets: what a run raises for a line it has just read is then in the list.
  const [{ lines, missing, unread }, recorded] = await Promise.all([stored(), record()]);
  const today = dayOf(now);
  const list = planItems({ monthTabs, cashTabs, lines, program, today, record: recorded });
  const noTab = noCashTab(monthTabs, cashTabs);
  const y = list.status.year;
  return {
    sheet: target.isProduction ? "finance sheet" : "test copy",
    readOn: formatDateFor(program, today),
    year:
      y === null
        ? null
        : tiles(program, y.counts, {
            scope: `${y.year} so far`,
            bankLinesNote:
              y.firstMonth === y.lastMonth
                ? monthName(y.lastMonth)
                : `${monthName(y.firstMonth)} to ${monthName(y.lastMonth)}`,
            needsYouNote: y.monthsNeedingYou === 0 ? "" : `In ${plural(y.monthsNeedingYou, "month")}`,
          }),
    months: list.status.months.map((m) => monthLine(program, list, m)),
    items: itemsView(list, { missing, unread }),
    cash: {
      months: list.cash,
      receipts: cashReceipts(list.open),
      ...(noTab.length === 0 ? {} : { noTab }),
    },
    finishedYears: finishedYears(program),
  };
}

/** The month tabs and the Cash tabs as read, their status with no stored items, and the day it counts to. */
export interface MonthsRead {
  plan: MonthStatusPlan;
  today: CalendarDate;
  monthTabs: TabCells[];
  cashTabs: TabCells[];
}

/** Reads the month tabs and the Cash tabs, and works out their status as of `now`'s day. Reads only. */
export async function readMonthStatus(
  sheets: SheetReads,
  now: Date,
  program: Pick<Program, "waitForReceiptDays" | "cashWithdrawalCategory">,
): Promise<MonthsRead> {
  const { monthTabs, cashTabs } = await readTabs(sheets);
  const today = dayOf(now);
  const plan = planMonthStatus({
    monthTabs,
    cashTabs,
    waitForReceiptDays: program.waitForReceiptDays,
    cashWithdrawalCategory: program.cashWithdrawalCategory,
    today,
  });
  return { plan, today, monthTabs, cashTabs };
}

function monthLine(program: Format, plan: ItemsPlan, m: MonthStatus): MonthLine {
  const firstWait = plan.firstWaits.get(monthKey(m));
  return {
    tab: m.tab,
    name: monthAndYear(m),
    key: monthKey(m),
    state: m.state,
    stateLabel: STATE_LABELS[m.state],
    bankLines: m.counts.bankLines,
    done: m.counts.done,

    waiting: m.counts.waiting,
    needsYou: m.counts.needsYou,
    missingAmount: formatMoneyFor(program, m.counts.missingCents),
    notes: m.gaps.flatMap((g) => gapSentences(program, m, g)),
    lines: monthLines(plan, m, program),
    firstWait: firstWait === undefined ? null : formatDateFor(program, firstWait),
  };
}

function tiles(program: Format, c: Counts, words: Pick<Tiles, "scope" | "bankLinesNote" | "needsYouNote">): Tiles {
  // Rounded down, so a year with one line left never shows 100%.
  const donePercent = c.bankLines === 0 ? 0 : Math.floor((c.done * 100) / c.bankLines);
  return {
    scope: words.scope,
    bankLines: c.bankLines,
    bankLinesNote: words.bankLinesNote,
    done: c.done,
    donePercent,
    doneNote: c.bankLines === 0 ? "No bank lines yet" : `${donePercent}% of bank lines`,
    waiting: c.waiting,
    waitingNote: `No receipt yet, booked in the last ${plural(program.waitForReceiptDays, "day")}`,
    needsYou: c.needsYou,
    needsYouNote: words.needsYouNote,
    missingAmount: formatMoneyFor(program, c.missingCents),
    missingNote: plural(c.missing, "bank line"),
  };
}
