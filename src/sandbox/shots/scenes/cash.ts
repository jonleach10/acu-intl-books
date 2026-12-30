// Cash: cash withdrawn in one month and spent in the next, and a payment whose amount can't be read, beside a line whose
// N/A is from an earlier Category. Then a month's cash opened: with cash left, in its own year and in the next, with a
// receipt that waits and its place on the Receipts screen, with more receipts than cash, and with a payment without one.

import type { Viewport } from "../browser";
import type { Scene, SceneStep } from "../scenes";
import type { Setup } from "../stage";
import { MAC, MONTHS_READ, open, press, see, shot } from "./steps";

/** Narrow enough for the cash to have no columns. */
const SLIM: Viewport = { width: 480, height: 900 };

/** Opens the Cash page, and September on it. */
const TO_PAGE: SceneStep[] = [open, see(MONTHS_READ), { do: "click", role: "link", name: "Cash" }, see("Balanced")];
const SEPTEMBER: SceneStep[] = [press("September 2026"), see("Cash Receipts Still Waiting, 1")];

/** Opens a month's cash. */
const toCash = (month: string): SceneStep[] => [
  open,
  see(MONTHS_READ),
  press(month),
  see("Show All Months"),
  press(`Cash, ${month}`),
  see("The item stays open and still counts."),
];
const TO_CASH = toCash("September 2026");
const cashOpened = (name: string, setup: Setup, ...says: string[]): Scene => ({
  name,
  setup,
  viewport: MAC,
  steps: [...TO_CASH, ...says.map(see), shot(name)],
});
const WAITING = "Beispiel Kiosk, 12.10.2026, €8.40";

export const CASH_SCENES: Scene[] = [
  cashOpened("cash-opened", "finished-demo", "Together", "Look in Receipts for those that were paid in cash."),
  cashOpened("cash-over-new-year", "new-year", "Cash withdrawn in 2026 and spent in 2027 can show in both years"),
  {
    // The planted cash-carry-over, with every gap filled by hand. Cash withdrawn on 29.09 is spent on 30.09 and
    // 02.10, so October has a Cash payment and no withdrawal: October selected, Done, with no cash note.
    name: "cash-carry-over",
    setup: "all-done",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      press("October 2026"),
      see("Show All Months"),
      see("Nothing is left in October 2026."),
      shot("cash-carry-over"),
    ],
  },
  {
    // Nothing else is open in September: without these two, it would be Done.
    name: "typed-by-hand",
    setup: "typed-by-hand",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      see("The amount of the cash line Muster Wochenmarkt on 30.09.2026 can't be read."),
      shot("cash-amount-unread-months"),
      press("September 2026"),
      see("Show All Months"),
      press("Cash, September 2026"),
      see("Ask support to correct it."),
      shot("cash-amount-unread"),
      press("Cash, September 2026"),
      press("Account Management"),
      see("Its N/A is from an earlier Category that needed no receipt."),
      shot("line-old-mark"),
      press("Finished Lines"),
      press("Muster Stadtwerke"),
      see("Its date or its amount can't be read, so its Category can't be set here. Ask support to correct it first."),
      shot("line-amount-unread"),
    ],
  },
  {
    name: "cash-receipt-waits",
    setup: "receipts-cash",
    viewport: MAC,
    steps: [
      ...TO_CASH,
      see("Cash Payments With No Receipt, 1"),
      see("Cash Receipts Still Waiting, 1"),
      shot("cash-receipt-waits"),
      { do: "click", role: "link", name: WAITING },
      see("It was paid in cash, so no bank line fits."),
      shot("cash-receipt-in-its-place"),
    ],
  },
  {
    // Both years' sheets are open, so a payment of January is among what used December's cash.
    name: "cash-both-years",
    setup: "both-years",
    viewport: MAC,
    steps: [...toCash("December 2026"), see("Cash unaccounted: €20.00."), see("02.01.2027"), shot("cash-both-years")],
  },
  cashOpened("cash-over", "cash-over", "Cash receipts are €12.30 more than the cash withdrawn."),
  cashOpened("cash-no-receipt", "cash-no-receipt", "1 cash payment has no receipt."),
  {
    name: "cash-opened-slim",
    setup: "receipts-cash",
    viewport: SLIM,
    steps: [...TO_CASH, see("Cash Receipts Still Waiting, 1"), shot("cash-opened-slim")],
  },
  {
    // October's cash was only spent, and all of it was withdrawn before.
    name: "cash-page",
    setup: "receipts-cash",
    viewport: MAC,
    steps: [
      ...TO_PAGE,
      shot("cash-page"),
      ...SEPTEMBER,
      shot("cash-page-opened"),
      press("October 2026"),
      see("No cash was withdrawn in this month."),
      shot("cash-page-balanced"),
    ],
  },
  {
    name: "cash-page-years",
    setup: "both-years",
    viewport: MAC,
    steps: [...TO_PAGE, see("January 2027"), shot("cash-page-years")],
  },
  {
    name: "cash-page-slim",
    setup: "receipts-cash",
    viewport: SLIM,
    steps: [...TO_PAGE, ...SEPTEMBER, shot("cash-page-slim")],
  },
];
