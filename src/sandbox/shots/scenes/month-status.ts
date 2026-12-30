// Month status: a month selected, September's cash note, every month Done, and a month only Waiting.

import type { Scene } from "../scenes";
import { CASH_NOTE, MAC, MONTHS_READ, open, press, see, shot } from "./steps";

export const MONTH_STATUS_SCENES: Scene[] = [
  {
    // A Needs You month opened with no stored items, and the way back to the list.
    name: "month-selected",
    setup: "finished-demo",
    viewport: MAC,
    steps: [open, see(MONTHS_READ), press("October 2026"), see("Show All Months"), shot("month-selected")],
  },
  {
    // Every row filled by hand, but September's cash isn't on the Cash tab: Needs You with no bank line that does.
    name: "month-cash-note",
    setup: "rows-done-cash-open",
    viewport: MAC,
    steps: [open, see(MONTHS_READ), see(CASH_NOTE), shot("month-cash-note")],
  },
  {
    // Every gap filled by hand: every month Done.
    name: "months-all-done",
    setup: "all-done",
    viewport: MAC,
    steps: [open, see(MONTHS_READ), see("100% of bank lines"), shot("months-all-done")],
  },
  {
    // Only the two bank lines still in their receipt wait lack a receipt: October Waiting, September Done. The demo's
    // 52 bank lines at seed 1, two waiting: 96% done, rounded down.
    name: "month-waiting-only",
    setup: "waiting-only",
    viewport: MAC,
    steps: [open, see(MONTHS_READ), see("96% of bank lines"), shot("month-waiting-only")],
  },
];
