// The Runs screen: the last run and Run History, an earlier run and its group opened, a run going now, a stopped run,
// an undone change, and what it says with no log, a log that can't be read and no tool spreadsheet. Then undo: the last
// run's, from its preview to its end, one with nothing to undo, one change's, one that is stopped and finished, and why
// it is unavailable.

import type { Scene, SceneStep } from "../scenes";
import { MAC, MONTHS_READ, NARROW, open, press, see, shot, STACKED } from "./steps";

const goTo = (page: "Months" | "Runs"): SceneStep => ({ do: "click", role: "link", name: page });
/** The heading over the list: the log has been read. */
const RUNS_READ = "Run History";
/** The demo's filing run, opened: its first two receipts, then the group. */
const FILED_MORE = "Filed 19 more receipts";
/** In the group, so it shows only once that is open. */
const IN_THE_GROUP = "Hide";
const openRuns: SceneStep[] = [open, see(MONTHS_READ), goTo("Runs"), see(RUNS_READ)];
const UNDO_LAST_RUN = "Undo Last Run...";
/** The first change under Last Run, by the start of its button's name. */
const UNDO_A_MARK = "Undo: Marked Fiktiver Förderverein";
/** The click that filed a receipt of two pages, which the next run moved. */
const LATE_FILING = "Changed Receipt for Beispiel Drogerie";

export const RUNS_SCENES: Scene[] = [
  {
    // The last run that changed something, open, saying that later ones changed nothing, above every run the demo month
    // made.
    name: "runs",
    setup: "finished-demo",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      goTo("Runs"),
      see("Every change a run makes is in the log first."),
      see(RUNS_READ),
      see("Select a line to see what it changed."),
      see("2 later runs changed nothing."),
      shot("runs"),
      press("File receipts"),
      see(FILED_MORE),
      shot("runs-earlier-opened"),
      press("Show 19"),
      see(IN_THE_GROUP),
      shot("runs-group-opened"),
    ],
  },
  {
    name: "runs-narrow",
    setup: "finished-demo",
    viewport: NARROW,
    steps: [
      open,
      see(MONTHS_READ),
      goTo("Runs"),
      see(RUNS_READ),
      press("File receipts"),
      see(FILED_MORE),
      shot("runs-narrow"),
    ],
  },
  {
    // Each run and each change stacked, with a group opened: its last change has a long vendor and a long reason.
    name: "runs-stacked",
    setup: "stopped-run",
    viewport: STACKED,
    steps: [
      open,
      see(MONTHS_READ),
      goTo("Runs"),
      see(RUNS_READ),
      press("Show 4"),
      see(IN_THE_GROUP),
      see("Handelsgesellschaft mbH & Co. KG"),
      press("File receipts"),
      see(FILED_MORE),
      shot("runs-stacked"),
    ],
  },
  {
    // The app's own run, held in its first step: Last Run stays on the run before it. Then the list after it ended.
    name: "runs-going-now",
    setup: "finished-demo",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      { do: "hold", step: 1 },
      press("Start"),
      see("Step 1 of 2"),
      goTo("Runs"),
      see("Still going. This list fills in when it ends."),
      see("2 later runs changed nothing."),
      shot("runs-going-now"),
      { do: "release" },
      goTo("Months"),
      see("Finished."),
      goTo("Runs"),
      see("3 later runs changed nothing."),
      shot("runs-after-it-ended"),
    ],
  },
  {
    name: "runs-stopped",
    setup: "stopped-run",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      goTo("Runs"),
      see("Stopped before the end. What it did is kept."),
      see("Marked 4 more rows as needing no receipt"),
      shot("runs-stopped"),
    ],
  },
  {
    name: "runs-undone",
    setup: "undone-change",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      goTo("Runs"),
      see("Undid 1 change; 1 only in part"),
      see("Undone on "),
      see("didn't finish"),
      shot("runs-undone"),
    ],
  },
  {
    name: "runs-none-yet",
    setup: "no-log",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      goTo("Runs"),
      see("No runs yet. Each run is listed here with what it changed, once it starts."),
      shot("runs-none-yet"),
    ],
  },
  {
    name: "runs-unreadable",
    setup: "log-unreadable",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      goTo("Runs"),
      see("Couldn't read the log. Try again, and call support if it keeps happening."),
      see("Try Again"),
      see("Screens that don't need the log still work."),
      shot("runs-unreadable"),
    ],
  },
  {
    name: "runs-tool-not-set-up",
    setup: "no-tool-spreadsheet",
    viewport: MAC,
    steps: [
      open,
      see("Set up the test copy's tool spreadsheet"),
      goTo("Runs"),
      see("The log sits beside the tool spreadsheet, which isn't set up. Call support."),
      shot("runs-tool-not-set-up"),
    ],
  },
  {
    // The preview with a change that was typed over since, the undo held in its first step, and its end.
    name: "undo-last-run",
    setup: "last-run-edited",
    viewport: MAC,
    steps: [
      ...openRuns,
      press(UNDO_LAST_RUN),
      see("Started by The admin"),
      see("What the undo puts back"),
      see("Kept"),
      see("Changed by hand in the sheet since the run"),
      shot("undo-preview"),
      { do: "hold", step: 1 },
      press("Undo 7 Changes"),
      see("Step 1 of 3: Undoing changes 1 to 5 of 7"),
      see("A run is going: Undo the last run"),
      shot("undo-going"),
      { do: "release" },
      see("Finished. 7 changes undone. 1 change kept."),
      see("Undid 7 changes; kept 1"),
      shot("undo-result-kept"),
    ],
  },
  {
    name: "undo-supports-run",
    setup: "support-ran-last",
    viewport: MAC,
    steps: [
      ...openRuns,
      press(UNDO_LAST_RUN),
      see("Started by Support"),
      see("Ask support before you undo it."),
      see("An undo can't be undone."),
      see("What the undo puts back"),
      shot("undo-supports-run"),
    ],
  },
  {
    // The demo's last run labelled emails, which stay as they are on the test copy.
    name: "undo-nothing",
    setup: "finished-demo",
    viewport: MAC,
    steps: [
      ...openRuns,
      press(UNDO_LAST_RUN),
      see("Nothing here can be undone. Each change says why."),
      see("Email labels are kept on the test copy"),
      shot("undo-nothing"),
    ],
  },
  {
    name: "undo-one-change",
    setup: "last-run-marks",
    viewport: MAC,
    steps: [
      ...openRuns,
      press(UNDO_A_MARK),
      see("Undo This Change"),
      see("Clears Receipt"),
      shot("undo-one-confirm"),
      press("Undo Change"),
      see("Undid 1 change"),
      see("Undone on "),
      see("Close"),
      shot("undo-one-result"),
      press("Close"),
      see("Undone on "),
      shot("undo-one-closed"),
    ],
  },
  {
    // A result under a change of an earlier run, opened in Run History.
    name: "undo-one-in-history",
    setup: "last-run-marks",
    viewport: STACKED,
    steps: [
      ...openRuns,
      press("File receipts"),
      press("Undo: Filed the receipt for Fiktiv Software"),
      see("Undo This Change"),
      press("Undo Change"),
      see("Undid 1 change"),
      see("Undone on "),
      shot("undo-one-in-history"),
    ],
  },
  {
    // A filing whose two pages a later run moved: it says what stays, before and after, and the way back it names works.
    name: "undo-leaves-scan",
    setup: "filed-then-moved",
    viewport: MAC,
    steps: [
      ...openRuns,
      press(LATE_FILING),
      press(`Undo: ${LATE_FILING}`),
      see("Still in the month's folder"),
      see("Undo this first. Then, to move them back to"),
      shot("undo-leaves-scan"),
      press("Undo Change"),
      see("Undid 1 change"),
      see("To move them back to"),
      shot("undo-leaves-scan-result"),
      press("Undo: Moved Beispiel Drogerie"),
      see("back"),
      press("Undo Change"),
      see("Undid 1 change"),
      shot("undo-moves-scan-back"),
    ],
  },
  {
    name: "undo-leaves-scan-slim",
    setup: "filed-then-moved",
    viewport: { width: 390, height: 844 },
    steps: [
      ...openRuns,
      press(LATE_FILING),
      press(`Undo: ${LATE_FILING}`),
      see("Still in the month's folder"),
      shot("undo-leaves-scan-slim"),
      press("Undo Change"),
      see("Undid 1 change"),
      see("To move them back to"),
      shot("undo-leaves-scan-slim-result"),
    ],
  },
  {
    // Google can't be reached for the undo's write: the message stays, and the undo can be finished.
    name: "undo-one-unfinished",
    setup: "undo-breaks-off",
    viewport: MAC,
    steps: [
      ...openRuns,
      press(UNDO_A_MARK),
      see("Clears Receipt"),
      press("Undo Change"),
      see("Part of it may be saved. The log shows what was."),
      see("Undo Unfinished"),
      see("Finish the Undo"),
      shot("undo-one-unfinished"),
      press("Finish the Undo"),
      see("Clears Receipt"),
      press("Undo Change"),
      see("Undid 1 change"),
      see("Undone on "),
      shot("undo-one-finished"),
    ],
  },
  {
    // Stopped after its first step, then what is left of it.
    name: "undo-stopped",
    setup: "last-run-marks",
    viewport: MAC,
    steps: [
      ...openRuns,
      press(UNDO_LAST_RUN),
      see("The preview is ready."),
      { do: "hold", step: 1 },
      press("Undo 8 Changes"),
      see("Step 1 of 2"),
      press("Stop"),
      see("Stops after this step."),
      { do: "release" },
      see("Stopped after step 1 of 2. What it did is kept. 5 changes undone."),
      see("Stopped before the end. What it did is kept."),
      shot("undo-stopped"),
      press("Finish the Undo"),
      see("Already undone on "),
      shot("undo-finish"),
    ],
  },
  {
    name: "undo-narrow",
    setup: "last-run-edited",
    viewport: NARROW,
    steps: [...openRuns, press(UNDO_LAST_RUN), see("Kept"), shot("undo-narrow")],
  },
  {
    name: "undo-stacked",
    setup: "last-run-marks",
    viewport: STACKED,
    steps: [...openRuns, press(UNDO_A_MARK), see("Clears Receipt"), shot("undo-stacked")],
  },
  {
    name: "undo-unavailable",
    setup: "settings-need-fixing",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      goTo("Runs"),
      see(RUNS_READ),
      see("Undo is unavailable."),
      shot("undo-unavailable"),
    ],
  },
];
