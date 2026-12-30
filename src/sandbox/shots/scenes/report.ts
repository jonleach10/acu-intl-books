// The stuck panel, under a run that failed, a start that was refused and Amazon's notice, and Report a Problem: with a
// problem and without one, the report before it is sent, once it is sent, words that hold bank details, and a report
// saved with no email address for support.

import type { Viewport } from "../browser";
import type { Scene, SceneStep } from "../scenes";
import { MAC, MONTHS_READ, open, press, see, shot, STACKED } from "./steps";

const goTo = (page: "Runs" | "Report a Problem"): SceneStep => ({ do: "click", role: "link", name: page });
/** The stuck panel has a Report a Problem of its own, so the sidebar's is clicked from Runs, which has none there. */
const goToReport: SceneStep[] = [goTo("Runs"), see("Run History"), goTo("Report a Problem")];
const say = (text: string): SceneStep => ({ do: "fill", role: "textbox", name: "In Your Words", text });

/** The run's result, then its panel, once the server has said what is stuck. */
const STUCK: SceneStep[] = [
  see("Step 2 of 2 failed: The app couldn't reach Google."),
  see("Mark rows that need no receipt stopped"),
];
const READY = "The report is ready to send.";
const SAID = "I started it after the bank import. It stopped in the second month, twice.";
/** No real account has it. */
const DEMO_IBAN = "DE00 1234 5678 9012 3456 78";

const stuckRun = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "run-fails",
  viewport,
  steps: [open, see(MONTHS_READ), press("Start"), ...STUCK, see("What Still Works"), shot(name)],
});

/**
 * The same, and then the months can't be read either: they say so in one line. Runs, which has no run panel, shows the
 * log's own. That the sidebar still opens on the run is tests/web-report.test.tsx's: a scene finds a link by its name,
 * and each page has two of that name by then.
 */
const connectionDrops = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "connection-drops",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    press("Start"),
    ...STUCK,
    see("Couldn't read the sheet."),
    see("What Still Works"),
    shot(name),
    goTo("Runs"),
    see("Couldn't read the log."),
    see("The log couldn't be read"),
    see("The app couldn't reach Google."),
    shot(`${name}-log`),
  ],
});

/** Nothing at Google can be reached when the app opens, so nobody can click Start. */
const offline = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "offline",
  viewport,
  steps: [
    open,
    see("The app couldn't reach Google."),
    see("Couldn't read the sheet."),
    see("Runs can't start"),
    see("What Still Works"),
    shot(name),
  ],
});

/** Google hasn't said who is signed in since the app was opened, so the words can't be checked for that name. */
const nameUnchecked = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "start-fails",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    goTo("Report a Problem"),
    see("The app has no details of a problem."),
    say("Two rows are missing this morning."),
    press("Show the Report"),
    see("The app couldn't check your words for every name."),
    shot(name),
  ],
});

/** The page on the run's problem, then the report, then sent: it is in Google Drive, and none is on this Mac alone. */
const reported = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "run-fails",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    press("Start"),
    ...STUCK,
    ...goToReport,
    see("Put this problem in the report"),
    see("support@example.org"),
    shot(name),
    say(SAID),
    press("Show the Report"),
    see(READY),
    see("Outcome: failed"),
    see("Error text: beside this report"),
    shot(`${name}-shown`),
    press("Send to Support"),
    see("The report is saved for support in Google Drive."),
    see("Open Email Draft"),
    shot(`${name}-sent`),
  ],
});

/** Google Drive can't be reached, so the report stays on this Mac, and Send Again is the next thing to do. */
const sendAgain = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "drive-unreachable",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    press("Start"),
    ...STUCK,
    ...goToReport,
    see("Put this problem in the report"),
    say(SAID),
    press("Show the Report"),
    see(READY),
    press("Send to Support"),
    see("The report is saved on this Mac. Send it again when you're online."),
    see("Open Email Draft"),
    shot(name),
  ],
});

/**
 * Reports of earlier days with Send Again: one gets to Google Drive, and one can't go there. The oldest has its email draft
 * from the start, since it may be from another tool spreadsheet.
 */
const onThisMac = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "reports-on-this-mac",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    goTo("Report a Problem"),
    see("Support can't open a report until it's saved in Google Drive."),
    see("It may be from another tool spreadsheet, so it can't go in Google Drive."),
    shot(name),
    press("Send Again Problem report 20261021"),
    see("Something in it can't go in Google Drive."),
    press("Send Again Problem report 20261030"),
    see("The report is saved for support in Google Drive."),
    shot(`${name}-sent`),
  ],
});

const withNoProblem = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "finished-demo",
  viewport,
  steps: [open, see(MONTHS_READ), goTo("Report a Problem"), see("The app has no details of a problem."), shot(name)],
});

/** Settings give no email for support, so there is no draft. */
const noAddress = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "no-support-email",
  viewport,
  steps: [
    open,
    see("Support email: Fill in its Value."),
    ...goToReport,
    see("Settings need fixing: Support email."),
    press("Show the Report"),
    see(READY),
    press("Send to Support"),
    see("There's no email address for support that the app can use"),
    shot(name),
  ],
});

export const SEND_AGAIN_SCENES: Scene[] = [
  sendAgain("report-send-again", MAC),
  sendAgain("report-send-again-narrow", STACKED),
  onThisMac("reports-on-this-mac", MAC),
  onThisMac("reports-on-this-mac-narrow", STACKED),
];

export const REPORT_SCENES: Scene[] = [
  stuckRun("stuck-run", MAC),
  stuckRun("stuck-run-narrow", STACKED),
  {
    name: "stuck-start",
    setup: "start-fails",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      press("Start"),
      see("Something went wrong before the run's first step."),
      see("Mark rows that need no receipt didn't start"),
      shot("stuck-start"),
    ],
  },
  {
    name: "stuck-amazon",
    setup: "amazon-unexpected",
    viewport: MAC,
    steps: [open, see(MONTHS_READ), press("Sign In to Amazon"), see("Amazon sign-in stopped"), shot("stuck-amazon")],
  },
  reported("report", MAC),
  reported("report-narrow", STACKED),
  withNoProblem("report-no-problem", MAC),
  withNoProblem("report-no-problem-narrow", STACKED),
  {
    // An IBAN in small letters can't be taken out safely, so the server refuses the words.
    name: "report-refused",
    setup: "finished-demo",
    viewport: MAC,
    steps: [
      open,
      see(MONTHS_READ),
      goTo("Report a Problem"),
      say(`The transfer to ${DEMO_IBAN.toLowerCase()} is missing.`),
      press("Show the Report"),
      see("Your words look like they hold bank details."),
      shot("report-refused"),
    ],
  },
  noAddress("report-no-address", MAC),
  noAddress("report-no-address-narrow", STACKED),
  connectionDrops("connection-drops", MAC),
  connectionDrops("connection-drops-narrow", STACKED),
  offline("offline", MAC),
  offline("offline-narrow", STACKED),
  nameUnchecked("report-name-unchecked", MAC),
  nameUnchecked("report-name-unchecked-narrow", STACKED),
  {
    // The problem is taken out and nothing is typed, so there is nothing to report.
    name: "report-needs-words",
    setup: "settings-need-fixing",
    viewport: MAC,
    steps: [
      open,
      see("Signer: Fill in its Value."),
      ...goToReport,
      see("Settings need fixing: Signer."),
      { do: "click", role: "checkbox", name: "Put this problem in the report" },
      see("Say in your words what went wrong, or put the problem in the report."),
      shot("report-needs-words"),
    ],
  },
];
