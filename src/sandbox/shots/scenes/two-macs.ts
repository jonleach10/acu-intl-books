// Whose run it is: the banner for a run on this Mac (run-panel.ts has the one for another Mac), and a Start refused
// because a run began after the screen last read the lock, on another Mac and on this one.

import type { Scene } from "../scenes";
import { MAC, MONTHS_READ, open, press, see, shot } from "./steps";

/** Only the refusal says how the run was started; the banner, which shows with it, doesn't. */
const HOW = "started by Support (support@example.org) (CLI receipts-inbox)";

export const TWO_MACS_SCENES: Scene[] = [
  {
    name: "held-on-this-mac",
    setup: "held-on-this-mac",
    viewport: MAC,
    steps: [open, see("A run is going: Mark rows that need no receipt, started by Support"), shot("held-on-this-mac")],
  },
  {
    name: "refused-another-mac",
    setup: "starts-on-another-mac",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      press("Start"),
      see(`A run is going on another Mac: Mark rows that need no receipt, ${HOW}`),
      see("You can look around; changes wait until it finishes."),
      shot("refused-another-mac"),
    ],
  },
  {
    name: "refused-this-mac",
    setup: "starts-on-this-mac",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      press("Start"),
      see(`A run is going: Mark rows that need no receipt, ${HOW}`),
      see("You can look around; changes wait until it finishes."),
      shot("refused-this-mac"),
    ],
  },
];
