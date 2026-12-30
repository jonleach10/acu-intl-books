// The Rules page: each list, one found by searching, a rule given its missing Category, with what that fills before and
// after and its undo, a new rule and a refused one, a rule turned off and one turned on, one that somebody changed since,
// one whose bank lines weren't all filled, rules to fix, a run going and Settings to fix, wide and narrow.

import type { Viewport } from "../browser";
import type { Scene, SceneStep } from "../scenes";
import type { Setup } from "../stage";
import { MAC, MONTHS_READ, NARROW, open, press, see, shot } from "./steps";

const SLIM: Viewport = { width: 480, height: 900 };
const goToRules: SceneStep = { do: "click", role: "link", name: "Rules" };
const inRules: SceneStep[] = [open, see(MONTHS_READ), goToRules, see("A to Z by vendor.")];
const type = (name: string, text: string): SceneStep => ({ do: "fill", role: "textbox", name, text });
const search = (text: string): SceneStep => ({ do: "fill", role: "searchbox", name: "Find a Rule", text });
const typeCategory = (text: string): SceneStep => ({
  ...{ do: "fill", role: "combobox", text },
  name: "Category for payments out",
});
const choose = (name: string): SceneStep => ({ do: "click", role: "option", name });

/** Its rule gives no Category, so none of its bank lines has one. */
const CHEMIST = "Edit BEISPIEL DROGERIE";
const FILLS = "bank lines with no Category.";
const giveMedical: SceneStep[] = [
  search("drogerie"),
  see("1 of"),
  press(CHEMIST),
  see("There's nothing to save"),
  typeCategory("me"),
  choose("Medical"),
  see(FILLS),
];

const lists = (name: string, viewport: Viewport): Scene => ({
  name: `rules-${name}`,
  setup: "rules-to-change",
  viewport,
  steps: [
    ...inRules,
    see("Zoo Musterstadt"),
    see("Turned off on 01.10.2026"),
    shot(`rules-vendors-${name}`),
    search("musterstadt"),
    see("5 of 53 rules"),
    shot(`rules-search-${name}`),
    press("Credits"),
    see("Any other payment in"),
    shot(`rules-credits-${name}`),
    press("Tags"),
    see("Every month"),
    shot(`rules-tags-${name}`),
  ],
});

const saved = (name: string, viewport: Viewport): Scene => ({
  // The save is held at the bank lines' write, so that it is still on its way.
  name: `rule-${name}`,
  setup: "rules-to-change",
  viewport,
  steps: [
    ...inRules,
    ...giveMedical,
    shot(`rule-fills-${name}`),
    { do: "hold", step: 1 },
    press("Save"),
    see("Saving..."),
    shot(`rule-saving-${name}`),
    { do: "release" },
    see("filled as this rule says."),
    shot(`rule-saved-${name}`),
    press("Undo..."),
    see("What the undo puts back"),
    shot(`rule-undo-${name}`),
    press("Undo "),
    see("Undid"),
    shot(`rule-undone-${name}`),
  ],
});

const added = (name: string, viewport: Viewport): Scene => ({
  name: `rule-new-${name}`,
  setup: "rules-to-change",
  viewport,
  steps: [
    ...inRules,
    press("Add Rule"),
    see("Fill in Vendor and Bank Text Starts With"),
    shot(`rule-new-empty-${name}`),
    type("Vendor", "Muster Apotheke"),
    type("Bank Text Starts With", "BEISPIEL DROGERIE"),
    see("A rule already has this bank text."),
    shot(`rule-new-refused-${name}`),
    type("Bank Text Starts With", "MUSTER APOTHEKE"),
    typeCategory("med"),
    choose("Medical"),
    see("This fills 1 bank line with no Category."),
    shot(`rule-new-fills-${name}`),
    press("Add Rule"),
    see("Added. 1 bank line is filled as this rule says."),
    shot(`rule-new-added-${name}`),
  ],
});

const onAndOff = (name: string, viewport: Viewport): Scene => ({
  name: `rule-off-${name}`,
  setup: "rules-to-change",
  viewport,
  steps: [
    ...inRules,
    press("Edit MUSTER CAFE"),
    press("Turn Off..."),
    see("New bank lines no longer use this rule."),
    shot(`rule-off-asks-${name}`),
    press("Turn Off"),
    see("Turned off."),
    see("Turned off on 02.11.2026"),
    shot(`rule-off-done-${name}`),
    press("Turn On FIKTIV BAUMARKT"),
    see("This fills"),
    shot(`rule-on-asks-${name}`),
  ],
});

const changed = (name: string, viewport: Viewport): Scene => ({
  name: `rule-changed-${name}`,
  setup: "rule-changes",
  viewport,
  steps: [
    ...inRules,
    ...giveMedical,
    press("Save"),
    see("This rule changed since you opened it. Here is how it is now."),
    see("The rule says House Items now."),
    shot(`rule-changed-since-${name}`),
  ],
});

const halfFilled = (name: string, viewport: Viewport): Scene => ({
  name: `rule-half-${name}`,
  setup: "rule-half-filled",
  viewport,
  steps: [
    ...inRules,
    ...giveMedical,
    press("Save"),
    see("Try again to finish the rest."),
    shot(`rule-half-filled-${name}`),
    press("Try Again"),
    see("filled as this rule says."),
    shot(`rule-half-finished-${name}`),
  ],
});

const toFix = (name: string, viewport: Viewport): Scene => ({
  name: `rules-to-fix-${name}`,
  setup: "rules-to-fix",
  viewport,
  steps: [...inRules, see("2 rules here need fixing."), press("Show Them"), see("Show All"), shot(`rules-fix-${name}`)],
});

const unavailable = (
  name: string,
  setup: Setup,
  { first, why, viewport }: { first: string; why: string; viewport: Viewport },
): Scene => ({
  name: `rules-${name}`,
  setup,
  viewport,
  steps: [open, see(first), goToRules, see("A to Z by vendor."), press(CHEMIST), see(why), shot(`rules-${name}`)],
});
const RUN_GOING = { first: "A run is going on another Mac", why: "Save is unavailable. A run is going." };
const TO_FIX = { first: "Signer: Fill in its Value.", why: "Save is unavailable. " };

const noTags = (name: string, viewport: Viewport): Scene => ({
  name: `rules-no-tags-${name}`,
  setup: "finished-demo",
  viewport,
  steps: [...inRules, press("Tags"), see("No tags yet."), shot(`rules-no-tags-${name}`)],
});

export const RULES_SCENES: Scene[] = [
  lists("wide", MAC),
  lists("narrow", NARROW),
  lists("slim", SLIM),
  saved("wide", MAC),
  saved("slim", SLIM),
  added("wide", MAC),
  added("slim", SLIM),
  onAndOff("wide", MAC),
  onAndOff("slim", SLIM),
  changed("wide", MAC),
  changed("slim", SLIM),
  halfFilled("wide", MAC),
  halfFilled("slim", SLIM),
  toFix("wide", MAC),
  toFix("slim", SLIM),
  unavailable("run-going-wide", "held-by-support", { ...RUN_GOING, viewport: MAC }),
  unavailable("run-going-slim", "held-by-support", { ...RUN_GOING, viewport: SLIM }),
  unavailable("settings-to-fix-wide", "settings-need-fixing", { ...TO_FIX, viewport: MAC }),
  noTags("wide", MAC),
  noTags("slim", SLIM),
];
