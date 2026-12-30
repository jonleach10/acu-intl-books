// First run: signing in to Google, picking the tool spreadsheet, and Amazon's sign-in offered once. Only the
// installed app has it; under `npm run app` setup is always done. Re-exported by src/app/api.ts.

/**
 * How the last sign-in ended, when it can't be used: it didn't finish, or a box was left empty on Google's page, so a
 * permission is missing. False when there was none, or it's still open.
 */
export type SignInFailed = false | "unfinished" | "permission";

/** GET /api/setup, and the answer to the setup routes: what first run still needs on this Mac. */
export type SetupView =
  /** No Google sign-in on this Mac, or Google no longer takes it. `again`: there was one, and Google refused it. */
  | { step: "google"; state: "signed-out"; again: boolean; failed: SignInFailed }
  /** Use Another Account was clicked. The sign-in this Mac has stays until the new one is complete. */
  | { step: "google"; state: "switching"; failed: SignInFailed }
  /** Google's sign-in page is open in the admin's browser. `url` is its address, once the sign-in has made it. */
  | { step: "google"; state: "signing-in"; url: string | null }
  /** Google couldn't be reached to check this Mac's sign-in. */
  | { step: "google"; state: "unreachable" }
  /**
   * Signed in; no tool spreadsheet picked on this Mac yet, or, when `changing`, support is picking another. `account` is
   * the address signed in with, null when Google didn't say. No other answer of the app holds it.
   */
  | { step: "pick"; account: string | null; changing?: true }
  /** Just picked, and the program's Settings name an Amazon store that isn't signed in: offered once. */
  | { step: "amazon"; store: string }
  /** Nothing left: the months screen. `checkout`: under `npm run app`, which has no pick to change. */
  | { step: "ready"; checkout?: true };

/** One tool spreadsheet the signed-in account can open, as the pick lists it. */
export interface ToolSpreadsheetChoice {
  id: string;
  /** Its name in Google Drive, ending in "– settings and state". */
  name: string;
  /** The name of the folder it is in. */
  folder: string;
  /** Named as tool-setup names the test copy's. */
  testCopy: boolean;
  /** The one production tool spreadsheet found, when there is exactly one: the admin still confirms it. */
  preselected: boolean;
}

/** GET /api/setup/tool-spreadsheets: production's first, then test copies, each by name. */
export interface ToolSpreadsheetList {
  choices: ToolSpreadsheetChoice[];
}

/** POST /api/setup/tool-spreadsheet's body: one from the list, or a pasted link. */
export type PickBody = { id: string } | { link: string };

/** POST /api/setup/amazon's body: Sign In to Amazon, or Later. */
export interface AmazonChoiceBody {
  signIn: boolean;
}
