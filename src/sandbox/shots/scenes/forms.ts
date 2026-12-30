// The Missing Receipt Form on a month's page: Lost or Never Given on an opened line, its card filled in, a refusal beside
// its field, and a form filed with its undo. Then three lines ticked, their cards, and Approve All stopped and finished.

import type { Viewport } from "../browser";
import type { Scene, SceneStep } from "../scenes";
import { MAC, MONTHS_READ, open, press, see, shot } from "./steps";

/** As narrow as a phone. */
const PHONE: Viewport = { width: 390, height: 844 };
const inOctober: SceneStep[] = [open, see(MONTHS_READ), press("October 2026"), see("Show All Months")];
const fill = (name: string, text: string): SceneStep => ({ do: "fill", role: "textbox", name, text });
/** The bank says how it was paid. */
const CAFE = "Muster Café";
const ASKS = "Nothing says whether this bank line is a payment out.";
/** It doesn't for this one, whose name is long, and nothing says that it is a payment out (plant-forms.ts). */
const LONG = "Musterstadtbuchhandelsgesellschaft";
const MARKET = "Mustermarkt";
/** Over the form's limit. */
const PIANO = "Fiktiv Klavierbau";
const tick = (name: string): SceneStep => ({ do: "click", role: "checkbox", name });
const FILED = "Filed the Missing Receipt Form on the payment.";
/** The form's font has no such letter. */
const CANT_PRINT = "Kaffee ☕";

export const FORM_SCENES: Scene[] = [
  {
    name: "form-choice",
    setup: "forms-to-make",
    viewport: MAC,
    steps: [
      ...inOctober,
      press(CAFE),
      see("No receipt for this payment?"),
      see("Nothing to save yet."),
      shot("form-choice"),
      press("Never Given"),
      see("Records come in a later update."),
      shot("form-never-given"),
    ],
  },
  {
    name: "form-card",
    setup: "forms-to-make",
    viewport: MAC,
    steps: [
      ...inOctober,
      press(CAFE),
      press("Lost"),
      see("Fill in Items and Purpose first."),
      shot("form-card"),
      fill("Items", "Coffee and cake for six"),
      fill("Purpose", CANT_PRINT),
      press("Approve"),
      see("which is in Purpose. Write it another way."),
      shot("form-refused"),
      fill("Purpose", "Meeting with the student guides"),
      press("Approve"),
      see(FILED),
      see("Undo..."),
      shot("form-filed"),
      press("Undo..."),
      see("What the undo puts back"),
      shot("form-undo"),
    ],
  },
  {
    name: "form-over-limit",
    setup: "forms-to-make",
    viewport: MAC,
    steps: [
      ...inOctober,
      press(PIANO),
      press("Lost"),
      see("limit for a Missing Receipt Form"),
      shot("form-over-limit"),
    ],
  },
  {
    name: "form-asks-payment",
    setup: "forms-to-make",
    viewport: MAC,
    steps: [
      ...inOctober,
      press(LONG),
      press("Lost"),
      see(ASKS),
      see("Say whether something was paid for. Fill in Items and Purpose first."),
      shot("form-asks-payment"),
      fill("Items", "Two textbooks"),
      fill("Purpose", "The language course"),
      tick("I looked: something was paid for"),
      see("Select how it was paid."),
      shot("form-payment-said"),
      press("Card"),
      press("Approve"),
      see(FILED),
      shot("form-payment-filed"),
    ],
  },
  {
    name: "form-old-mark",
    setup: "forms-old-mark",
    viewport: MAC,
    steps: [
      ...inOctober,
      press(MARKET),
      press("Lost"),
      see("The form replaces the N/A and its note in Details."),
      see("Fill in Items and Purpose first."),
      shot("form-old-mark"),
      fill("Items", "Fruit and bread"),
      fill("Purpose", "Breakfast for the student guides"),
      press("Approve"),
      see(FILED),
      see("Undo..."),
      shot("form-old-mark-filed"),
    ],
  },
  {
    name: "form-phone",
    setup: "forms-to-make",
    viewport: PHONE,
    steps: [...inOctober, press(LONG), press("Lost"), see(ASKS), see("Select how it was paid."), shot("form-phone")],
  },
  {
    name: "forms-several",
    setup: "forms-to-make",
    viewport: MAC,
    steps: [
      ...inOctober,
      ...[CAFE, MARKET, PIANO].map(tick),
      see("3 lines ticked."),
      shot("forms-ticked"),
      press("Make Forms for 3 Lines"),
      see("2 forms to make."),
      shot("forms-cards"),
      fill(`Items ${CAFE}`, "Coffee and cake for six"),
      fill(`Purpose ${CAFE}`, "Meeting with the student guides"),
      fill(`Items ${MARKET}`, CANT_PRINT),
      press(`Copy to Empty Fields ${CAFE}`),
      press("Approve All"),
      see("which is in Items. Write it another way."),
      see("1 of 2 forms is filed."),
      shot("forms-stopped"),
      fill(`Items ${MARKET}`, "Fruit and bread"),
      press("Approve All"),
      see("Both forms are filed."),
      shot("forms-all-filed"),
    ],
  },
  {
    name: "forms-phone",
    setup: "forms-to-make",
    viewport: PHONE,
    steps: [
      ...inOctober,
      ...[CAFE, PIANO, LONG].map(tick),
      see("3 lines ticked."),
      shot("forms-ticked-phone"),
      press("Make Forms for 3 Lines"),
      see("2 forms to make."),
      shot("forms-cards-phone"),
    ],
  },
];
