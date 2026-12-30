// A month's page: its gaps and loose receipts, a receipt picked and the lines it names marked, a copy of a filed one, a
// line opened, the folds open, a month only waiting, a finished month, the items unread, a read that failed, narrow
// windows, and Months with the items unread and with one in no month.

import type { Scene, SceneStep } from "../scenes";
import type { Viewport } from "../browser";
import { MAC, MONTHS_READ, NARROW, open, press, see, shot } from "./steps";

const openMonth = (name: string): SceneStep[] => [open, see(MONTHS_READ), press(name), see("Show All Months")];
/** Too narrow for the five columns of a bank line. */
const SLIM: Viewport = { width: 480, height: 900 };
const FITS = "May be for this line";
const COPY = "May be a copy of this receipt";

export const MONTH_PAGE_SCENES: Scene[] = [
  {
    name: "month-page",
    setup: "loose-receipts",
    viewport: MAC,
    steps: [
      ...openMonth("October 2026"),
      see("before October 2026 is done"),
      see("Loose Receipts, "),
      see("Other Items, 1"),
      see("The first needs you from 05.11.2026."),
      shot("month-page"),
      press("Fiktiv Druckerei"),
      see(FITS),
      see("tell support which line it is."),
      shot("month-page-picked"),
      press("Fiktiv Druckerei"),
      press("Muster Stadtwerke"),
      see("Put the receipt in the receipts inbox in Google Drive"),
      see("Waiting for the Vendor"),
      shot("month-page-line-opened"),
    ],
  },
  {
    // A copy of a filed receipt names a finished line, so picking it opens that fold.
    name: "month-page-folds",
    setup: "loose-receipts",
    viewport: MAC,
    steps: [
      ...openMonth("October 2026"),
      press("Lines Waiting"),
      see("Needs you from 05.11.2026"),
      press("Beispiel Bäckerei, 24.10.2026"),
      see(COPY),
      shot("month-page-folds-open"),
    ],
  },
  {
    // September's cash, and a receipt that names two lines.
    name: "month-page-cash",
    setup: "loose-receipts",
    viewport: MAC,
    steps: [
      ...openMonth("September 2026"),
      see("Unaccounted"),
      press("Muster Café, 13.09.2026"),
      see(FITS),
      shot("month-page-two-lines-marked"),
    ],
  },
  {
    name: "month-page-waiting",
    setup: "waiting-only",
    viewport: MAC,
    steps: [...openMonth("October 2026"), see("Nothing in October 2026 needs you yet."), shot("month-page-waiting")],
  },
  {
    name: "month-page-done",
    setup: "all-done",
    viewport: MAC,
    steps: [...openMonth("September 2026"), see("Nothing is left in September 2026."), shot("month-page-done")],
  },
  {
    name: "month-page-items-unread",
    setup: "items-unreadable",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      see("Not Known"),
      shot("months-items-unread"),
      press("September 2026"),
      see("September 2026 may have items that couldn't be read."),
      see("The Needs attention tab can't be read"),
      shot("month-page-items-unread"),
    ],
  },
  {
    name: "month-page-narrow",
    setup: "loose-receipts",
    viewport: NARROW,
    steps: [...openMonth("October 2026"), press("Fiktiv Druckerei"), see(FITS), shot("month-page-narrow")],
  },
  {
    name: "month-page-slim",
    setup: "loose-receipts",
    viewport: SLIM,
    steps: [
      ...openMonth("October 2026"),
      press("Muster Stadtwerke"),
      see("It has no receipt yet."),
      shot("month-page-slim"),
      press("Beispiel Bäckerei, 24.10.2026"),
      see(COPY),
      shot("month-page-slim-copy"),
    ],
  },
  {
    // The page stays when it can't be read again, with what was picked.
    name: "month-page-read-failed",
    setup: "months-read-once",
    viewport: MAC,
    steps: [
      ...openMonth("October 2026"),
      press("Muster Café"),
      see("It has no receipt yet."),
      press("Read Again"),
      see("This page shows what was read on 02.11.2026."),
      see("What Still Works"),
      shot("month-page-read-failed"),
    ],
  },
  {
    name: "months-no-month",
    setup: "loose-receipts",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      see("1 item is in no month, so no month's page lists it."),
      press("October Receipts, open to anyone"),
      see("Demo drive"),
      shot("months-no-month"),
    ],
  },
];
