// What the admin does to an item on a month's page: a label, a dismissal with its reason, the second item of a bank line,
// the month's closed items, one reopened, one whose reopening undoes a filing, one that somebody else changed since, and
// the buttons while a run is going and while Settings need fixing. Then an item in no month, and narrow windows.

import type { Viewport } from "../browser";
import type { Scene, SceneStep } from "../scenes";
import { MAC, MONTHS_READ, NARROW, open, press, see, shot } from "./steps";

const SLIM: Viewport = { width: 480, height: 900 };
const inOctober = (item: string): SceneStep[] => [
  open,
  see(MONTHS_READ),
  press("October 2026"),
  see("Show All Months"),
  press(item),
];
/** A recheck's proposal whose bank line isn't on the sheet. */
const PROPOSAL = "Mustermarkt, 22.10.2026";
const RECEIPT = "Fiktiv Druckerei";
const LINE = "Muster Café";
const because = (text: string): SceneStep => ({ do: "fill", role: "textbox", name: "Why does nothing need", text });
const REASON = "The bank line was entered twice";
const DISMISSED = "Dismissed. It's under Closed Items.";
const REOPENED = "Reopened. It has all its choices again.";
/** What a reopening by undo shows first. */
const PUTS_BACK = "What the undo puts back";

export const ITEM_SCENES: Scene[] = [
  {
    name: "item-label",
    setup: "loose-receipts",
    viewport: MAC,
    steps: [
      ...inOctober(LINE),
      see("No Label"),
      shot("item-opened"),
      press("Ask Someone"),
      see("Saved. Its label is Ask Someone now."),
      shot("item-labelled"),
      press("No Label"),
      see("Saved. It has no label now."),
      shot("item-label-off"),
    ],
  },
  {
    name: "item-dismiss",
    setup: "loose-receipts",
    viewport: MAC,
    steps: [
      ...inOctober(PROPOSAL),
      press("Dismiss..."),
      see("A dismissed item comes back only if it changes."),
      see("Say why before you dismiss it."),
      shot("item-dismiss-needs-reason"),
      because(REASON),
      see("Dismiss This Item"),
      shot("item-dismiss-reason"),
      press("Dismiss"),
      see(DISMISSED),
      see("Reopen..."),
      shot("item-dismissed"),
      press("Closed Items"),
      see("When"),
      see(REASON),
      shot("item-dismissed-listed"),
    ],
  },
  {
    // Two items on one bank line: the second is chosen and dismissed, and the first stays.
    name: "item-second-on-line",
    setup: "loose-receipts",
    viewport: MAC,
    steps: [
      ...inOctober("Beispielbahn"),
      see("Items on This Bank Line"),
      see("Dismiss..."),
      shot("item-two-on-line"),
      press("Possible Duplicate"),
      press("Dismiss..."),
      because("The trip was booked twice, and one was paid back"),
      see("Dismiss This Item"),
      shot("item-second-dismiss"),
      press("Dismiss"),
      see(DISMISSED),
      see("Reopen..."),
      shot("item-second-dismissed"),
    ],
  },
  {
    name: "item-reopen",
    setup: "closed-items",
    viewport: MAC,
    steps: [
      ...inOctober("Closed Items"),
      see("Filed in a run"),
      shot("closed-items"),
      press(PROPOSAL),
      press("Reopen..."),
      see("It comes back as an open item, with all its choices."),
      shot("item-reopen-asks"),
      press("Reopen"),
      see(REOPENED),
      see("Other Items, 1"),
      see("Dismiss..."),
      shot("item-reopened"),
    ],
  },
  {
    // The undo is held at its first write, so that the click is still on its way.
    name: "item-reopen-undoes",
    setup: "closed-items",
    viewport: MAC,
    steps: [
      ...inOctober("Closed Items"),
      press(RECEIPT),
      press("Reopen..."),
      see(PUTS_BACK),
      see("Clears Receipt, reopens what it closed"),
      shot("item-reopen-undo"),
      { do: "hold", step: 1 },
      press("Reopen"),
      see("Undoing the change and reopening the item..."),
      shot("item-reopen-going"),
      { do: "release" },
      see(REOPENED),
      see("May be for this line"),
      see("No Label"),
      shot("item-reopened-by-undo"),
    ],
  },
  {
    name: "item-changed-since",
    setup: "item-changes",
    viewport: MAC,
    steps: [
      ...inOctober(RECEIPT),
      press("Waiting for the Vendor"),
      see("This item has changed. Here is how it is now."),
      shot("item-changed-since"),
    ],
  },
  {
    name: "item-run-going",
    setup: "held-by-support",
    viewport: MAC,
    steps: [...inOctober(LINE), see("Label is unavailable. A run is going"), shot("item-run-going")],
  },
  {
    name: "item-settings-need-fixing",
    setup: "settings-need-fixing",
    viewport: MAC,
    steps: [...inOctober(LINE), see("Label is unavailable. "), shot("item-settings-need-fixing")],
  },
  {
    name: "item-in-no-month",
    setup: "loose-receipts",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      press("October Receipts, open to anyone"),
      press("Dismiss..."),
      because("The admin shared it with the group"),
      press("Dismiss"),
      see("Dismissed."),
      see("Reopen..."),
      shot("item-in-no-month-dismissed"),
    ],
  },
  {
    name: "item-narrow",
    setup: "closed-items",
    viewport: NARROW,
    steps: [
      ...inOctober("Closed Items"),
      press(RECEIPT),
      press("Reopen..."),
      see(PUTS_BACK),
      shot("item-reopen-undo-narrow"),
    ],
  },
  {
    name: "item-slim",
    setup: "loose-receipts",
    viewport: SLIM,
    steps: [
      ...inOctober(PROPOSAL),
      press("Dismiss..."),
      because(REASON),
      see("A dismissed item comes back only if it changes."),
      shot("item-dismiss-slim"),
      press("Dismiss"),
      see(DISMISSED),
      press("Closed Items"),
      see(REASON),
      shot("closed-items-slim"),
    ],
  },
];
