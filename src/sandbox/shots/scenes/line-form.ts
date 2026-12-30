// Setting a bank line's Category and Tag on a month's page: one with none chosen by typing its start and saved, what the
// vendor rules give, a finished line changed, a line opened while another is saved, one that somebody changed since, a
// half-saved one, a save undone, Save while a run is going and while the Categories can't be read, and narrow windows.

import type { Viewport } from "../browser";
import type { Scene, SceneStep } from "../scenes";
import { MAC, MONTHS_READ, NARROW, open, press, see, shot } from "./steps";

const SLIM: Viewport = { width: 480, height: 900 };
const inOctober = (line: string): SceneStep[] => [
  open,
  see(MONTHS_READ),
  press("October 2026"),
  see("Show All Months"),
  press(line),
];
/** No vendor rule names it (plant-lines.ts), and it has its receipt. */
const CHEMIST = "Muster Apotheke";
/** Its vendor rule gives one that the line hasn't, and it has no receipt either. */
const UTILITY = "Muster Stadtwerke";
/** Open with no change planted: the demo's own. */
const CAFE = "Muster Café";
const typeCategory = (text: string): SceneStep => ({ do: "fill", role: "combobox", name: "Category", text });
const choose = (name: string): SceneStep => ({ do: "click", role: "option", name });
const NOTHING_YET = "Nothing to save yet.";
/** The months are read again too, so the line is counted as finished. */
const saveMedical: SceneStep[] = [
  typeCategory("me"),
  choose("Medical"),
  press("Save"),
  see("Saved. Its Category is Medical now."),
  see("15 items left"),
  see("Nothing left to save."),
];

export const LINE_FORM_SCENES: Scene[] = [
  {
    // The save is held at its write, so that it is still on its way.
    name: "line-category",
    setup: "lines-to-set",
    viewport: MAC,
    steps: [
      ...inOctober(CHEMIST),
      see(NOTHING_YET),
      see("No Label"),
      shot("line-no-category"),
      { do: "click", role: "combobox", name: "Category" },
      see("Office Supplies"),
      shot("line-category-list"),
      typeCategory("me"),
      see("Medical"),
      shot("line-category-typed"),
      choose("Medical"),
      { do: "hold", step: 1 },
      press("Save"),
      see("Saving..."),
      shot("line-category-saving"),
      { do: "release" },
      see("Saved. Its Category is Medical now."),
      see("Nothing left to save."),
      shot("line-category-saved"),
    ],
  },
  {
    name: "line-rules",
    setup: "lines-to-set",
    viewport: MAC,
    steps: [
      ...inOctober(UTILITY),
      see("The vendor rules give this bank line Utilities."),
      see("No Label"),
      shot("line-rules-give"),
      press("Save Utilities"),
      see("Saved. Its Category is Utilities now."),
      see("Nothing left to save."),
      shot("line-rules-saved"),
    ],
  },
  {
    name: "line-finished",
    setup: "lines-to-set",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      press("October 2026"),
      press("Finished Lines"),
      press("Fiktiv Software"),
      see(NOTHING_YET),
      shot("line-finished-opened"),
      typeCategory("off"),
      choose("Office Supplies"),
      press("Excursion"),
      see("It is Software until you save."),
      shot("line-finished-picked"),
      press("Save"),
      see("Saved. Its Category is Office Supplies now. Its tag is Excursion now."),
      see("Nothing left to save."),
      shot("line-finished-saved"),
    ],
  },
  {
    name: "line-next-meanwhile",
    setup: "lines-to-set",
    viewport: MAC,
    steps: [
      ...inOctober(CHEMIST),
      typeCategory("me"),
      choose("Medical"),
      { do: "hold", step: 1 },
      press("Save"),
      see("Saving..."),
      press(UTILITY),
      see("The vendor rules give this bank line Utilities."),
      typeCategory("rent"),
      choose("Rent"),
      see("Save is unavailable. The app is still busy with your last click."),
      shot("line-next-meanwhile"),
      { do: "release" },
      see("Saved. Its Category is Medical now."),
      shot("line-next-after"),
    ],
  },
  {
    name: "line-changed-since",
    setup: "line-changes",
    viewport: MAC,
    steps: [
      ...inOctober(CHEMIST),
      typeCategory("house"),
      choose("House Items"),
      press("Save"),
      see("This bank line changed since you opened it. Here is how it is now."),
      see("It is Medical until you save."),
      shot("line-changed-since"),
    ],
  },
  {
    name: "line-half-saved",
    setup: "line-half-saved",
    viewport: MAC,
    steps: [
      ...inOctober(CHEMIST),
      typeCategory("me"),
      choose("Medical"),
      press("Save"),
      see("Save it again to finish."),
      see("Save Again"),
      shot("line-half-saved"),
      press("Save Again"),
      see("Saved. Its Category is Medical now."),
      see("Nothing left to save."),
      shot("line-half-saved-finished"),
    ],
  },
  {
    // The undo is held at its first write, so that it is still on its way.
    name: "line-undo",
    setup: "lines-to-set",
    viewport: MAC,
    steps: [
      ...inOctober(CHEMIST),
      ...saveMedical,
      shot("line-undo-offered"),
      press("Undo..."),
      see("What the undo puts back"),
      see("Clears Category"),
      shot("line-undo-asks"),
      { do: "hold", step: 1 },
      press("Undo Change"),
      see("Undoing the change..."),
      shot("line-undo-going"),
      { do: "release" },
      see("Undid 1 change."),
      see("16 items left"),
      see("Nothing to save yet."),
      shot("line-undone"),
    ],
  },
  {
    name: "line-undo-slim",
    setup: "lines-to-set",
    viewport: SLIM,
    steps: [
      ...inOctober(CHEMIST),
      ...saveMedical,
      press("Undo..."),
      see("What the undo puts back"),
      shot("line-undo-asks-slim"),
      press("Undo Change"),
      see("Undid 1 change."),
      see("16 items left"),
      shot("line-undone-slim"),
    ],
  },
  {
    name: "line-run-going",
    setup: "held-by-support",
    viewport: MAC,
    steps: [...inOctober(CAFE), see("Save is unavailable. A run is going"), shot("line-run-going")],
  },
  {
    name: "line-no-choices",
    setup: "no-tool-spreadsheet",
    viewport: MAC,
    steps: [...inOctober(CAFE), see("Save is unavailable. The Categories are in"), shot("line-no-choices")],
  },
  {
    name: "line-narrow",
    setup: "lines-to-set",
    viewport: NARROW,
    steps: [
      ...inOctober(UTILITY),
      see("The vendor rules give this bank line Utilities."),
      see("Waiting for the Vendor"),
      shot("line-rules-narrow"),
    ],
  },
  {
    name: "line-slim",
    setup: "lines-to-set",
    viewport: SLIM,
    steps: [
      ...inOctober(UTILITY),
      see("The vendor rules give this bank line Utilities."),
      see("Waiting for the Vendor"),
      shot("line-rules-slim"),
      typeCategory("t"),
      see("Tickets"),
      shot("line-category-typed-slim"),
      choose("Travel"),
      press("Music Week"),
      press(CHEMIST),
      see(NOTHING_YET),
      typeCategory("xyz"),
      see('No Category starts with "xyz".'),
      shot("line-none-fits-slim"),
    ],
  },
];
