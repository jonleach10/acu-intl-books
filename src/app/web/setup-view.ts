// First run on the screens, as a pure view model: Sign In to Google and the wait for it, Pick the Tool
// Spreadsheet with Paste a Link and Use Another Account, and Amazon offered once. Once ready, what support finds at the end
// of the Settings page. useSetup feeds it what the server says;
// setupScreenView says what to draw, and requestFor what a button sends. No DOM types here, so the tests run it on Node.

import { APP_NAME } from "../../shared/app-name";
import type { SetupView, ToolSpreadsheetChoice } from "../api";

/** How often the screen reads GET /api/setup while Google's sign-in is open, and until the server first answers. */
export const SETUP_POLL_MS = 2000;

/** The pick's "Paste a link" option, beside the listed spreadsheets' IDs. */
export const LINK = "link";

export type SetupList =
  | { state: "unread" }
  | { state: "reading" }
  | { state: "read"; choices: ToolSpreadsheetChoice[] }
  | { state: "failed"; message: string };

export interface SetupState {
  /** The server's last answer; null until it first answers. */
  setup: SetupView | null;
  list: SetupList;
  /** A listed spreadsheet's ID, LINK, or nothing yet. */
  selected: string | null;
  /** What is typed in Paste a Link's field. */
  link: string;
  /** A button whose request the server hasn't answered yet. */
  sending: SetupAction | null;
  /** What the server said when it refused the last request. */
  problem: string | null;
}

export const initialSetup: SetupState = {
  setup: null,
  list: { state: "unread" },
  selected: null,
  link: "",
  sending: null,
  problem: null,
};

/** What a button does. */
export type SetupAction =
  | "sign-in"
  | "cancel"
  | "try-again"
  | "use"
  | "look-again"
  | "another-account"
  | "change"
  | "keep"
  | "amazon-sign-in"
  | "later";

export type SetupEvent =
  /** GET /api/setup, or a POST, answered with where first run stands. */
  | { type: "setup"; setup: SetupView }
  | { type: "list-reading" }
  | { type: "list"; choices: ToolSpreadsheetChoice[] }
  | { type: "list-failed"; message: string }
  /** A listed spreadsheet, or LINK, was selected. */
  | { type: "select"; id: string }
  | { type: "link"; text: string }
  | { type: "sent"; action: SetupAction }
  | { type: "refused"; message: string };

export function setupReducer(state: SetupState, event: SetupEvent): SetupState {
  switch (event.type) {
    case "setup": {
      const leftPick = state.setup?.step === "pick" && event.setup.step !== "pick";
      return {
        ...state,
        setup: event.setup,
        // The next pick may be another account's, so nothing of this one is chosen there.
        ...(leftPick ? { list: { state: "unread" }, selected: null, link: "" } : {}),
        sending: null,
        problem: null,
      };
    }
    case "list-reading":
      return { ...state, list: { state: "reading" } };
    case "list": {
      const stillListed = event.choices.some((c) => c.id === state.selected);
      const selected =
        state.selected === LINK || stillListed
          ? state.selected
          : (event.choices.find((c) => c.preselected)?.id ?? (event.choices.length === 0 ? LINK : null));
      return { ...state, list: { state: "read", choices: event.choices }, selected };
    }
    case "list-failed":
      return { ...state, list: { state: "failed", message: event.message }, selected: LINK };
    case "select":
      return { ...state, selected: event.id, problem: null };
    case "link":
      return { ...state, link: event.text, selected: LINK, problem: null };
    case "sent":
      return { ...state, sending: event.action, problem: null };
    case "refused":
      return { ...state, sending: null, problem: event.message };
  }
}

export interface SetupButton {
  action: SetupAction;
  label: string;
  primary: boolean;
  disabled: boolean;
}

export interface SetupChoiceView {
  id: string;
  name: string;
  folder: string | null;
  /** "Test copy" beside a test copy's name. */
  mark: string | null;
  checked: boolean;
}

export interface SetupPickView {
  /** While the list is read. */
  reading: string | null;
  choices: SetupChoiceView[];
  /** The list was read and holds none. */
  empty: string | null;
  link: { label: string; checked: boolean; value: string; placeholder: string };
}

export interface SetupScreen {
  title: string;
  text: string[];
  /** Google's sign-in page, for when the browser didn't open it. */
  signInLink: { label: string; url: string } | null;
  pick: SetupPickView | null;
  problem: string | null;
  buttons: SetupButton[];
}

export interface SetupScreenView {
  /** Nothing is left to set up: the screens show instead. */
  ready: boolean;
  screen: SetupScreen | null;
  /** Read GET /api/setup every SETUP_POLL_MS. */
  poll: boolean;
  /** Read the pick's list now. */
  readList: boolean;
  /** Once ready, the way to another tool spreadsheet, for the end of the Settings page. */
  change?: { heading: string; text: string; button: SetupButton; problem: string | null };
}

const GOOGLE_WHY = `${APP_NAME} reads and fills the program's finance sheet in Google Drive. Sign in with the Google account that can open it.`;
const GOOGLE_PASSWORD = `Google's sign-in opens in your browser. ${APP_NAME} never sees your password.`;
/** What Google's page asks for (SCOPES in src/shared/google/auth.ts), and what the app does with it. */
const GOOGLE_ASKS =
  "Google asks you to allow Drive, Sheets and Gmail. Select every box. The app uses Gmail to find receipts, label their emails and move them out of the inbox. It never deletes anything, and it never sends email.";

/** Why the last sign-in can't be used, by the server's word for it. */
const SIGN_IN_FAILED = {
  unfinished: "Google's sign-in didn't finish. Click Sign In to Google to try again.",
  permission: "Google didn't give the app everything it needs. Sign in again, and select every box on Google's page.",
} as const;

export function setupScreenView(state: SetupState): SetupScreenView {
  const { setup } = state;
  const card = (screen: Partial<SetupScreen> & Pick<SetupScreen, "title" | "text" | "buttons">): SetupScreen => ({
    signInLink: null,
    pick: null,
    problem: state.problem,
    ...screen,
  });
  const button = (action: SetupAction, label: string, primary: boolean, waiting?: string): SetupButton => ({
    action,
    label: waiting !== undefined && state.sending === action ? waiting : label,
    primary,
    disabled: state.sending !== null,
  });

  if (setup === null) {
    return {
      ready: false,
      screen: card({ title: APP_NAME, text: ["Loading..."], buttons: [] }),
      poll: true,
      readList: false,
    };
  }

  switch (setup.step) {
    case "ready":
      return {
        ready: true,
        screen: null,
        poll: false,
        readList: false,
        ...(setup.checkout
          ? {}
          : {
              change: {
                heading: "Tool Spreadsheet",
                text: "For support only: Pick the tool spreadsheet this Mac works with. The one it has now stays as it is, with its log.",
                button: button("change", "Pick Another Spreadsheet...", false, "Checking for Runs..."),
                problem: state.problem,
              },
            }),
      };

    case "google": {
      if (setup.state === "signing-in") {
        return {
          ready: false,
          screen: card({
            title: "Waiting for Google",
            text: [
              "Finish signing in on Google's page in your browser. This page moves on by itself once you're signed in.",
            ],
            signInLink: setup.url === null ? null : { label: "Open Google's sign-in page again", url: setup.url },
            buttons: [button("cancel", "Cancel", false, "Canceling...")],
          }),
          poll: true,
          readList: false,
        };
      }
      if (setup.state === "unreachable") {
        return {
          ready: false,
          screen: card({
            title: "Couldn't Reach Google",
            text: ["Check this Mac's internet connection, then try again."],
            buttons: [button("try-again", "Try Again", true)],
          }),
          poll: false,
          readList: false,
        };
      }
      const switching = setup.state === "switching";
      const again = !switching && setup.again;
      const first = switching
        ? ["Choose the other account on Google's page. Until you're signed in with it, this Mac keeps the one it has."]
        : again
          ? ["Google no longer accepts this Mac's sign-in."]
          : [];
      return {
        ready: false,
        screen: card({
          title: again ? "Sign In to Google Again" : "Sign In to Google",
          text: [...first, GOOGLE_WHY, GOOGLE_ASKS, GOOGLE_PASSWORD],
          problem: state.problem ?? (setup.failed ? SIGN_IN_FAILED[setup.failed] : null),
          buttons: [
            button("sign-in", "Sign In to Google", true, "Signing In..."),
            ...(switching ? [button("cancel", "Cancel", false, "Canceling...")] : []),
          ],
        }),
        poll: false,
        readList: false,
      };
    }

    case "pick":
      return {
        ready: false,
        screen: card({
          title: "Pick the Tool Spreadsheet",
          text: [
            "The tool spreadsheet holds the program's Settings, and says where its finance sheets and receipts are. Pick the one support set up for this program.",
            ...(setup.account === null ? [] : [`Signed in to Google as ${setup.account}.`]),
            ...(setup.changing
              ? [
                  "This Mac keeps the tool spreadsheet and the Google account it has until you click Use This Spreadsheet.",
                  // An account that can't open the old one may leave it (change-tool.ts, cantSee), so nobody has looked there.
                  "For support: If the account couldn't open the spreadsheet this Mac has now, the app couldn't check its last import. If that import didn't finish, finish it there first, with an account that can open it. Importing the same bank file from another spreadsheet can add its rows twice.",
                ]
              : []),
          ],
          pick: pickView(state),
          problem: state.problem ?? (state.list.state === "failed" ? state.list.message : null),
          buttons: [
            { ...button("use", "Use This Spreadsheet", true, "Checking Settings..."), disabled: !canUse(state) },
            button("look-again", "Look Again", false),
            button("another-account", "Use Another Account", false),
            ...(setup.changing ? [button("keep", "Cancel", false, "Canceling...")] : []),
          ],
        }),
        poll: false,
        readList: state.list.state === "unread",
      };

    case "amazon":
      return {
        ready: false,
        screen: card({
          title: "Sign In to Amazon",
          text: [
            `This program buys from ${setup.store}. Sign in to Amazon, and runs add the invoices for Amazon rows.`,
            "Later is fine. The months screen offers the sign-in again, and until then a run can go on without Amazon.",
          ],
          buttons: [
            button("amazon-sign-in", "Sign In to Amazon", true, "Signing In..."),
            button("later", "Later", false),
          ],
        }),
        poll: false,
        readList: false,
      };
  }
}

function pickView(state: SetupState): SetupPickView {
  const { list } = state;
  const choices = list.state === "read" ? list.choices : [];
  return {
    reading:
      list.state === "unread" || list.state === "reading" ? "Looking for tool spreadsheets in Google Drive..." : null,
    choices: choices.map((c) => ({
      id: c.id,
      name: c.name,
      folder: c.folder === "" ? null : `Folder: ${c.folder}`,
      mark: c.testCopy ? "Test copy" : null,
      checked: state.selected === c.id,
    })),
    empty:
      list.state === "read" && choices.length === 0
        ? "No tool spreadsheet was found in Google Drive. Paste its link, or ask support to share it with your Google account."
        : null,
    link: {
      label: "Paste a link",
      checked: state.selected === LINK,
      value: state.link,
      placeholder: "https://docs.google.com/spreadsheets/d/...",
    },
  };
}

function canUse(state: SetupState): boolean {
  if (state.sending !== null || state.selected === null) return false;
  return state.selected !== LINK || state.link.trim() !== "";
}

/** What a button sends: a POST, or a read again. */
export type SetupRequest = { post: string; body: unknown } | { read: "setup" | "list" };

export function requestFor(action: SetupAction, state: SetupState): SetupRequest {
  switch (action) {
    case "sign-in":
      return { post: "/api/setup/google", body: {} };
    case "cancel":
      return { post: "/api/setup/google/cancel", body: {} };
    case "try-again":
      return { read: "setup" };
    case "use":
      return {
        post: "/api/setup/tool-spreadsheet",
        body: state.selected === LINK ? { link: state.link } : { id: state.selected },
      };
    case "look-again":
      return { read: "list" };
    case "another-account":
      return { post: "/api/setup/google/another", body: {} };
    case "change":
      return { post: "/api/setup/tool-spreadsheet/change", body: {} };
    case "keep":
      return { post: "/api/setup/tool-spreadsheet/keep", body: {} };
    case "amazon-sign-in":
      return { post: "/api/setup/amazon", body: { signIn: true } };
    case "later":
      return { post: "/api/setup/amazon", body: { signIn: false } };
  }
}
