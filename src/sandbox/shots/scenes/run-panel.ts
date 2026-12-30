// The run panel: a run held, stopped and finished, and Start unavailable while another Mac's run
// holds the lock, the tool spreadsheet isn't set up or Settings need fixing.

import type { Scene } from "../scenes";
import { MAC, MONTHS_READ, open, press, see, shot } from "./steps";

export const RUN_PANEL_SCENES: Scene[] = [
  {
    // The demo sheet has two month tabs, so the run is held in its first step: Stop then leaves the second undone.
    name: "run",
    setup: "finished-demo",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      { do: "hold", step: 1 },
      press("Start"),
      see("Step 1 of 2"),
      shot("run-going"),
      press("Stop"),
      see("Stops after this step."),
      shot("run-stopping"),
      { do: "release" },
      see("Start it again to do the rest."),
      shot("run-stopped"),
      press("Start"),
      see("Finished."),
      shot("run-finished"),
    ],
  },
  {
    name: "held-by-support",
    setup: "held-by-support",
    viewport: MAC,
    steps: [
      open,
      see("A run is going on another Mac: Mark rows that need no receipt, started by Support"),
      shot("held-by-support"),
    ],
  },
  {
    name: "tool-not-set-up",
    setup: "no-tool-spreadsheet",
    viewport: MAC,
    steps: [
      open,
      see("Set up the test copy's tool spreadsheet"),
      see("The tool spreadsheet isn't set up."),
      shot("tool-not-set-up"),
    ],
  },
  {
    // The months still show; Start is unavailable and the notice names the setting.
    name: "settings-need-fixing",
    setup: "settings-need-fixing",
    viewport: MAC,
    steps: [
      open,
      see("Signer: Fill in its Value."),
      see("Settings need fixing: Signer."),
      shot("settings-need-fixing"),
    ],
  },
];
