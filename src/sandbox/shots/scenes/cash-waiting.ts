// The Cash page's card for withdrawals that aren't on the Cash tab: one ready to add, one that needs its cash typed and one
// that may be there already, then added, and the undo opened.

import type { Viewport } from "../browser";
import type { Scene, SceneStep } from "../scenes";
import { MAC, MONTHS_READ, open, press, see, shot } from "./steps";

const PHONE: Viewport = { width: 390, height: 844 };

const TO_CARD: SceneStep[] = [
  open,
  see(MONTHS_READ),
  { do: "click", role: "link", name: "Cash" },
  see("Not on the Cash Tab Yet"),
  see("Add 1 Withdrawal"),
];
const FILLED: SceneStep[] = [
  { do: "fill", role: "textbox", name: "How Much Was Cash, 14.10.2026, €66.60", text: "62.20" },
  see("Add 2 Withdrawals"),
];
const ADDED = "2 withdrawals and 2 card fees added to the Cash tab.";

export const CASH_WAITING_SCENES: Scene[] = [
  {
    name: "cash-waiting",
    setup: "cash-waiting",
    viewport: MAC,
    steps: [
      ...TO_CARD,
      shot("cash-waiting"),
      ...FILLED,
      shot("cash-waiting-filled"),
      press("Add 2 Withdrawals"),
      see(ADDED),
      shot("cash-waiting-added"),
      press("Undo..."),
      see("Undo This Change"),
      see("Added lines to the Cash tab"),
      shot("cash-waiting-undo"),
    ],
  },
  {
    name: "cash-waiting-phone",
    setup: "cash-waiting",
    viewport: PHONE,
    steps: [
      ...TO_CARD,
      shot("cash-waiting-phone"),
      ...FILLED,
      press("Add 2 Withdrawals"),
      see(ADDED),
      shot("cash-waiting-phone-added"),
    ],
  },
];
