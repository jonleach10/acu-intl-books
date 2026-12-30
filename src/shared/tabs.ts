// Monthly tabs are named "(N) Month YYYY", e.g. "(7) July 2026".

import { fillTemplate } from "./config";
import { MONTH_NAMES } from "./dates";

/** The hidden tab each new month tab is copied from. Its Category column holds the dropdown of the program's Categories. */
export const TEMPLATE_TAB = "Template";

const TAB_TEMPLATE = "({n}) {month} {year}";
const MONTH_TAB = /^\((\d{1,2})\) ([A-Za-z]+) (\d{4})$/;

export function monthTabTitle(year: number, month: number): string {
  return fillTemplate(TAB_TEMPLATE, year, month);
}

/** Month and year from a tab title, or null if it is not a well-formed month tab. */
export function parseMonthTab(title: string): { year: number; month: number } | null {
  const m = MONTH_TAB.exec(title.trim());
  if (!m) return null;
  const month = Number(m[1]);
  if (MONTH_NAMES[month - 1] !== m[2]) return null;
  return { year: Number(m[3]), month };
}
