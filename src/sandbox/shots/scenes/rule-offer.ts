// The vendor rule that a bank line's save may be worth, on a month's page: one to add, with the lines it fills, proposes and
// matches, one to change, a bank text that is refused, the payments out or in to choose, and one taken, with its undo. One
// that is still looked for once the line is saved, and one that waits on a line that was left.
// Then what a rule proposes on a line that holds something else: one opened, and one for each cell. And the first at 390 px.

import type { Viewport } from "../browser";
import type { Scene, SceneStep } from "../scenes";
import { MAC, MONTHS_READ, open, press, see, shot } from "./steps";

const PHONE: Viewport = { width: 390, height: 900 };
/** The vendor's name is long, and no rule covers it (plant-offers.ts). */
const GARDENER = "Gartenbau Muster";
const CLUB = "Fiktiver Kulturverein";
/** Its rule gives a Category, and its line has none. */
const UTILITY = "Muster Stadtwerke";
/** Each has a rule, and a proposal of it. */
const CAFE = "Muster Café";
const SOFTWARE = "Fiktiv Software";

const inOctober = (line: string): SceneStep[] => [
  open,
  see(MONTHS_READ),
  press("October 2026"),
  see("Show All Months"),
  press(line),
];
const save = (typed: string, category: string): SceneStep[] => [
  { do: "fill", role: "combobox", name: "Category", text: typed },
  { do: "click", role: "option", name: category },
  press("Save"),
  see(`Saved. Its Category is ${category} now.`),
  see("Nothing left to save."),
];
const offered: SceneStep[] = [
  ...inOctober(GARDENER),
  ...save("house", "House Items"),
  see("Add a Rule for This Vendor"),
  see("Matches 8 bank lines: 4 filled now, 2 proposed for you to check."),
  see("Show All 4"),
  see("Already Match, 2"),
];

export const RULE_OFFER_SCENES: Scene[] = [
  {
    name: "offer-add",
    setup: "offers-to-take",
    viewport: MAC,
    steps: [
      ...offered,
      shot("offer-add"),
      press("Show All 4, Filled now"),
      press("Already Match, 2"),
      see("Show Fewer"),
      see("They stay as they are"),
      shot("offer-all-lines"),
    ],
  },
  {
    name: "offer-change",
    setup: "offers-to-take",
    viewport: MAC,
    steps: [
      ...inOctober(UTILITY),
      ...save("rent", "Rent"),
      see("Change This Vendor's Rule"),
      see("The vendor rule for MUSTER STADTWERKE gives Utilities."),
      shot("offer-change"),
    ],
  },
  {
    name: "offer-refused",
    setup: "offers-to-take",
    viewport: MAC,
    steps: [
      ...offered,
      { do: "fill", role: "textbox", name: "Bank Text Starts With", text: "MUSTER CAFE" },
      see("A rule already has this bank text."),
      shot("offer-refused"),
    ],
  },
  {
    name: "offer-side",
    setup: "offers-to-take",
    viewport: MAC,
    steps: [
      ...inOctober(CLUB),
      ...save("acad", "Academic"),
      see("Choose which of them the vendor rule is for."),
      see("The rule gives payments out the Category Academic."),
      shot("offer-side"),
    ],
  },
  {
    name: "offer-taken",
    setup: "offers-to-take",
    viewport: MAC,
    steps: [
      ...offered,
      press("Add Rule"),
      see("Added. 4 bank lines are filled as this rule says. 2 bank lines hold something else"),
      shot("offer-taken"),
    ],
  },
  {
    // The rule and its bank lines are in when Google stops answering: what is missing, Try Again, and a way to report it.
    name: "offer-half-taken",
    setup: "offer-half-taken",
    viewport: MAC,
    steps: [
      ...offered,
      press("Add Rule"),
      see("The proposals couldn't be added to the Needs attention tab, though the rule is saved."),
      shot("offer-half-taken"),
      press("Try Again"),
      see("Added. 4 bank lines are filled as this rule says. 2 bank lines hold something else"),
      shot("offer-finished"),
    ],
  },
  {
    name: "proposal-opened",
    setup: "offers-to-take",
    viewport: MAC,
    steps: [
      ...inOctober(CAFE),
      see("Use the Rule's Category"),
      see("The Category held Events when the vendor rule for MUSTER CAFE was saved. That rule gives Meals."),
      shot("proposal-opened"),
    ],
  },
  {
    name: "proposal-two",
    setup: "offers-to-take",
    viewport: MAC,
    steps: [
      ...inOctober(SOFTWARE),
      see("The Rule's Category: Academic"),
      press("The Rule's Tag: Music Week"),
      see("Use the Rule's Tags"),
      shot("proposal-two"),
    ],
  },
  {
    // The offer is held while it is looked for: the line is saved by then.
    name: "offer-on-its-way",
    setup: "offer-takes-long",
    viewport: MAC,
    steps: [
      ...inOctober(GARDENER),
      { do: "hold", step: 1 },
      ...save("house", "House Items"),
      see("Looking for a vendor rule..."),
      shot("offer-on-its-way"),
      { do: "release" },
      see("Add a Rule for This Vendor"),
      shot("offer-arrived"),
    ],
  },
  {
    // The admin goes on to another line meanwhile, and the offer is there when they come back.
    name: "offer-waits",
    setup: "offer-takes-long",
    viewport: MAC,
    steps: [
      ...inOctober(GARDENER),
      { do: "hold", step: 1 },
      ...save("house", "House Items"),
      see("Looking for a vendor rule..."),
      press(UTILITY),
      see("The vendor rules give this bank line Utilities."),
      ...save("rent", "Rent"),
      shot("offer-next-line-meanwhile"),
      { do: "release" },
      see("Change This Vendor's Rule"),
      press(GARDENER),
      see("Add a Rule for This Vendor"),
      see("Matches 8 bank lines"),
      shot("offer-waited"),
    ],
  },
  { name: "offer-add-phone", setup: "offers-to-take", viewport: PHONE, steps: [...offered, shot("offer-add-phone")] },
];
