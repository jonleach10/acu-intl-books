// The stuck panel once Google no longer takes the sign-in, and in the last two places a read or a window can fail: the log on Runs, with a run's changes that can't
// be read once the list is there, and an Amazon window that didn't open. runs.ts has the first of them at the Mac's
// width, and report.ts the panel everywhere else.

import { APP_NAME } from "../../../shared/app-name";
import type { Viewport } from "../browser";
import type { Scene, SceneStep } from "../scenes";
import type { Setup } from "../stage";
import { MAC, MONTHS_READ, open, press, see, shot, STACKED } from "./steps";

const goToRuns: SceneStep = { do: "click", role: "link", name: "Runs" };
/** The log's panel, once the server has said what is stuck. */
const LOG_STUCK: SceneStep[] = [
  see("Couldn't read the log. Try again, and call support if it keeps happening."),
  see("The log couldn't be read"),
  see("The app was only reading, so nothing was changed."),
  see("Screens that don't need the log still work."),
];

/** The list is there, support fixes a setting, and then a run's changes can't be read: the panel is in the run's own line. */
const changesUnread = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "log-drops",
  viewport,
  steps: [open, see(MONTHS_READ), goToRuns, see("Run History"), press("File receipts"), ...LOG_STUCK, shot(name)],
});

/** What the banner says first, the sentence the app has for the cause, and what the panel under it says still works. */
interface WindowWords {
  banner: string;
  sentence: string;
  works: string;
}

const amazonWindow = (name: string, setup: Setup, words: WindowWords, viewport: Viewport): Scene => ({
  name,
  setup,
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    see(words.banner),
    press("Sign In to Amazon"),
    see(words.sentence),
    see("Amazon sign-in didn't start"),
    see(words.works),
    shot(name),
  ],
});

const SIGNED_OUT = "Amazon is signed out, so Amazon rows can't get their invoices.";
const NOT_OPENED: WindowWords = {
  banner: SIGNED_OUT,
  sentence: "The Amazon window didn't open. Try again, and call support if it keeps happening.",
  works: "Everything but the Amazon rows still works.",
};
/** The check at launch met the same window. */
const STILL_OPEN: WindowWords = {
  banner: "The app couldn't check whether Amazon is signed in, so Amazon rows may not get their invoices.",
  sentence: "The Amazon window from before is still open. Close it, then try again.",
  works: "Everything but the Amazon rows still works.",
};
const UNREACHABLE: WindowWords = {
  banner: SIGNED_OUT,
  sentence: "The Amazon window closed because the app couldn't reach Amazon.",
  works: "Amazon sign-in works again once the app can reach Amazon. Check the internet connection, then try again.",
};

const SLIM: Viewport = { width: 390, height: 844 };
const SHEET_SIGNED_OUT = `Couldn't read the sheet: The app isn't signed in to Google any more. Click Quit, open ${APP_NAME} from the Dock, then sign in to Google.`;

const signedOut = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "signed-out",
  viewport,
  steps: [open, see(SHEET_SIGNED_OUT), see("Screens that read the sheet work again once you sign in."), shot(name)],
});

/** The month is there already when Google withdraws the sign-in, so its closed items and a bank line are what can't be read. */
const signedOutOnMonth = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "signed-out-meanwhile",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    press("Start"),
    see("Mark rows that need no receipt didn't start"),
    press("October 2026"),
    see("Show All Months"),
    press("Closed Items"),
    see(SHEET_SIGNED_OUT),
    shot(`${name}-closed`),
    // Folded again: they say the same, and the next look has to find the bank line's.
    press("Closed Items"),
    press("Muster Café"),
    see(SHEET_SIGNED_OUT),
    shot(`${name}-line`),
  ],
});

export const STUCK_SCENES: Scene[] = [
  signedOut("signed-out", MAC),
  signedOut("signed-out-narrow", STACKED),
  signedOutOnMonth("signed-out-on-month", MAC),
  signedOutOnMonth("signed-out-on-month-slim", SLIM),
  {
    name: "runs-unreadable-narrow",
    setup: "log-unreadable",
    viewport: STACKED,
    steps: [open, see(MONTHS_READ), goToRuns, ...LOG_STUCK, shot("runs-unreadable-narrow")],
  },
  changesUnread("runs-changes-unread", MAC),
  changesUnread("runs-changes-unread-narrow", STACKED),
  amazonWindow("amazon-window-failed", "amazon-window-fails", NOT_OPENED, MAC),
  amazonWindow("amazon-window-failed-narrow", "amazon-window-fails", NOT_OPENED, STACKED),
  amazonWindow("amazon-window-in-use", "amazon-window-in-use", STILL_OPEN, MAC),
  amazonWindow("amazon-window-in-use-narrow", "amazon-window-in-use", STILL_OPEN, STACKED),
  amazonWindow("amazon-unreachable", "amazon-unreachable", UNREACHABLE, MAC),
  amazonWindow("amazon-unreachable-narrow", "amazon-unreachable", UNREACHABLE, STACKED),
];
