// Two years' finance sheets open at once: the months of both, a run over both, January's page with a Category set and its
// undo offered, and a list of finance sheets with something to fix, on Months and on Settings.
// And a finished year, for reading.

import type { Viewport } from "../browser";
import type { Scene } from "../scenes";
import { MAC, MONTHS_READ, open, press, see, shot } from "./steps";

const PHONE: Viewport = { width: 390, height: 844 };
const NEW_YEAR = "2027 so far";
const NO_OPEN_YEAR = "The Finance sheets tab has no open year. Call support.";
const LIST_TO_FIX = "The tool spreadsheet's list of finance sheets needs fixing.";

/** 2025 under the list of months, opened, then March 2025 and back. */
const finishedYear = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "finished-year",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    see("Finished on 20.02.2026"),
    shot(`${name}-closed`),
    press("2025"),
    see("7 bank lines, 1 with no receipt"),
    shot(`${name}-opened`),
    press("March"),
    see("2025 was finished on 20.02.2026."),
    see("7 bank lines: 5 have a receipt, 1 needs none and 1 has none."),
    shot(`${name}-march`),
    press("Show All Months"),
    see("7 bank lines, 1 with no receipt"),
    shot(`${name}-back`),
  ],
});

/** March 2025 opened for changes, a Category set in it, the reminder on Months, and closed again with what changed. */
const openMonth = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "finished-year-to-open",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    press("2025"),
    press("March"),
    see("To change something in it, open it first."),
    shot(`${name}-finished`),
    press("Open for Changes"),
    see("Open March 2025 for changes?"),
    shot(`${name}-asks`),
    press("Open for Changes"),
    see("Select a bank line to change it."),
    press("Muster Café"),
    see("Nothing to save yet."),
    { do: "fill", role: "combobox", name: "Category", text: "off" },
    { do: "click", role: "option", name: "Office Supplies" },
    press("Save"),
    see("Saved. Its Category is Office Supplies now."),
    see("Nothing left to save."),
    shot(`${name}-saved`),
    press("Show All Months"),
    see("March is open for changes"),
    shot(`${name}-reminder`),
    press("Go to March 2025"),
    press("Close Month"),
    see("Changed Category for Muster Café, 17.03.2025, €21.09, March"),
    shot(`${name}-closes`),
    press("Close Month"),
    see("March 2025 is closed. 1 change was made."),
    shot(`${name}-closed`),
  ],
});

/** A receipt that turned up late, filed on March 2025's line that has none. */
const fileInOpenMonth = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "finished-year-to-file",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    press("2025"),
    press("March"),
    press("Open for Changes"),
    press("Open for Changes"),
    see("Select a bank line to change it."),
    press("Muster Café"),
    see("To file a receipt on this line, open the receipt on the Receipts page"),
    shot(`${name}-how`),
    { do: "click", role: "link", name: "Receipts" },
    // One from so long ago waits with the older ones.
    press("Go Through Older Ones"),
    see("Older receipts: 1 to go"),
    { do: "fill", role: "searchbox", name: "Vendor, date or amount", text: "21.09" },
    see("Muster Café"),
    shot(`${name}-search`),
    press("Pick This Line: Muster Café, 17.03.2025, €21.09"),
    see("Look at the total on the receipt first."),
    shot(`${name}-picked`),
    { do: "click", role: "checkbox", name: "I looked: the total is right" },
    press("Yes, File It"),
    see("1 receipt filed."),
    shot(`${name}-filed`),
    // Back on March's page, where the admin was.
    { do: "click", role: "link", name: "Months" },
    see("7 bank lines: 6 have a receipt and 1 needs none."),
    press("Close Month"),
    see("Filed the receipt for Muster Café, 17.03.2025, €21.09, March"),
    shot(`${name}-closes`),
  ],
});

/** The same receipt, whose file Google doesn't move: closing the month asks to finish it first. */
const halfFiledInOpenMonth = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "finished-year-half-filed",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    press("2025"),
    press("March"),
    press("Open for Changes"),
    press("Open for Changes"),
    see("Select a bank line to change it."),
    { do: "click", role: "link", name: "Receipts" },
    press("Go Through Older Ones"),
    { do: "fill", role: "searchbox", name: "Vendor, date or amount", text: "21.09" },
    press("Pick This Line: Muster Café, 17.03.2025, €21.09"),
    { do: "click", role: "checkbox", name: "I looked: the total is right" },
    press("Yes, File It"),
    see("Filing this receipt stopped half way."),
    { do: "click", role: "link", name: "Months" },
    press("Close Month"),
    see("1 receipt is on its bank line, but its file is still in the receipts inbox."),
    shot(name),
  ],
});

/** March 2025 while one of the list's three headers for it is misspelled. */
const headerToFix = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "finished-year-header-misspelled",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    press("2025"),
    press("March"),
    see('The Finance sheets tab has no header "Opened on". Call support.'),
    shot(name),
  ],
});

export const FINISHED_YEAR_SCENES: Scene[] = [
  halfFiledInOpenMonth("half-filed-in-open-month", MAC),
  halfFiledInOpenMonth("half-filed-in-open-month-phone", PHONE),
  headerToFix("open-month-header-to-fix", MAC),
  headerToFix("open-month-header-to-fix-phone", PHONE),
  fileInOpenMonth("file-in-open-month", MAC),
  fileInOpenMonth("file-in-open-month-phone", PHONE),
  finishedYear("finished-year", MAC),
  finishedYear("finished-year-phone", PHONE),
  openMonth("open-month", MAC),
  openMonth("open-month-phone", PHONE),
  {
    name: "finished-year-unreadable",
    setup: "finished-year-unreadable",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      see("October 2026"),
      press("2025"),
      see("Couldn't read the finance sheet for 2025."),
      see("Report a Problem"),
      shot("finished-year-unreadable"),
    ],
  },
];

export const YEARS_SCENES: Scene[] = [
  {
    name: "years-both",
    setup: "both-years",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      see(NEW_YEAR),
      see("January 2027"),
      see("December 2026"),
      shot("years-both"),
      press("Start"),
      see("Finished."),
      see("(1) January 2027: 1 row marked"),
      shot("years-both-run-finished"),
    ],
  },
  {
    name: "years-january",
    setup: "both-years",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      press("January 2027"),
      see("Show All Months"),
      press("Beispiel Books"),
      see("Nothing to save yet."),
      { do: "fill", role: "combobox", name: "Category", text: "off" },
      { do: "click", role: "option", name: "Office Supplies" },
      press("Save"),
      see("Saved. Its Category is Office Supplies now."),
      see("Nothing left to save."),
      shot("years-january-saved"),
    ],
  },
  {
    name: "years-to-fix",
    setup: "no-open-year",
    viewport: MAC,
    steps: [
      open,
      see(NO_OPEN_YEAR),
      see(LIST_TO_FIX),
      shot("years-to-fix"),
      { do: "click", role: "link", name: "Settings" },
      see("Needs Fixing"),
      see(NO_OPEN_YEAR),
      shot("years-to-fix-settings"),
    ],
  },
];
