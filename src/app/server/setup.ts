// First run: what the installed app needs before its screens can work, and how the admin gives
// it. Sign in to Google in their own browser (the app never sees the password), pick the tool spreadsheet,
// and, when the program buys from Amazon, sign in to Amazon or say Later. The data folder then holds the token and the
// pick, so a relaunch asks nothing, and a reinstall or a new Mac asks only for these again.
//
// Two wrong turns can be put right later: Use Another Account on the pick, and, from the end of the Settings page, another
// tool spreadsheet for support. In both, what this Mac has stays until the new one is ready to take its place.
//
// Setup only reads Google: it lists spreadsheets and reads Settings. It writes only the data folder's token and pick on
// this Mac, and the sign-in kept beside the token (kept-sign-in.ts). Under `npm run app` there is no first run: config.json and the checkout's token stand in for it.
// No googleapis here: main.ts builds the real SetupPorts from googleapis (the Drive search's logic is
// searchToolSpreadsheets, here, on a narrowed Drive), and the fake is src/sandbox/fakes/setup.ts.

import type { SetupView, SignInFailed, ToolSpreadsheetChoice } from "../api";
import { AuthError, MissingPermissionError, signInReason } from "../../shared/google-errors";
import type { Program } from "../../shared/program";
import { TOOL_SPREADSHEET_SUFFIX, whoseByName } from "../../shared/tool-spreadsheet";
import { settingNamesIn } from "./problems";
import type { ProgramRead } from "./program-source";
import { isSignedOut } from "./told";
import { within } from "./within";

export { TOOL_SPREADSHEET_SUFFIX };

/** A spreadsheet the signed-in account can open, as Google Drive names it. */
export interface FoundSpreadsheet {
  id: string;
  name: string;
  /** The name of the folder it is in. */
  folder: string;
}

/** What first run needs from Google beyond the app's own ports: its own, so DrivePorts' method table stays out of it. */
export interface SetupPorts {
  /**
   * Whether Google takes the data folder's token. Throws AuthError when it doesn't (none, refused or revoked), and
   * another error when Google can't be reached.
   */
  checkSignIn(): Promise<void>;
  /**
   * Google's sign-in in the admin's browser, the loopback flow with PKCE (runInteractiveAuth with the data folder's
   * paths). `onUrl` gets the sign-in page's address once it is made. Resolves once the token is saved in the data folder,
   * over the one before. Throws, and leaves that one, when a permission is missing (MissingPermissionError), when it
   * didn't finish, or when `stillWanted` says no just before the token is saved.
   */
  signIn(onUrl: (url: string) => void, stillWanted: () => boolean): Promise<void>;
  /** Spreadsheets the signed-in account can open whose names may end in TOOL_SPREADSHEET_SUFFIX. */
  findToolSpreadsheets(): Promise<FoundSpreadsheet[]>;
}

/** A file as Drive's list answers it: only the fields the search asks for. */
export interface DriveSearchFile {
  id?: string | null;
  name?: string | null;
  parents?: string[] | null;
}

/**
 * The two Drive calls the search makes, shaped as googleapis' `drive.files` makes them, so main.ts passes the real one
 * and the tests a fake. Typed here so no googleapis comes into setup.ts.
 */
export interface DriveFileSearch {
  list(params: {
    q: string;
    corpora: string;
    includeItemsFromAllDrives: boolean;
    supportsAllDrives: boolean;
    fields: string;
    pageSize: number;
  }): Promise<{ data: { files?: DriveSearchFile[] } }>;
  get(params: {
    fileId: string;
    fields: string;
    supportsAllDrives: boolean;
  }): Promise<{ data: { name?: string | null } }>;
}

/**
 * The real SetupPorts.findToolSpreadsheets: spreadsheets the signed-in account can open, in any drive, whose name has
 * "settings" in it, one page of 100, each with its first parent folder's name ("" when it has none or Drive can't name
 * it). Drive's `contains` matches the start of a word; `choices` keeps only the names tool-setup gives.
 */
export async function searchToolSpreadsheets(files: DriveFileSearch): Promise<FoundSpreadsheet[]> {
  const res = await files.list({
    q: "name contains 'settings' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false",
    corpora: "allDrives",
    includeItemsFromAllDrives: true,
    supportsAllDrives: true,
    fields: "files(id,name,parents)",
    pageSize: 100,
  });
  const folders = new Map<string, Promise<string>>();
  const folderName = (id: string | undefined): Promise<string> => {
    if (id === undefined) return Promise.resolve("");
    let name = folders.get(id);
    if (name === undefined) {
      name = files
        .get({ fileId: id, fields: "name", supportsAllDrives: true })
        .then((r) => r.data.name ?? "")
        .catch(() => "");
      folders.set(id, name);
    }
    return name;
  };
  return Promise.all(
    (res.data.files ?? []).flatMap((f) => {
      const id = f.id;
      if (!id) return [];
      const name = f.name ?? "";
      return [folderName(f.parents?.[0]).then((folder) => ({ id, name, folder }))];
    }),
  );
}

/** The data folder's files first run reads and writes (paths.ts: data/google-token.json, data/tool-spreadsheet.json). */
export interface SetupData {
  /** Whether a Google token is saved on this Mac. */
  hasToken(): boolean;
  /** The picked tool spreadsheet's ID, or null. */
  readPicked(): string | null;
  /** Writes tool-spreadsheet.json, 0600. */
  writePicked(id: string): void;
  /** Keeps a copy of this Mac's sign-in and of what is picked with it, unless one is kept already (kept-sign-in.ts). */
  keepSignIn(): void;
  hasKeptSignIn(): boolean;
  /** Puts the kept sign-in back in the token's place. False when none is kept, or another spreadsheet was picked since. */
  restoreSignIn(): boolean;
  /** Removes the kept sign-in. */
  forgetKeptSignIn(): void;
}

/** The installed app's first run: given to createApp by main.ts, and by the tests and the sandbox on FakeSetup. */
export interface SetupOptions {
  ports: SetupPorts;
  data: SetupData;
}

export type GoogleState = "unchecked" | "signed-out" | "signing-in" | "signed-in";

export type SetupStep = SetupView["step"];

/** Which step first run is on: Google first, then the pick, then Amazon when it's offered, then ready. Pure. */
export function setupStep(s: { google: GoogleState; picked: string | null; amazonOffer: boolean }): SetupStep {
  if (s.google !== "signed-in") return "google";
  if (s.picked === null) return "pick";
  return s.amazonOffer ? "amazon" : "ready";
}

/**
 * The pick's list: the spreadsheets named as tool-setup names a tool spreadsheet and that have a Settings tab,
 * production's first, then the test copies, each by name. When exactly one is production's it is preselected; the
 * admin still confirms it. Pure.
 */
export function toolSpreadsheetChoices(
  found: readonly FoundSpreadsheet[],
  hasSettingsTab: (id: string) => boolean,
): ToolSpreadsheetChoice[] {
  const choices = found
    .filter((f) => f.name.endsWith(TOOL_SPREADSHEET_SUFFIX) && hasSettingsTab(f.id))
    .map((f) => ({
      id: f.id,
      name: f.name,
      folder: f.folder,
      testCopy: whoseByName(f.name) === "test copy",
      preselected: false,
    }))
    .sort((a, b) => Number(a.testCopy) - Number(b.testCopy) || a.name.localeCompare(b.name));
  const production = choices.filter((c) => !c.testCopy);
  if (production.length === 1) production[0]!.preselected = true;
  return choices;
}

/** A spreadsheet's link as the address bar or Share gives it. Google's IDs are long runs of these characters. */
const SHEET_LINK = /^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,})(?:[/?#]|$)/;

/** The spreadsheet ID in a pasted link, or null when it isn't a link to a Google spreadsheet. Pure. */
export function sheetIdFromLink(text: string): string | null {
  return SHEET_LINK.exec(text.trim())?.[1] ?? null;
}

/** tool-spreadsheet.json's text: `{ "v": 1, "id": "<id>" }`. */
export function pickedFileText(id: string): string {
  return `${JSON.stringify({ v: 1, id })}\n`;
}

/** The picked ID in tool-spreadsheet.json's text; null for a missing, broken or unknown file. */
export function parsePickedFile(text: string | null): string | null {
  if (text === null) return null;
  try {
    const raw = JSON.parse(text) as { v?: unknown; id?: unknown } | null;
    return raw?.v === 1 && typeof raw.id === "string" && raw.id !== "" ? raw.id : null;
  } catch {
    return null;
  }
}

/** The words of setup's refusals. The screens' own words are in setup-view.ts. */
export const SETUP_TEXT = {
  signInFirst: "Sign in to Google first.",
  pickFirst: "Pick the tool spreadsheet first.",
  notALink: "That isn't a link to a Google spreadsheet. Copy the link from the tool spreadsheet's address bar.",
  noChoice: "Pick a tool spreadsheet, or paste its link.",
  /** The sign-in was withdrawn after this launch's check of it. The pick has no Quit, so it names the pick's own button. */
  signedOut:
    "The app isn't signed in to Google any more. Click Use Another Account, then sign in to Google again. You can choose the same account.",
  cantSearch: "Couldn't look for tool spreadsheets in Google Drive. Try again, or paste the tool spreadsheet's link.",
  cantOpen:
    "Couldn't read that spreadsheet's Settings. Check that you can open it in Google Sheets, then try again, or call support.",
  needsFixing: "This tool spreadsheet's Settings need fixing first, so it wasn't picked. Ask support to fix:",
  financeShut:
    "This Google account can't open the program's finance sheet, so the app couldn't work with it. Click Use Another Account, or ask support to share the finance sheet with this one.",
  notInstalled: "This app was started from a checkout, so it has no first run.",
} as const;

/** How long the pick waits for Google to name the account: without it, the page shows no address. */
export const ACCOUNT_WAIT_MS = 5_000;

/** The address in `Name (address)`, or the whole when Google gave no name. */
function addressIn(named: string): string {
  return /\(([^()]+)\)$/.exec(named)?.[1] ?? named;
}

/** What setup needs from the rest of the app (app.ts gives the real ones, on the app's ports). */
export interface AppSetupDeps extends SetupOptions {
  /** A tool spreadsheet's Settings read as the app reads them once it is picked (ProgramSource). */
  settingsOf: (id: string) => Promise<ProgramRead>;
  /** Whether a spreadsheet has a Settings tab. Throws when it can't be opened. */
  hasSettingsTab: (id: string) => Promise<boolean>;
  /**
   * Whether Google says that this account can't open one of the program's open finance sheets, in one read of each. False
   * when Google doesn't answer: the months then say so, and are read again.
   */
  financeSheetShut: (program: Program) => Promise<boolean>;
  /** Right after the pick: the app reads the picked spreadsheet's Settings, and says whether Amazon is signed out. */
  picked: () => Promise<{ program: Program; amazonSignedOut: boolean }>;
  /** Sign In to Amazon: opens the app's Amazon window. */
  amazonSignIn: () => Promise<void>;
  /** Google's sign-in finished: all the app's ports sign in again with the new token. */
  signedIn: () => void;
  /** Who is signed in to Google, as Google names them. */
  whoIsSignedIn: () => Promise<string>;
  /** Why this Mac has to stay with the tool spreadsheet it has for now, or null (change-tool.ts). */
  whyKeepTool: () => Promise<string | null>;
  log: (line: string) => void;
  /** An error as the log may hold it: its kind and its place, never its text (AppProblems). */
  errorLine: (err: unknown) => string;
}

export type PickAnswer = { status: 200; view: SetupView } | { status: 400 | 409 | 422; error: string };

/**
 * First run's state for one launch. Google's answer to the token is asked once a launch, when a screen first needs it,
 * and again after Google couldn't be reached. Amazon is offered only in the launch that picked.
 */
export class AppSetup {
  private google: GoogleState = "unchecked";
  /** Google refused a token this Mac had: the screen says sign in again. */
  private again = false;
  private failed: SignInFailed = false;
  /** Use Another Account was clicked, and no new sign-in is complete yet. The one this Mac has is untouched. */
  private switching = false;
  /** The address signed in with, once Google said it. Only the pick shows it. */
  private address: string | null = null;
  /** Support is picking another tool spreadsheet. The one picked before stays until then. */
  private changing = false;
  /** Another account was signed in with there. The one before is kept until the pick or Cancel. */
  private switched = false;
  /** The last check couldn't reach Google. */
  private unreachable = false;
  private signInUrl: string | null = null;
  /** Each sign-in's number, so one cancelled, or overtaken by another that finished, says nothing when it fails. */
  private attempt = 0;
  /** The store to offer Amazon's sign-in for, from the pick until Sign In or Later. */
  private amazonOffer: string | null = null;

  constructor(private readonly deps: AppSetupDeps) {
    // The last launch ended in the middle of support's pick.
    deps.data.restoreSignIn();
  }

  /** GET /api/setup. */
  async view(): Promise<SetupView> {
    await this.check();
    const step = setupStep({
      google: this.google,
      picked: this.picked(),
      amazonOffer: this.amazonOffer !== null,
    });
    switch (step) {
      case "google":
        if (this.google === "signing-in") return { step, state: "signing-in", url: this.signInUrl };
        if (this.unreachable) return { step, state: "unreachable" };
        if (this.switching) return { step, state: "switching", failed: this.failed };
        return { step, state: "signed-out", again: this.again, failed: this.failed };
      case "pick":
        return { step, account: await this.account(), ...(this.changing ? { changing: true } : {}) };
      case "amazon":
        return { step, store: this.amazonOffer! };
      default:
        return { step };
    }
  }

  /** Every /api/* route but setup's, About and Quit: why it can't answer yet, or null. */
  async blocked(): Promise<string | null> {
    if (this.google !== "signed-in") await this.check();
    if (this.google !== "signed-in") return SETUP_TEXT.signInFirst;
    return this.picked() === null ? SETUP_TEXT.pickFirst : null;
  }

  /** The tool spreadsheet the app works with; null before the first pick, and while support picks another. */
  private picked(): string | null {
    return this.changing ? null : this.deps.data.readPicked();
  }

  /** The address signed in with, asked once a sign-in; null while Google doesn't say. */
  private async account(): Promise<string | null> {
    if (this.address !== null) return this.address;
    const { attempt } = this;
    const named = await within(ACCOUNT_WAIT_MS, this.deps.whoIsSignedIn()).catch((err: unknown) => {
      this.deps.log(`Asking which Google account is signed in: ${this.deps.errorLine(err)}`);
      return null;
    });
    if (named === null) return null;
    // An answer about the account before isn't kept.
    if (attempt === this.attempt) this.address = addressIn(named);
    return addressIn(named);
  }

  /** POST /api/setup/google/another: from the pick back to Sign In, with the sign-in this Mac has left as it is. */
  async another(): Promise<SetupView> {
    await this.check();
    if (this.google === "signed-in" && this.picked() === null) {
      this.switching = true;
      this.failed = false;
      this.google = "signed-out";
    }
    return this.view();
  }

  /** POST /api/setup/google: opens Google's sign-in in the admin's browser, once, and answers at once. */
  async signIn(): Promise<SetupView> {
    await this.check();
    if (this.google === "signed-out" || this.google === "unchecked") {
      const attempt = ++this.attempt;
      this.google = "signing-in";
      this.failed = false;
      this.unreachable = false;
      this.signInUrl = null;
      this.deps.ports
        .signIn(
          (url) => {
            if (attempt === this.attempt) this.signInUrl = url;
          },
          // Google's page may stay open after a Cancel: finishing it then changes nothing.
          () => {
            if (attempt !== this.attempt) return false;
            // On support's pick, Cancel leads back to the account the app worked with.
            if (this.changing) {
              this.deps.data.keepSignIn();
              this.switched = true;
            }
            return true;
          },
        )
        .then(
          () => {
            this.attempt++;
            this.signInUrl = null;
            this.google = "signed-in";
            this.again = false;
            this.switching = false;
            this.address = null;
            this.deps.signedIn();
          },
          (err: unknown) => {
            const reason = signInReason(err);
            this.deps.log(`Google sign-in: ${reason === null ? "" : `${reason}: `}${this.deps.errorLine(err)}`);
            if (attempt !== this.attempt) return;
            this.google = "signed-out";
            this.failed = err instanceof MissingPermissionError ? "permission" : "unfinished";
          },
        );
    }
    return this.view();
  }

  /**
   * POST /api/setup/google/cancel: back to Sign In. Google's page may stay open; finishing it signs nobody in. From Sign
   * In after Use Another Account: back to the pick, with the sign-in this Mac has.
   */
  async cancel(): Promise<SetupView> {
    if (this.google === "signing-in") {
      this.attempt++;
      this.google = "signed-out";
      this.signInUrl = null;
    } else if (this.switching) {
      this.switching = false;
      this.failed = false;
      this.google = "unchecked";
    }
    return this.view();
  }

  /**
   * POST /api/setup/tool-spreadsheet/change, for support: back to the pick, unless something is going in the tool
   * spreadsheet this Mac has. That one stays picked until another is.
   */
  async change(): Promise<PickAnswer> {
    await this.check();
    if (this.google !== "signed-in") return { status: 409, error: SETUP_TEXT.signInFirst };
    if (this.picked() !== null) {
      const why = await this.deps.whyKeepTool();
      if (why !== null) return { status: 409, error: why };
      this.changing = true;
    }
    return { status: 200, view: await this.view() };
  }

  /** POST /api/setup/tool-spreadsheet/keep: Cancel on that pick, back to the spreadsheet and the account from before it. */
  async keep(): Promise<SetupView> {
    if (this.changing) {
      this.changing = false;
      this.switching = false;
      this.switched = false;
      this.failed = false;
      // A sign-in still open is stale now.
      this.attempt++;
      this.signInUrl = null;
      this.address = null;
      this.google = "unchecked";
      this.deps.data.restoreSignIn();
      this.deps.signedIn();
    }
    return this.view();
  }

  /** GET /api/setup/tool-spreadsheets. */
  async choices(): Promise<{ status: 200; choices: ToolSpreadsheetChoice[] } | { status: 409 | 502; error: string }> {
    await this.check();
    if (this.google !== "signed-in") return { status: 409, error: SETUP_TEXT.signInFirst };
    try {
      const found = (await this.deps.ports.findToolSpreadsheets()).filter((f) =>
        f.name.endsWith(TOOL_SPREADSHEET_SUFFIX),
      );
      const withTab = new Set<string>();
      await Promise.all(
        found.map(async (f) => {
          // One that can't be opened isn't listed: the admin can't pick it.
          if (await this.deps.hasSettingsTab(f.id).catch(() => false)) withTab.add(f.id);
        }),
      );
      return { status: 200, choices: toolSpreadsheetChoices(found, (id) => withTab.has(id)) };
    } catch (err) {
      this.deps.log(`Looking for tool spreadsheets: ${this.deps.errorLine(err)}`);
      return { status: 502, error: isSignedOut(err) ? SETUP_TEXT.signedOut : SETUP_TEXT.cantSearch };
    }
  }

  /**
   * POST /api/setup/tool-spreadsheet: reads the spreadsheet's Settings first, and keeps the pick only when the app can
   * use them. Otherwise it names what to fix and keeps nothing.
   */
  async pick(body: unknown): Promise<PickAnswer> {
    await this.check();
    if (this.google !== "signed-in") return { status: 409, error: SETUP_TEXT.signInFirst };
    const named = pickedId(body);
    if ("error" in named) return { status: 400, error: named.error };
    const { id } = named;
    const { attempt } = this;

    const read = await this.deps.settingsOf(id);
    if (read.problem !== null) {
      this.deps.log(`Picking a tool spreadsheet: ${this.notPicked(read)}`);
      if (read.refused) return { status: 422, error: read.problem };
      if (read.toFix) return { status: 422, error: [SETUP_TEXT.needsFixing, ...read.toFix].join(" ") };
      if (/Settings tab/.test(read.problem)) return { status: 422, error: read.problem };
      if (isSignedOut(read.error)) return { status: 422, error: SETUP_TEXT.signedOut };
      return { status: 422, error: SETUP_TEXT.cantOpen };
    }

    if (await this.deps.financeSheetShut(read.program)) return { status: 422, error: SETUP_TEXT.financeShut };

    // Asked last, and again after Change: a run can have started on another Mac since.
    const before = this.deps.data.readPicked();
    const why = before === null || before === id ? null : await this.deps.whyKeepTool();
    // Nothing is awaited from here to the write. The spreadsheet was checked with one account, so it's never picked for
    // another: after a Cancel or Use Another Account meanwhile, in another window, that click counts.
    if (attempt !== this.attempt || this.google !== "signed-in") return { status: 200, view: await this.view() };
    // A second start of the app put the account from before back.
    if (this.switched && !this.deps.data.hasKeptSignIn()) return { status: 200, view: await this.keep() };
    if (why !== null) return { status: 409, error: why };

    this.deps.data.writePicked(id);
    this.deps.data.forgetKeptSignIn();
    this.changing = false;
    this.switched = false;
    try {
      const { program, amazonSignedOut } = await this.deps.picked();
      this.amazonOffer = program.amazonStore !== null && amazonSignedOut ? program.amazonStore : null;
    } catch (err) {
      // The pick is kept: the Amazon banner on the months screen offers the sign-in anyway.
      this.deps.log(`After the pick: ${this.deps.errorLine(err)}`);
    }
    return { status: 200, view: await this.view() };
  }

  /**
   * Why a tool spreadsheet wasn't picked, for the log: the names of the settings to fix alone, since a sentence on one
   * can quote what someone typed in it, and no spreadsheet's ID.
   */
  private notPicked({ toFix, error }: ProgramRead): string {
    // A sentence that names no setting is about the list of finance sheets.
    if (toFix) return `settings to fix: ${settingNamesIn(toFix).join(", ") || "the Finance sheets tab"}`;
    return error === undefined ? "a rehearsal can't use it" : this.deps.errorLine(error);
  }

  /** POST /api/setup/amazon: Sign In to Amazon opens its window; Later is fine. Either way, ready. */
  async amazon(body: unknown): Promise<SetupView> {
    const signIn = (body as { signIn?: unknown } | null)?.signIn === true;
    if (this.amazonOffer !== null && signIn) {
      await this.deps.amazonSignIn().catch((err: unknown) => {
        this.deps.log(`Amazon sign-in from first run: ${this.deps.errorLine(err)}`);
      });
    }
    this.amazonOffer = null;
    return this.view();
  }

  /** Asks Google whether it takes this Mac's token, when nothing is known yet this launch. */
  private async check(): Promise<void> {
    if (this.google !== "unchecked") return;
    try {
      await this.deps.ports.checkSignIn();
      this.google = "signed-in";
      this.unreachable = false;
    } catch (err) {
      if (err instanceof AuthError) {
        this.google = "signed-out";
        this.again = this.deps.data.hasToken();
        this.unreachable = false;
      } else {
        // Asked again on the next read.
        this.unreachable = true;
        this.deps.log(`Checking the Google sign-in: ${this.deps.errorLine(err)}`);
      }
    }
  }
}

/** The ID a pick's body names: one from the list, or a pasted link's. */
function pickedId(body: unknown): { id: string } | { error: string } {
  const b = body as { id?: unknown; link?: unknown } | null;
  if (typeof b?.id === "string" && b.id.trim() !== "") return { id: b.id.trim() };
  if (typeof b?.link !== "string" || b.link.trim() === "") return { error: SETUP_TEXT.noChoice };
  const id = sheetIdFromLink(b.link);
  return id === null ? { error: SETUP_TEXT.notALink } : { id };
}
