// What went wrong, as a closed list of problem codes, and each code's fixed words. A problem
// report says what went wrong only through these words, so it never carries an error's own text. A new code joins
// with its ticket (the bank import adds its own).

import { APP_NAME } from "../app-name";

export const PROBLEM_CODES = [
  "google-signed-out",
  "google-no-access",
  "google-busy",
  "google-unreachable",
  "sheet-layout",
  "settings-need-fixing",
  "finance-sheets-need-fixing",
  "tool-not-set-up",
  "tool-unread",
  "lock-lost",
  "step-failed",
  "start-failed",
  "read-failed",
  "unexpected",
  "log-unread",
  "app-restarted",
  "amazon-unexpected-page",
  "amazon-window-failed",
  "amazon-unreachable",
  "amazon-invoices-unreadable",
  "claude-not-answering",
  "admin-report",
] as const;
export type ProblemCode = (typeof PROBLEM_CODES)[number];

/** What is stuck, in plain words, and what still works. Both are full sentences. */
export interface ProblemWords {
  stuck: string;
  works: string;
}

export const PROBLEM_WORDS: Readonly<Record<ProblemCode, ProblemWords>> = {
  "google-signed-out": {
    // With what to do, since trying again doesn't help before it. The app offers a sign-in only when it starts (setup.ts).
    stuck: `The app isn't signed in to Google any more. Click Quit, open ${APP_NAME} from the Dock, then sign in to Google.`,
    works:
      "Screens that read the sheet work again once you sign in. Google asks for this after you change your Google password.",
  },
  "google-no-access": {
    stuck: "Google says this account can't open the finance sheet or the Tool folder.",
    works: "Screens that don't need them still work.",
  },
  "google-busy": {
    stuck: "Google asked the app to slow down.",
    works: "Everything works again once Google takes the app's requests. Try again in a minute.",
  },
  "google-unreachable": {
    stuck: "The app couldn't reach Google.",
    works: "Everything works again once the app can reach Google. Check the internet connection, then try again.",
  },
  "sheet-layout": {
    stuck: "A tab's columns aren't where the app expects them, so it can't use that tab.",
    // One such tab stops the read of every month.
    works: "Screens that don't need the finance sheet still work.",
  },
  "settings-need-fixing": {
    stuck: "Settings need fixing.",
    works: "Screens that only read still work.",
  },
  // Without its list the app reads no finance sheet at all, so the months wait too.
  "finance-sheets-need-fixing": {
    stuck: "The tool spreadsheet's list of finance sheets needs fixing.",
    works: "Screens that don't need the finance sheet still work.",
  },
  "tool-not-set-up": {
    stuck: "The tool spreadsheet isn't set up.",
    works: "Screens that don't need the tool spreadsheet still work.",
  },
  "tool-unread": {
    stuck: "Something went wrong while the app checked the tool spreadsheet.",
    works:
      "Screens that don't need the tool spreadsheet still work. Try again, and call support if it keeps happening.",
  },
  "lock-lost": {
    stuck: "Another run took over, or Google stopped answering, so this run stopped.",
    works: "Everything still works. Start the run again when the other run ends.",
  },
  "step-failed": {
    stuck: "A step of the run failed.",
    works: "Everything else still works. Start the run again, and call support if it keeps happening.",
  },
  "start-failed": {
    stuck: "Something went wrong before the run's first step.",
    works: "Everything else still works. Start the run again, and call support if it keeps happening.",
  },
  "read-failed": {
    stuck: "Something went wrong while the app read the finance sheet.",
    works: "Screens that don't need the finance sheet still work.",
  },
  // A click, or a read of a page that takes more than the finance sheet: the report names which.
  unexpected: {
    stuck: "Something went wrong that the app didn't expect.",
    works: "Everything else still works. Try again, and call support if it keeps happening.",
  },
  "log-unread": {
    stuck: "Something went wrong while the app read the log.",
    works: "Screens that don't need the log still work.",
  },
  "app-restarted": {
    stuck: "The app restarted during the run.",
    works: "Everything still works. Start the run again.",
  },
  "amazon-unexpected-page": {
    stuck: "Amazon showed a page the app doesn't know.",
    works: "Everything but the Amazon rows still works.",
  },
  "amazon-window-failed": {
    stuck: "The app couldn't open the Amazon window.",
    works: "Everything but the Amazon rows still works.",
  },
  // Without internet nothing at Google works either, so it says only what is known.
  "amazon-unreachable": {
    stuck: "The app couldn't reach Amazon.",
    works: "Amazon sign-in works again once the app can reach Amazon. Check the internet connection, then try again.",
  },
  "amazon-invoices-unreadable": {
    stuck: "Some Amazon invoices couldn't be read.",
    works: "Everything else still works, and those rows wait.",
  },
  "claude-not-answering": {
    stuck: "Claude didn't answer when the app checked its sign-in.",
    works: "Months run without Claude, and everything else still works.",
  },
  "admin-report": {
    stuck: "Sent by the admin from Report a Problem.",
    works: "Everything still works.",
  },
};
