// The New Receipts card: before a run, a run held while the Mac reads, one that brought receipts in, and one that was
// stopped. That it is unavailable while support's run holds the lock is in held-by-support's shot (run-panel.ts).

import type { Viewport } from "../browser";
import type { Scene, SceneStep } from "../scenes";
import { MAC, MONTHS_READ, open, press, see, shot } from "./steps";

const SLIM: Viewport = { width: 390, height: 844 };
const BRING_IN = press("Bring In Receipts");
const READING = "Step 2 of 3: Reading new scans, 4 of 10";
/** At the fourth of the ten receipts in the inbox: the three made-up ones and seven that the demo left there. */
const HELD: SceneStep = { do: "hold", step: 2, receipt: 4 };
const LET_GO: SceneStep = { do: "release" };
const CAME_IN = "new receipts came in.";

export const BRING_IN_SCENES: Scene[] = [
  {
    name: "bring-in",
    setup: "new-receipts",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      see("Gets receipts from email and from the receipts inbox"),
      shot("bring-in-before"),
      HELD,
      BRING_IN,
      see(READING),
      shot("bring-in-going"),
      LET_GO,
      see(CAME_IN),
      shot("bring-in-finished"),
    ],
  },
  {
    // The four receipts it read before it stopped are on the list, so the next run has six that are new.
    name: "bring-in-stopped",
    setup: "new-receipts",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      HELD,
      BRING_IN,
      see(READING),
      press("Stop"),
      see(`${READING}. Stops after this receipt.`),
      shot("bring-in-stopping"),
      LET_GO,
      see("Stopped in step 2 of 3. What it did is kept. 4 receipts read. Start it again to do the rest."),
      shot("bring-in-stopped"),
      BRING_IN,
      see("6 new receipts came in. 10 receipts are on your list"),
      shot("bring-in-again"),
    ],
  },
  {
    name: "bring-in-slim",
    setup: "new-receipts",
    viewport: SLIM,
    steps: [
      open,
      see(MONTHS_READ),
      HELD,
      BRING_IN,
      see(READING),
      shot("bring-in-going-slim"),
      LET_GO,
      see(CAME_IN),
      shot("bring-in-finished-slim"),
    ],
  },
];
