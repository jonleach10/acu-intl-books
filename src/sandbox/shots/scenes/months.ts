// The months screen: at the Mac's width, a narrow one and one narrow enough to stack the table, and when
// the sheet can't be read.

import type { Scene } from "../scenes";
import { CASH_NOTE, MAC, MONTHS_READ, NARROW, open, see, shot, STACKED, YEAR } from "./steps";

export const MONTHS_SCENES: Scene[] = [
  {
    // The year's tiles, and both demo months Needs You; September's cash shows as a note.
    name: "months",
    setup: "finished-demo",
    viewport: MAC,
    steps: [open, see(MONTHS_READ), see(YEAR), see(CASH_NOTE), shot("months")],
  },
  {
    name: "months-narrow",
    setup: "finished-demo",
    viewport: NARROW,
    steps: [open, see(MONTHS_READ), see(YEAR), shot("months-narrow")],
  },
  {
    name: "months-stacked",
    setup: "finished-demo",
    viewport: STACKED,
    steps: [open, see(MONTHS_READ), see(YEAR), shot("months-stacked")],
  },
];

export const MONTHS_UNREADABLE_SCENES: Scene[] = [
  {
    name: "months-unreadable",
    setup: "sheet-unreadable",
    viewport: MAC,
    steps: [open, see("Couldn't read the sheet."), see("The months couldn't be read"), shot("months-unreadable")],
  },
];
