// The installed app's first run: Sign In to Google and the wait for it, Pick the Tool Spreadsheet with the
// test copy marked and the one production candidate preselected, a pick refused for its Settings, Amazon
// offered once with Later, and Google out of reach. Each ends on the months screen where the pick leads there. Then the
// wrong turns put right: another Google account, a permission left out, and support's change of the tool spreadsheet.

import { APP_NAME } from "../../../shared/app-name";
import type { Viewport } from "../browser";
import type { Scene } from "../scenes";
import { MAC, MONTHS_READ, NARROW, open, press, see, shot } from "./steps";

const GOOGLE_WHY = `${APP_NAME} never sees your password.`;
const PICK_LISTED = "Folder: Finance tool (test copy)";
const pickTestCopy = { do: "click", role: "radio", name: "Finance tool (test copy) – settings and state" } as const;

/** As narrow as the window gets, where the pick's four buttons wrap. */
const PHONE_WIDE: Viewport = { width: 480, height: 1100 };

/** The wrong account finds no tool spreadsheet. The pick names it, and Use Another Account leads to the right one's list. */
const anotherAccount = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "first-run-wrong-account",
  viewport,
  steps: [
    open,
    see("Signed in to Google as someone@example.com."),
    see("No tool spreadsheet was found"),
    shot(`${name}-wrong`),
    press("Use Another Account"),
    see("this Mac keeps the one it has"),
    shot(`${name}-switch`),
    press("Sign In to Google"),
    see(PICK_LISTED),
    see("Signed in to Google as admin@example.org."),
    shot(`${name}-right`),
    pickTestCopy,
    press("Use This Spreadsheet"),
    see(MONTHS_READ),
    shot(`${name}-months`),
  ],
});

/** A box left empty on Google's page: the sign-in isn't used, and the next one goes on. */
const permissionMissing = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "first-run-permission-missing",
  viewport,
  steps: [
    open,
    see(GOOGLE_WHY),
    press("Sign In to Google"),
    see("Google didn't give the app everything it needs."),
    shot(name),
    press("Sign In to Google"),
    see(PICK_LISTED),
    shot(`${name}-then`),
  ],
});

/** The account sees the tool spreadsheet and not the finance sheet: the pick says so, with Use Another Account there. */
const financeShut = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "first-run-finance-shut",
  viewport,
  steps: [
    open,
    see(PICK_LISTED),
    pickTestCopy,
    press("Use This Spreadsheet"),
    see("This Google account can't open the program's finance sheet"),
    shot(name),
  ],
});

/** Google withdraws the sign-in on the pick, which has no Quit: it names the button that leads back to a sign-in. */
const signedOutOnPick = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "first-run-signed-out",
  viewport,
  steps: [
    open,
    see("Click Use Another Account, then sign in to Google again."),
    shot(name),
    press("Use Another Account"),
    press("Sign In to Google"),
    see(PICK_LISTED),
    shot(`${name}-then`),
  ],
});

const goToSettings = { do: "click", role: "link", name: "Settings" } as const;

/** Support goes from the end of the Settings page to the pick, and back to the Settings with the one picked there. */
const changeTool = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "installed",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    goToSettings,
    see("support@example.org"),
    see("For support only"),
    shot(`${name}-settings`),
    press("Pick Another Spreadsheet..."),
    see("This Mac keeps the tool spreadsheet and the Google account it has"),
    see(PICK_LISTED),
    shot(`${name}-pick`),
    pickTestCopy,
    press("Use This Spreadsheet"),
    see("Works on the test copy"),
    see("support@example.org"),
    shot(`${name}-picked`),
  ],
});

/** Support's own run on another Mac is going, so the tool spreadsheet stays. */
const changeRefused = (name: string, viewport: Viewport): Scene => ({
  name,
  setup: "installed-held",
  viewport,
  steps: [
    open,
    see(MONTHS_READ),
    goToSettings,
    see("For support only"),
    press("Pick Another Spreadsheet..."),
    see("Try again when it finishes."),
    shot(name),
  ],
});

export const SETUP_SCENES: Scene[] = [
  {
    // A Mac with no sign-in and no pick: Google first. Its sign-in opens in the admin's browser, and the screen waits
    // for it, then lists the tool spreadsheets. The test copy is picked and the months screen reads it.
    name: "setup-google",
    setup: "first-run",
    viewport: MAC,
    steps: [
      open,
      see(GOOGLE_WHY),
      shot("setup-google"),
      press("Sign In to Google"),
      see("Waiting for Google"),
      shot("setup-google-waiting"),
      see(PICK_LISTED),
      shot("setup-pick"),
      pickTestCopy,
      press("Use This Spreadsheet"),
      see(MONTHS_READ),
      shot("setup-picked"),
    ],
  },
  {
    name: "setup-pick-narrow",
    setup: "first-run-amazon",
    viewport: NARROW,
    steps: [open, see(PICK_LISTED), shot("setup-pick-narrow")],
  },
  {
    // The pick reads the spreadsheet's Settings first and keeps nothing when they need fixing.
    name: "setup-settings-error",
    setup: "first-run-settings-error",
    viewport: MAC,
    steps: [
      open,
      see(PICK_LISTED),
      pickTestCopy,
      press("Use This Spreadsheet"),
      see("Ask support to fix:"),
      shot("setup-settings-error"),
    ],
  },
  {
    // The Settings name an Amazon store and the app's Amazon profile has no sign-in: offered once. Later leads to the
    // months screen, where the Amazon banner offers it again.
    name: "setup-amazon",
    setup: "first-run-amazon",
    viewport: MAC,
    steps: [
      open,
      see(PICK_LISTED),
      pickTestCopy,
      press("Use This Spreadsheet"),
      see("This program buys from"),
      shot("setup-amazon"),
      press("Later"),
      see(MONTHS_READ),
      shot("setup-amazon-later"),
    ],
  },
  {
    name: "setup-offline",
    setup: "first-run-offline",
    viewport: MAC,
    steps: [open, see("Couldn't Reach Google"), shot("setup-offline")],
  },
  anotherAccount("setup-another-account", MAC),
  anotherAccount("setup-another-account-narrow", PHONE_WIDE),
  financeShut("setup-finance-shut", MAC),
  financeShut("setup-finance-shut-narrow", PHONE_WIDE),
  signedOutOnPick("setup-signed-out", MAC),
  signedOutOnPick("setup-signed-out-narrow", PHONE_WIDE),
  permissionMissing("setup-permission-missing", MAC),
  permissionMissing("setup-permission-missing-narrow", PHONE_WIDE),
  changeTool("setup-change-tool", MAC),
  changeTool("setup-change-tool-narrow", PHONE_WIDE),
  changeRefused("setup-change-refused", MAC),
  changeRefused("setup-change-refused-narrow", PHONE_WIDE),
];
