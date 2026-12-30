// A receipt with no row: Wait for the Bank. Pure. The item waits from its Wait from date for
// the program's wait for the bank (5 days by default), and needs the admin again on Wait from plus the wait. A
// renewal counts from today, as often as the admin chooses. A blank Wait from counts from the
// date the item was added: the caller passes that date.

import { addDays, type CalendarDate } from "../dates";

/** The day the item needs the admin again: Wait from plus the wait. */
export function waitingUntil(waitFrom: CalendarDate, days: number): CalendarDate {
  return addDays(waitFrom, days);
}

/** A renewal: Wait from is today, and the item waits until today plus the wait. */
export function renewWait(today: CalendarDate, days: number): { waitFrom: CalendarDate; until: CalendarDate } {
  return { waitFrom: today, until: waitingUntil(today, days) };
}
